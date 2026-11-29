import { Euler, MathUtils, Quaternion, Vector3 } from 'three';
import { currentScreenAngle } from './cameraPresentation';

type PermissionState = 'granted' | 'denied' | 'prompt' | 'unsupported';

type MotionEventWithPermission = {
  requestPermission?: () => Promise<'granted' | 'denied'>;
};

export interface GyroSample {
  /** DeviceMotionEvent timestamp in milliseconds. */
  readonly timestamp: number;
  /** Angular velocity in radians per second. */
  readonly angularVelocity: {
    readonly x: number;
    readonly y: number;
    readonly z: number;
  };
}

export interface MotionEnableOptions {
  gyro?: boolean;
  landscapeOnly?: boolean;
  onGyro?: (sample: GyroSample) => void;
}

const SCREEN_TRANSFORM = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -Math.PI / 2);
const SCREEN_AXIS = new Vector3(0, 0, 1);

export class MotionController {
  private deviceQuaternion = new Quaternion();
  private baseDeviceQuaternion = new Quaternion();
  private relativeQuaternion = new Quaternion();
  private calibration = new Quaternion();
  private screenQuaternion = new Quaternion();
  private nextScreenQuaternion = new Quaternion();
  private screenDeltaQuaternion = new Quaternion();
  private gyroFrameQuaternion = new Quaternion();
  private gyroVector = new Vector3();
  private euler = new Euler();
  private listening = false;
  private gyroListening = false;
  private screenListening = false;
  private hasReading = false;
  private screenAngle = Number.NaN;
  private latestGyro: GyroSample | null = null;
  private lastGyroTimestamp: number | null = null;
  private gyroPermissionRequest: Promise<string | null> | null = null;
  private enableGeneration = 0;
  private landscapeOnly = false;
  private onGyro: ((sample: GyroSample) => void) | undefined;

  enabled = false;
  permission: PermissionState = 'prompt';
  gyroPermission: PermissionState = 'prompt';
  sensitivity = 1;

  constructor(private readonly onStatus: (message: string, error?: boolean) => void) {}

  get available(): boolean {
    return 'DeviceOrientationEvent' in globalThis;
  }

  get gyroAvailable(): boolean {
    return 'DeviceMotionEvent' in globalThis;
  }

  get gyroEnabled(): boolean {
    return this.gyroListening;
  }

  get hasData(): boolean {
    return this.hasReading;
  }

  get latestGyroSample(): GyroSample | null {
    return this.latestGyro;
  }

  async enable(options: MotionEnableOptions = {}): Promise<boolean> {
    const generation = ++this.enableGeneration;
    const orientationRequest = this.enabled ? Promise.resolve(true) : this.requestOrientationPermission();
    const gyroRequest = options.gyro && !this.gyroListening
      ? this.requestGyroPermission()
      : Promise.resolve<string | null>(null);

    const [orientationGranted, gyroIssue] = await Promise.all([orientationRequest, gyroRequest]);
    if (generation !== this.enableGeneration) return false;
    if (!orientationGranted) return false;
    const landscapeOnly = options.landscapeOnly === true;
    this.setLandscapeOnly(landscapeOnly);
    if (!this.enabled) {
      this.enabled = true;
      this.hasReading = false;
      this.screenAngle = Number.NaN;
      this.calibration.identity();
      this.screenQuaternion.identity();
      globalThis.addEventListener('deviceorientation', this.handleOrientation, true);
      globalThis.addEventListener('orientationchange', this.handleScreenChange, true);
      globalThis.screen?.orientation?.addEventListener?.('change', this.handleScreenChange);
      this.listening = true;
      this.screenListening = true;
    }

    if (options.gyro && gyroIssue === null) this.startGyroListening();
    else if (!options.gyro) this.stopGyro();
    this.onGyro = options.onGyro;
    if (gyroIssue) {
      this.onStatus(`Motion enabled; ${gyroIssue}`, true);
    } else {
      this.onStatus('Motion enabled. Hold the phone still to set your forward direction.');
    }
    return true;
  }

  disable(): void {
    this.enableGeneration += 1;
    this.enabled = false;
    if (this.listening) globalThis.removeEventListener('deviceorientation', this.handleOrientation, true);
    if (this.screenListening) {
      globalThis.removeEventListener('orientationchange', this.handleScreenChange, true);
      globalThis.screen?.orientation?.removeEventListener?.('change', this.handleScreenChange);
    }
    this.listening = false;
    this.screenListening = false;
    this.stopGyro();
    this.hasReading = false;
    this.landscapeOnly = false;
    this.onStatus('Touch-look enabled.');
  }

  setLandscapeOnly(landscapeOnly: boolean): void {
    const enteringLandscapeOnly = landscapeOnly && !this.landscapeOnly;
    this.landscapeOnly = landscapeOnly;
    if (enteringLandscapeOnly) {
      this.hasReading = false;
      this.calibration.identity();
    }
  }

  private async requestOrientationPermission(): Promise<boolean> {
    if (!this.available) {
      this.permission = 'unsupported';
      this.onStatus('Motion sensors are unavailable. Touch-look remains active.', true);
      return false;
    }
    try {
      const constructor = DeviceOrientationEvent as unknown as MotionEventWithPermission;
      if (typeof constructor.requestPermission === 'function') {
        const result = await constructor.requestPermission();
        this.permission = result;
        if (result !== 'granted') {
          this.onStatus('Motion access was not granted. Touch-look remains active.', true);
          return false;
        }
      } else {
        this.permission = 'granted';
      }
      return true;
    } catch (error) {
      this.permission = 'denied';
      this.onStatus(error instanceof Error ? error.message : 'Motion access failed.', true);
      return false;
    }
  }

