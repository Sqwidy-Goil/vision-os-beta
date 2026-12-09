import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Vector3 } from 'three';
import { MotionController } from '../src/core/motion';

/**
 * iPhone Safari, held in landscape, camera looking straight ahead.
 *
 * These are the numbers Safari actually reports on a phone lying level in landscape: the
 * orientation Euler is (beta, alpha, -gamma) in YXZ order, and the screen angle comes from
 * window.orientation / screen.orientation.angle. With the phone held level and looking
 * north, `forward` must be (0, 0, -1) and `up` must be (0, 1, 0) — anything else means the
 * room is rotated or tipped, which is exactly what a user sees as "the world is sideways".
 */
const FORWARD = new Vector3(0, 0, -1);

function emitOrientation(alpha: number, beta: number, gamma: number): void {
  const event = new Event('deviceorientation');
  Object.defineProperties(event, {
    alpha: { value: alpha },
    beta: { value: beta },
    gamma: { value: gamma },
  });
  globalThis.dispatchEvent(event);
}

function setScreenAngle(angle: number): void {
  vi.stubGlobal('screen', { orientation: { angle } });
}

function forwardOf(motion: MotionController): Vector3 {
  const q = motion.getTarget();
  expect(q).not.toBeNull();
  return new Vector3(0, 0, -1).applyQuaternion(q!).normalize();
}

function upOf(motion: MotionController): Vector3 {
  const q = motion.getTarget();
  expect(q).not.toBeNull();
  return new Vector3(0, 1, 0).applyQuaternion(q!).normalize();
}

describe('iPhone held in landscape', () => {
  let motion: MotionController;

  beforeEach(() => {
    const listeners = new Map<string, Set<(event: Event) => void>>();
    vi.stubGlobal('addEventListener', (type: string, listener: (event: Event) => void) => {
      const handlers = listeners.get(type) ?? new Set();
      handlers.add(listener);
      listeners.set(type, handlers);
    });
    vi.stubGlobal('removeEventListener', (type: string, listener: (event: Event) => void) => {
      listeners.get(type)?.delete(listener);
    });
    vi.stubGlobal('dispatchEvent', (event: Event) => {
      listeners.get(event.type)?.forEach((listener) => listener(event));
      return true;
    });
    vi.stubGlobal('DeviceOrientationEvent', class {});
    vi.stubGlobal('screen', { orientation: { angle: 0 } });
    motion = new MotionController(vi.fn());
  });

  afterEach(() => {
    motion.disable();
    vi.unstubAllGlobals();
  });

  it('starts with the horizon level and the view looking ahead when the phone is held level (landscape-left)', async () => {
    setScreenAngle(90);
    await motion.enable({ landscapeOnly: true });
    emitOrientation(0, 0, -90);

    expect(upOf(motion).y).toBeCloseTo(1, 2);
    expect(forwardOf(motion).dot(FORWARD)).toBeCloseTo(1, 2);
  });

  it('keeps the horizon level in landscape-right too', async () => {
    setScreenAngle(270);
    await motion.enable({ landscapeOnly: true });
    emitOrientation(0, 90, 90);

    expect(upOf(motion).y).toBeCloseTo(1, 2);
    expect(forwardOf(motion).dot(FORWARD)).toBeCloseTo(1, 2);
  });

  it('turns the view left and right when the phone pivots in the hand', async () => {
    setScreenAngle(90);
    await motion.enable({ landscapeOnly: true });
    emitOrientation(0, 0, -90);
    const level = forwardOf(motion);

    // Turning the phone clockwise (seen from above) is what "look right" feels like.
    // In landscape-left that rotation is reported through alpha, not gamma.
    emitOrientation(-30, 0, -90);
    const pivoted = forwardOf(motion);
    const yaw = Math.atan2(pivoted.x, -pivoted.z) - Math.atan2(level.x, -level.z);
    expect(Math.abs(yaw)).toBeGreaterThan(0.2);
  });

  it('tips the view up and down when the phone tilts, without spinning the room', async () => {
    setScreenAngle(90);
    await motion.enable({ landscapeOnly: true });
    emitOrientation(0, 0, -90);
    const level = forwardOf(motion);

    // In landscape the pitch axis of the phone is gamma: beta is the roll of the screen.
    emitOrientation(0, 0, -70);
    const tipped = forwardOf(motion);

    expect(Math.abs(tipped.y - level.y)).toBeGreaterThan(0.1);
    expect(Math.atan2(tipped.x, -tipped.z)).toBeCloseTo(Math.atan2(level.x, -level.z), 2);
  });
});
