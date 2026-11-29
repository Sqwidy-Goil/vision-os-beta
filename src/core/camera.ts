import { CameraFramePump, type CameraFrameSample } from './cameraFramePump';

export interface CameraLease {
  readonly stream: MediaStream;
  release(): void;
}

export type CameraHealth = 'idle' | 'starting' | 'live' | 'degraded' | 'recovering' | 'ended' | 'failed';
export type CameraFacingMode = 'environment' | 'user';

export interface CameraSourceOptions {
  startupTimeoutMs?: number;
  stallTimeoutMs?: number;
  watchdogIntervalMs?: number;
}

const LEGACY_OWNER = Symbol('legacy camera owner');
type CameraOwner = string | typeof LEGACY_OWNER;

export class CameraSource {
  readonly video = document.createElement('video');
  readonly requestedFacingMode: CameraFacingMode;
  private stream: MediaStream | null = null;
  private starting: Promise<MediaStream> | null = null;
  private readonly leases = new Map<CameraOwner, Promise<CameraLease>>();
  private readonly frameListeners = new Set<(sample: CameraFrameSample) => void>();
  private readonly framePump = new CameraFramePump();
  private readonly startupTimeoutMs: number;
  private readonly stallTimeoutMs: number;
  private readonly watchdogIntervalMs: number;
  private detachStream: (() => void) | null = null;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private frameCost = 0;
  private generation = 0;
  private lastFrameAt = 0;
  private lastRecoveryAt = 0;
  private recoveryStage: 'playback' | 'restart' | null = null;
  private recovering = false;

  active = false;
  facingMode = 'unknown';
  health: CameraHealth = 'idle';

  constructor(
    private readonly onStatus: (message: string, error?: boolean) => void,
    requestedFacingMode: CameraFacingMode,
    private readonly label: string,
    options: CameraSourceOptions = {},
  ) {
    this.requestedFacingMode = requestedFacingMode;
    this.startupTimeoutMs = options.startupTimeoutMs ?? 15_000;
    this.stallTimeoutMs = options.stallTimeoutMs ?? 1_800;
    this.watchdogIntervalMs = options.watchdogIntervalMs ?? 1_000;
    this.video.playsInline = true;
    this.video.muted = true;
    this.video.autoplay = true;
    this.video.setAttribute('playsinline', '');
    this.video.addEventListener('pause', this.resumePlayback);
    this.video.addEventListener('waiting', this.resumePlayback);
    this.video.addEventListener('stalled', this.resumePlayback);
    if (typeof globalThis.addEventListener === 'function') {
      globalThis.addEventListener('visibilitychange', this.handleVisibilityChange);
    }
  }

  get ready(): boolean {
    return this.active && this.health !== 'failed' && this.health !== 'ended'
      && performance.now() - this.lastFrameAt <= this.stallTimeoutMs;
  }

  get frameAge(): number {
    return this.lastFrameAt ? performance.now() - this.lastFrameAt : Infinity;
  }

  addFrameListener(listener: (sample: CameraFrameSample) => void): () => void {
    this.frameListeners.add(listener);
    return () => this.frameListeners.delete(listener);
  }

  private setHealth(health: CameraHealth): void {
    this.health = health;
  }

  private resumePlayback = (): void => {
    if (!this.active || !this.stream) return;
    if (!this.video.paused && this.video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) return;
    void this.video.play().catch(() => {
      if (this.active) this.onStatus(`${this.label} playback is paused. Retry camera access to resume it.`, true);
    });
  };

  private handleVisibilityChange = (): void => {
    if (document.visibilityState !== 'visible' || !this.active) return;
    this.resumePlayback();
    if (this.frameAge > this.stallTimeoutMs) void this.recover();
  };

  async acquire(owner: string): Promise<CameraLease> {
    if (!owner.trim()) throw new Error('Camera lease owner must not be empty.');
    return this.acquireLease(owner);
  }

  release(owner: string): void {
    this.releaseLease(owner);
  }

  async start(): Promise<boolean> {
    await this.acquireLease(LEGACY_OWNER);
    return true;
  }

  stop(): void {
    if (!this.leases.has(LEGACY_OWNER) && this.leases.size === 0) {
      this.stopCamera('Camera off.');
      return;
    }
    this.releaseLease(LEGACY_OWNER);
  }

  stopAll(): void {
    this.stopCamera('Camera off.');
  }

  private acquireLease(owner: CameraOwner): Promise<CameraLease> {
    const existing = this.leases.get(owner);
    if (existing) return existing;
    const acquisition: Promise<CameraLease> = this.openCamera().then((acquiredStream): CameraLease => {
      if (this.leases.get(owner) !== acquisition) throw new Error('Camera lease cancelled.');
      let released = false;
      const lease = {
        release: () => {
          if (released) return;
          released = true;
          this.releaseLease(owner, acquisition);
        },
      } as CameraLease;
      Object.defineProperty(lease, 'stream', {
        enumerable: true,
        get: () => this.stream ?? acquiredStream,
      });
      return lease;
    }).catch((error: unknown) => {
      if (this.leases.get(owner) === acquisition) this.leases.delete(owner);
      throw error;
    });
    this.leases.set(owner, acquisition);
    return acquisition;
  }