  private requestGyroPermission(): Promise<string | null> {
    if (this.gyroPermissionRequest) return this.gyroPermissionRequest;
    const request = this.requestGyroPermissionOnce();
    this.gyroPermissionRequest = request;
    const clear = (): void => {
      if (this.gyroPermissionRequest === request) this.gyroPermissionRequest = null;
    };
    void request.then(clear, clear);
    return request;
  }

  private async requestGyroPermissionOnce(): Promise<string | null> {
    if (!this.gyroAvailable) {
      this.gyroPermission = 'unsupported';
      return 'gyro samples are unavailable.';
    }
    try {
      const constructor = DeviceMotionEvent as unknown as MotionEventWithPermission;
      if (typeof constructor.requestPermission === 'function') {
        const result = await constructor.requestPermission();
        this.gyroPermission = result;
        if (result !== 'granted') return 'gyro access was not granted.';
      } else {
        this.gyroPermission = 'granted';
      }
      return null;
    } catch (error) {
      this.gyroPermission = 'denied';
      return error instanceof Error ? `gyro access failed: ${error.message}` : 'gyro access failed.';
    }
  }

  private startGyroListening(): void {
    if (this.gyroListening) return;
    globalThis.addEventListener('devicemotion', this.handleMotion, true);
    this.gyroListening = true;
    this.latestGyro = null;
    this.lastGyroTimestamp = null;
  }

  private stopGyro(): void {
    if (this.gyroListening) globalThis.removeEventListener('devicemotion', this.handleMotion, true);
    this.gyroListening = false;
    this.latestGyro = null;
    this.lastGyroTimestamp = null;
    this.onGyro = undefined;
  }

  calibrate(): void {
    if (!this.hasData) {
      this.onStatus('Waiting for the first orientation reading before calibration.', true);
      return;
    }
    this.calibration.copy(this.deviceQuaternion).invert();
    this.onStatus('Orientation calibrated. Look straight ahead to recenter.');
  }

  getTarget(): Quaternion | null {
    if (!this.enabled || !this.hasData) return null;
    this.relativeQuaternion.copy(this.calibration).multiply(this.deviceQuaternion);
    const target = new Quaternion().slerp(this.relativeQuaternion, MathUtils.clamp(this.sensitivity, 0.25, 2));
    return target;
  }

  private handleMotion = (event: DeviceMotionEvent): void => {
    if (!this.gyroListening) return;
    const rate = event.rotationRate;
    const timestamp = event.timeStamp;
    if (!rate || !Number.isFinite(timestamp)) return;
    const screenAngle = currentScreenAngle();
    if (this.landscapeOnly && !this.isLandscapeAngle(screenAngle)) return;
    const x = MathUtils.degToRad(rate.beta ?? Number.NaN);
    const y = MathUtils.degToRad(rate.gamma ?? Number.NaN);
    const z = MathUtils.degToRad(rate.alpha ?? Number.NaN);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    if (this.lastGyroTimestamp !== null && timestamp <= this.lastGyroTimestamp) return;
    this.applyScreenOrientation(screenAngle);
    this.gyroFrameQuaternion.copy(this.calibration).multiply(this.screenQuaternion).multiply(SCREEN_TRANSFORM);
    this.gyroVector.set(x, y, z).applyQuaternion(this.gyroFrameQuaternion);
    this.lastGyroTimestamp = timestamp;
    const sample: GyroSample = {
      timestamp,
      angularVelocity: { x: this.gyroVector.x, y: this.gyroVector.y, z: this.gyroVector.z },
    };
    this.latestGyro = sample;
    this.onGyro?.(sample);
  };

  private handleScreenChange = (): void => {
    const angle = currentScreenAngle();
    if (this.landscapeOnly && !this.isLandscapeAngle(angle)) {
      this.hasReading = false;
      return;
    }
    this.applyScreenOrientation(angle);
  };

  private isLandscapeAngle(angle: number): boolean {
    return Math.abs(angle - 90) < 0.01 || Math.abs(angle - 270) < 0.01;
  }

  private applyScreenOrientation(angle: number): void {
    const next = this.nextScreenQuaternion.setFromAxisAngle(SCREEN_AXIS, -MathUtils.degToRad(angle));
    const changed = !Number.isFinite(this.screenAngle) || Math.abs(angle - this.screenAngle) > 0.01;
    if (changed && this.hasReading) {
      this.calibration.multiply(this.screenQuaternion).multiply(this.screenDeltaQuaternion.copy(next).invert()).normalize();
    }
    this.screenAngle = angle;
    this.screenQuaternion.copy(next);
    this.deviceQuaternion.copy(this.baseDeviceQuaternion).premultiply(this.screenQuaternion).normalize();
  }

  private handleOrientation = (event: DeviceOrientationEvent): void => {
    if (event.alpha == null && event.beta == null && event.gamma == null) return;
    const screenAngle = currentScreenAngle();
    if (this.landscapeOnly && !this.isLandscapeAngle(screenAngle)) return;
    const alpha = MathUtils.degToRad(event.alpha ?? 0);
    const beta = MathUtils.degToRad(event.beta ?? 0);
    const gamma = MathUtils.degToRad(event.gamma ?? 0);
    this.euler.set(beta, alpha, -gamma, 'YXZ');
    this.baseDeviceQuaternion.setFromEuler(this.euler).multiply(SCREEN_TRANSFORM);
    this.applyScreenOrientation(screenAngle);
    if (!this.hasReading) {
      this.calibration.copy(this.deviceQuaternion).invert();
      this.hasReading = true;
      this.onStatus('Motion tracking active.');
    }
  };
}
