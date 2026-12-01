import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Euler, Quaternion, Vector3 } from 'three';
import { currentScreenAngle } from '../src/core/cameraPresentation';
import { MotionController, type GyroSample } from '../src/core/motion';

type RotationRate = { alpha: number | null; beta: number | null; gamma: number | null };

const REFERENCE_SCREEN_TRANSFORM = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -Math.PI / 2);

function screenQuaternion(angleDeg: number): Quaternion {
  return new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -angleDeg * Math.PI / 180);
}

// Independent ground truth: the three.js DeviceOrientationControls mapping proven on iOS.
function referenceDevice(alphaDeg: number, betaDeg: number, gammaDeg: number, angleDeg: number): Quaternion {
  const euler = new Euler(betaDeg * Math.PI / 180, alphaDeg * Math.PI / 180, -gammaDeg * Math.PI / 180, 'YXZ');
  return new Quaternion().setFromEuler(euler)
    .multiply(REFERENCE_SCREEN_TRANSFORM)
    .multiply(screenQuaternion(angleDeg));
}

function orientationFor(device: Quaternion, angleDeg: number): { alpha: number; beta: number; gamma: number } {
  const euler = new Euler().setFromQuaternion(
    device.clone().multiply(screenQuaternion(angleDeg).invert()).multiply(REFERENCE_SCREEN_TRANSFORM.clone().invert()),
    'YXZ',
  );
  return { alpha: euler.y * 180 / Math.PI, beta: euler.x * 180 / Math.PI, gamma: -euler.z * 180 / Math.PI };
}

function emitDevice(device: Quaternion, angleDeg: number): void {
  const { alpha, beta, gamma } = orientationFor(device, angleDeg);
  emitOrientation(alpha, beta, gamma);
}

function emitMotion(timestamp: number, rotationRate: RotationRate | null): void {
  const event = new Event('devicemotion');
  Object.defineProperties(event, {
    timeStamp: { value: timestamp },
    rotationRate: { value: rotationRate },
  });
  globalThis.dispatchEvent(event);
}

function emitOrientation(alpha = 10, beta = 20, gamma = 30): void {
  const event = new Event('deviceorientation');
  Object.defineProperties(event, {
    alpha: { value: alpha },
    beta: { value: beta },
    gamma: { value: gamma },
  });
  globalThis.dispatchEvent(event);
}

function setScreenAngle(angle: number): void {
  Object.defineProperty(globalThis.screen.orientation, 'angle', { value: angle, configurable: true });
}