  private releaseLease(owner: CameraOwner, expected?: Promise<CameraLease>): void {
    if (expected && this.leases.get(owner) !== expected) return;
    if (!this.leases.delete(owner) || this.leases.size > 0) return;
    this.stopCamera('Camera off.');
  }

  private async openCamera(): Promise<MediaStream> {
    const currentStream = this.stream;
    if (this.active && currentStream) {
      if (!this.ready) await this.recover();
      else this.resumePlayback();
      if (this.active && this.stream) return this.stream;
      throw new Error(`${this.label} remained stalled.`);
    }
    const starting = this.starting;
    if (starting) return starting;
    const generation = ++this.generation;
    const request = this.startCamera(generation);
    this.starting = request;
    try {
      return await request;
    } finally {
      if (this.starting === request) this.starting = null;
    }
  }

  private async startCamera(generation: number): Promise<MediaStream> {
    if (!navigator.mediaDevices?.getUserMedia) {
      this.setHealth('failed');
      this.onStatus('Camera access requires HTTPS and a browser with getUserMedia.', true);
      throw new Error('Camera API unavailable.');
    }
    this.setHealth('starting');
    let stream: MediaStream | null = null;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const request = navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: this.requestedFacingMode },
          width: { ideal: this.frameCost > 24 ? 960 : 1280 },
          height: { ideal: this.frameCost > 24 ? 540 : 720 },
          frameRate: { ideal: 30, max: 30 },
        },
      }).then((result) => {
        if (generation !== this.generation) {
          result.getTracks().forEach((track) => track.stop());
          throw new Error('Camera request cancelled.');
        }
        return result;
      });
      stream = await Promise.race([
        request,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error(`${this.label} request timed out.`)), this.startupTimeoutMs);
        }),
      ]);
      if (timeout) clearTimeout(timeout);
      if (!stream) throw new Error(`${this.label} request returned no stream.`);
      const track = stream.getVideoTracks()[0];
      if (!track) throw new Error('The camera returned no video track.');
      const settings = track.getSettings();
      this.facingMode = settings?.facingMode ?? 'unknown';
      const wrongCamera = this.requestedFacingMode === 'environment' ? this.facingMode === 'user' : this.facingMode === 'environment';
      if (wrongCamera) {
        const message = this.requestedFacingMode === 'environment'
          ? 'Only the front camera was returned. VISI0N OS did not switch silently.'
          : 'Only the rear camera was returned. Front hand tracking did not switch silently.';
        throw new Error(message);
      }
      this.attachStream(stream);
      await this.waitForPlayback(stream, generation);
      if (generation !== this.generation || this.stream !== stream) throw new Error('Camera request cancelled.');
      this.active = true;
      this.lastFrameAt = performance.now();
      this.lastRecoveryAt = 0;
      this.recoveryStage = null;
      this.recovering = false;
      this.setHealth('live');
      this.framePump.start(this.video, this.handleFrame);
      this.startWatchdog();
      this.onStatus(this.facingMode === 'unknown'
        ? `${this.label} active; the browser did not report the selected camera.`
        : `${this.label} active.`);
      return stream;
    } catch (error) {
      if (timeout) clearTimeout(timeout);
      stream?.getTracks().forEach((track) => track.stop());
      if (generation === this.generation) {
        this.setHealth('failed');
        this.stopCamera(error instanceof Error ? error.message : 'Camera permission failed.', true, 'failed');
      }
      throw error;
    }
  }

  private attachStream(stream: MediaStream): void {
    this.detachStream?.();
    const track = stream.getVideoTracks()[0];
    const ended = () => {
      if (this.stream !== stream) return;
      this.setHealth('ended');
      void this.recover();
    };
    const muted = () => {
      if (this.stream !== stream || this.health === 'recovering') return;
      this.setHealth('degraded');
      this.onStatus(`${this.label} stopped sending images. Recovering…`, true);
    };
    const unmuted = () => {
      if (this.stream === stream) this.resumePlayback();
    };
    track?.addEventListener('ended', ended);
    track?.addEventListener('mute', muted);
    track?.addEventListener('unmute', unmuted);
    this.detachStream = () => {
      track?.removeEventListener?.('ended', ended);
      track?.removeEventListener?.('mute', muted);
      track?.removeEventListener?.('unmute', unmuted);
    };
    this.stream = stream;
    this.video.srcObject = stream;
  }

  private async waitForPlayback(stream: MediaStream, generation: number): Promise<void> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.video.play(),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error(`${this.label} playback timed out.`)), 6_000);
        }),
      ]);
      if (timeout) clearTimeout(timeout);
      const deadline = performance.now() + 2_000;
      while (this.video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA && performance.now() < deadline) {
        if (generation !== this.generation || this.stream !== stream) throw new Error('Camera request cancelled.');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      if (this.video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) throw new Error(`${this.label} did not produce a first frame.`);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  private handleFrame = (sample: CameraFrameSample): void => {
    if (!this.active || !this.stream) return;
    this.lastFrameAt = sample.capturedAt;
    this.lastRecoveryAt = 0;
    this.recoveryStage = null;
    this.recovering = false;
    if (this.health !== 'live') {
      this.setHealth('live');
      this.onStatus(`${this.label} live.`);
    }
    for (const listener of this.frameListeners) listener(sample);
  };

  private startWatchdog(): void {
    if (this.watchdog !== null) clearInterval(this.watchdog);
    this.watchdog = setInterval(() => {
      if (!this.active || this.health === 'failed' || document.visibilityState !== 'visible' || this.recovering) return;
      if (this.frameAge <= this.stallTimeoutMs) return;
      void this.recover();
    }, this.watchdogIntervalMs);
  }

  async recover(): Promise<boolean> {
    if (!this.active || !this.stream || this.health === 'failed') return false;
    if (this.recovering) return false;
    this.recovering = true;
    this.setHealth('recovering');
    try {
      const track = this.stream.getVideoTracks()[0];
      if (track?.readyState === 'ended') {
        await this.restartStream();
        return this.active && this.ready;
      }
      if (!this.recoveryStage) {
        this.recoveryStage = 'playback';
        this.lastRecoveryAt = performance.now();
        this.onStatus(`${this.label} image stalled; resuming playback…`, true);
        this.video.srcObject = this.stream;
        await Promise.race([
          this.video.play(),
          new Promise((resolve) => setTimeout(resolve, 1_200)),
        ]);
      } else if (performance.now() - this.lastRecoveryAt >= 1_200) {
        this.recoveryStage = 'restart';
        this.lastRecoveryAt = performance.now();
        this.onStatus(`${this.label} is still stalled; reopening the camera…`, true);
        await this.restartStream();
      }
      return this.active && this.ready;
    } catch (error) {
      if (this.leases.size === 0) return false;
      this.setHealth('failed');
      this.stopCamera(`${this.label} recovery failed: ${error instanceof Error ? error.message : 'unknown error'}.`, true, 'failed');
      return false;
    } finally {
      this.recovering = false;
    }
  }

  private async restartStream(): Promise<void> {
    if (!this.stream) return;
    const previous = this.stream;
    this.generation += 1;
    this.framePump.stop();
    this.detachStream?.();
    this.detachStream = null;
    this.video.srcObject = null;
    previous.getTracks().forEach((track) => track.stop());
    this.stream = null;
    this.active = false;
    this.starting = null;
    this.setHealth('recovering');
    if (this.leases.size === 0) {
      this.stopCamera('Camera off.');
      return;
    }
    await this.openCamera();
  }

  private stopCamera(message: string, error = false, health: CameraHealth = 'idle'): void {
    this.generation += 1;
    this.leases.clear();
    this.starting = null;
    this.framePump.stop();
    if (this.watchdog !== null) clearInterval(this.watchdog);
    this.watchdog = null;
    this.detachStream?.();
    this.detachStream = null;
    const stream = this.stream;
    this.stream = null;
    this.video.srcObject = null;
    this.active = false;
    this.facingMode = 'unknown';
    this.lastFrameAt = 0;
    this.recoveryStage = null;
    this.recovering = false;
    this.setHealth(health);
    stream?.getTracks().forEach((track) => track.stop());
    this.onStatus(message, error);
  }

  recordFrameCost(milliseconds: number): void {
    this.frameCost = this.frameCost * 0.9 + milliseconds * 0.1;
  }

  dispose(): void {
    this.stopCamera('Camera off.');
    this.frameListeners.clear();
    this.video.removeEventListener('pause', this.resumePlayback);
    this.video.removeEventListener('waiting', this.resumePlayback);
    this.video.removeEventListener('stalled', this.resumePlayback);
    if (typeof globalThis.removeEventListener === 'function') {
      globalThis.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }
  }
}

export class RearCamera extends CameraSource {
  constructor(onStatus: (message: string, error?: boolean) => void, options?: CameraSourceOptions) {
    super(onStatus, 'environment', 'Rear camera', options);
  }
}

export class FrontCamera extends CameraSource {
  constructor(onStatus: (message: string, error?: boolean) => void, options?: CameraSourceOptions) {
    super(onStatus, 'user', 'Front camera', options);
  }
}