describe('MotionController gyro samples', () => {
  const controllers: MotionController[] = [];

  function createMotion(onStatus = vi.fn()): MotionController {
    const controller = new MotionController(onStatus);
    controllers.push(controller);
    return controller;
  }

  beforeEach(() => {
    const listeners = new Map<string, Set<(event: Event) => void>>();
    const addEventListener = vi.fn((type: string, listener: (event: Event) => void) => {
      const handlers = listeners.get(type) ?? new Set();
      handlers.add(listener);
      listeners.set(type, handlers);
    });
    const removeEventListener = vi.fn((type: string, listener: (event: Event) => void) => {
      listeners.get(type)?.delete(listener);
    });
    const dispatchEvent = vi.fn((event: Event) => {
      listeners.get(event.type)?.forEach((listener) => listener(event));
      return true;
    });
    vi.stubGlobal('addEventListener', addEventListener);
    vi.stubGlobal('removeEventListener', removeEventListener);
    vi.stubGlobal('dispatchEvent', dispatchEvent);
    vi.stubGlobal('DeviceOrientationEvent', class {});
    vi.stubGlobal('DeviceMotionEvent', class {});
    vi.stubGlobal('screen', { orientation: { angle: 0 } });
  });

  afterEach(() => {
    controllers.splice(0).forEach((controller) => controller.disable());
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('retains orientation behavior and requests iOS motion permission only for gyro', async () => {
    const orientationRequest = vi.fn().mockResolvedValue('granted');
    const motionRequest = vi.fn().mockResolvedValue('granted');
    vi.stubGlobal('DeviceOrientationEvent', class { static requestPermission = orientationRequest; });
    vi.stubGlobal('DeviceMotionEvent', class { static requestPermission = motionRequest; });
    const addListener = vi.spyOn(globalThis, 'addEventListener');
    const motion = createMotion();

    await expect(motion.enable()).resolves.toBe(true);
    emitOrientation();
    expect(motion.hasData).toBe(true);
    expect(motion.getTarget()).not.toBeNull();
    expect(orientationRequest).toHaveBeenCalledTimes(1);
    expect(motionRequest).not.toHaveBeenCalled();
    expect(addListener.mock.calls.some(([type]) => type === 'devicemotion')).toBe(false);

    await expect(motion.enable({ gyro: true })).resolves.toBe(true);
    await expect(motion.enable({ gyro: true })).resolves.toBe(true);
    expect(motion.gyroEnabled).toBe(true);
    expect(motionRequest).toHaveBeenCalledTimes(1);
    expect(addListener.mock.calls.filter(([type]) => type === 'devicemotion')).toHaveLength(1);

    await expect(motion.enable()).resolves.toBe(true);
    expect(motion.gyroEnabled).toBe(false);
    expect(motion.hasData).toBe(true);
  });

  it('converts finite rotation rates to rad/s and ignores duplicate or invalid timestamps', async () => {
    const samples: GyroSample[] = [];
    const motion = createMotion();
    await motion.enable({ gyro: true, onGyro: (sample) => samples.push(sample) });
    emitMotion(50, { alpha: 1, beta: 2, gamma: 3 });
    expect(motion.latestGyroSample).toBeNull();
    expect(samples).toHaveLength(0);
    emitOrientation(0, 90, 0);

    emitMotion(100, { alpha: 30, beta: 60, gamma: 90 });
    const first = motion.latestGyroSample;
    expect(first?.angularVelocity.x).toBeCloseTo(Math.PI / 3);
    expect(first?.angularVelocity.y).toBeCloseTo(Math.PI / 2);
    expect(first?.angularVelocity.z).toBeCloseTo(Math.PI / 6);

    emitMotion(100, { alpha: 0, beta: 0, gamma: 0 });
    emitMotion(99, { alpha: 0, beta: 0, gamma: 0 });
    emitMotion(101, { alpha: Number.NaN, beta: 0, gamma: 0 });
    emitMotion(102, { alpha: 0, beta: null, gamma: 0 });
    emitMotion(Number.POSITIVE_INFINITY, { alpha: 0, beta: 0, gamma: 0 });
    emitMotion(103, null);
    expect(samples).toHaveLength(1);
    expect(motion.latestGyroSample).toBe(first);

    emitMotion(104, { alpha: 0, beta: 0, gamma: 0 });
    expect(samples).toHaveLength(2);
    expect(motion.latestGyroSample?.timestamp).toBe(104);
    motion.disable();
    emitMotion(105, { alpha: 1, beta: 1, gamma: 1 });
    expect(samples).toHaveLength(2);
    expect(motion.latestGyroSample).toBeNull();
    expect(motion.gyroEnabled).toBe(false);
  });

  it('keeps calibrated gyroscope rates in camera axes', async () => {
    const motion = createMotion();
    setScreenAngle(90);
    await motion.enable({ gyro: true });
    emitOrientation(0, 90, 0);

    emitMotion(100, { alpha: 10, beta: 0, gamma: 0 });
    expect(motion.latestGyroSample?.angularVelocity.x).toBeCloseTo(0);
    expect(motion.latestGyroSample?.angularVelocity.y).toBeCloseTo(0);
    expect(motion.latestGyroSample?.angularVelocity.z).toBeCloseTo(Math.PI / 18);

    emitMotion(101, { alpha: 0, beta: 0, gamma: 10 });
    expect(motion.latestGyroSample?.angularVelocity.x).toBeCloseTo(0);
    expect(motion.latestGyroSample?.angularVelocity.y).toBeCloseTo(Math.PI / 18);
    expect(motion.latestGyroSample?.angularVelocity.z).toBeCloseTo(0);
  });

  it.each([90, 270])('keeps signed head-turn directions at screen angle %i', async (angle) => {
    const motion = createMotion();
    setScreenAngle(angle);
    await motion.enable({ gyro: true, landscapeOnly: true });
    const hold = referenceDevice(0, 90, 0, angle);
    emitDevice(hold, angle);
    const forward = (): Vector3 => new Vector3(0, 0, -1).applyQuaternion(motion.getTarget()!);

    expect(forward().x).toBeCloseTo(0, 8);
    expect(forward().y).toBeCloseTo(0, 8);
    const turn = (axis: Vector3, degrees: number): void => {
      emitDevice(hold.clone().multiply(new Quaternion().setFromAxisAngle(axis, degrees * Math.PI / 180)), angle);
    };
    turn(new Vector3(0, 1, 0), -30);
    expect(forward().x).toBeGreaterThan(0.4);
    turn(new Vector3(0, 1, 0), 30);
    expect(forward().x).toBeLessThan(-0.4);
    turn(new Vector3(1, 0, 0), 20);
    expect(forward().y).toBeGreaterThan(0.3);
    turn(new Vector3(1, 0, 0), -20);
    expect(forward().y).toBeLessThan(-0.3);
  });

  it('rotates the view when the head turns in landscape', async () => {
    const motion = createMotion();
    setScreenAngle(90);
    await motion.enable({ gyro: true, landscapeOnly: true });

    const hold = referenceDevice(0, 90, 0, 90);
    emitDevice(hold, 90);
    const initial = motion.getTarget()!;
    emitDevice(hold.clone().multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -Math.PI / 4)), 90);
    const turned = motion.getTarget()!;

    expect(initial.angleTo(turned)).toBeGreaterThan(0.2);
  });

  it('ignores portrait readings in landscape-only mode and recalibrates in landscape', async () => {
    const motion = createMotion();
    setScreenAngle(90);
    await motion.enable({ gyro: true, landscapeOnly: true });
    emitOrientation(0, 90, 0);
    expect(motion.hasData).toBe(true);

    setScreenAngle(0);
    globalThis.dispatchEvent(new Event('orientationchange'));
    emitOrientation(90, 90, 0);
    expect(motion.hasData).toBe(false);
    expect(motion.getTarget()).toBeNull();

    setScreenAngle(270);
    globalThis.dispatchEvent(new Event('orientationchange'));
    emitOrientation(20, 90, 0);
    expect(motion.hasData).toBe(true);
    expect(motion.getTarget()).not.toBeNull();
  });

  it('prefers the reliable legacy iPhone angle when Safari swaps landscape axes', async () => {
    vi.stubGlobal('screen', { orientation: { angle: 270, type: 'landscape-primary' } });
    vi.stubGlobal('orientation', 90);
    expect(currentScreenAngle()).toBe(90);
    const motion = createMotion();
    await motion.enable({ landscapeOnly: true });

    emitOrientation(0, 90, 0);
    expect(motion.hasData).toBe(true);
    expect(motion.getTarget()).not.toBeNull();
  });

  it('preserves the calibrated forward direction when the screen rotates', async () => {
    const motion = createMotion();
    await motion.enable();
    const hold = referenceDevice(10, 20, 30, 0);
    emitDevice(hold, 0);
    const before = motion.getTarget()!;

    setScreenAngle(90);
    globalThis.dispatchEvent(new Event('orientationchange'));
    emitDevice(hold, 90);
    const after = motion.getTarget()!;
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
    expect(after.z).toBeCloseTo(before.z);
    expect(after.w).toBeCloseTo(before.w);
  });

  it('starts orientation and gyro permission requests together from one gesture', async () => {
    let grantOrientation: ((value: 'granted') => void) | undefined;
    let grantMotion: ((value: 'granted') => void) | undefined;
    const orientationRequest = vi.fn(() => new Promise<'granted'>((resolve) => { grantOrientation = resolve; }));
    const motionRequest = vi.fn(() => new Promise<'granted'>((resolve) => { grantMotion = resolve; }));
    vi.stubGlobal('DeviceOrientationEvent', class { static requestPermission = orientationRequest; });
    vi.stubGlobal('DeviceMotionEvent', class { static requestPermission = motionRequest; });
    const motion = createMotion();

    const enabling = motion.enable({ gyro: true });
    expect(orientationRequest).toHaveBeenCalledTimes(1);
    expect(motionRequest).toHaveBeenCalledTimes(1);
    grantMotion?.('granted');
    grantOrientation?.('granted');
    await expect(enabling).resolves.toBe(true);
    expect(motion.gyroEnabled).toBe(true);
  });

  it('does not reactivate motion when a permission request finishes after disable', async () => {
    let grantOrientation: ((value: 'granted') => void) | undefined;
    const orientationRequest = vi.fn(() => new Promise<'granted'>((resolve) => { grantOrientation = resolve; }));
    vi.stubGlobal('DeviceOrientationEvent', class { static requestPermission = orientationRequest; });
    const addListener = vi.spyOn(globalThis, 'addEventListener');
    const motion = createMotion();

    const enabling = motion.enable();
    motion.disable();
    grantOrientation?.('granted');
    await expect(enabling).resolves.toBe(false);
    expect(motion.enabled).toBe(false);
    expect(addListener.mock.calls.some(([type]) => type === 'deviceorientation')).toBe(false);
  });

  it('keeps orientation enabled when optional gyro permission is denied', async () => {
    const motionRequest = vi.fn().mockResolvedValue('denied');
    vi.stubGlobal('DeviceMotionEvent', class { static requestPermission = motionRequest; });
    const onStatus = vi.fn();
    const motion = createMotion(onStatus);

    await expect(motion.enable({ gyro: true })).resolves.toBe(true);
    expect(motion.enabled).toBe(true);
    expect(motion.gyroEnabled).toBe(false);
    expect(motion.gyroPermission).toBe('denied');
    expect(onStatus).toHaveBeenLastCalledWith('Motion enabled; gyro access was not granted.', true);
    emitOrientation();
    expect(motion.getTarget()).not.toBeNull();
  });
});
