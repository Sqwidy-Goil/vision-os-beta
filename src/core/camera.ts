export interface CameraLease {
  readonly stream: MediaStream;
  release(): void;
}

const LEGACY_OWNER = Symbol('legacy camera owner');
type CameraOwner = string | typeof LEGACY_OWNER;

export type CameraFacingMode = 'environment' | 'user';

export class CameraSource {
  readonly video = document.createElement('video');
  readonly requestedFacingMode: CameraFacingMode;
  private stream: MediaStream | null = null;
  private starting: Promise<MediaStream> | null = null;
  private readonly leases = new Map<CameraOwner, Promise<CameraLease>>();
  private frameCost = 0;
  private generation = 0;

  active = false;
  facingMode = 'unknown';

  constructor(
    private readonly onStatus: (message: string, error?: boolean) => void,
    requestedFacingMode: CameraFacingMode,
    private readonly label: string,
  ) {
    this.requestedFacingMode = requestedFacingMode;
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

  private resumePlayback = (): void => {
    if (!this.active || !this.stream || !this.video.paused) return;
    void this.video.play().catch(() => {
      if (this.active) this.onStatus(`${this.label} playback is paused. Retry camera access to resume it.`, true);
    });
  };

  private handleVisibilityChange = (): void => {
    if (document.visibilityState === 'visible') this.resumePlayback();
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
    const acquisition: Promise<CameraLease> = this.openCamera().then((stream) => {
      if (this.leases.get(owner) !== acquisition) throw new Error('Camera lease cancelled.');
      let released = false;
      return {
        stream,
        release: () => {
          if (released) return;
          released = true;
          this.releaseLease(owner, acquisition);
        },
      };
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
    if (this.active && this.stream) {
      if (this.video.paused) await this.video.play();
      return this.stream;
    }
    if (this.starting) return this.starting;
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
      this.onStatus('Camera access requires HTTPS and a browser with getUserMedia.', true);
      throw new Error('Camera API unavailable.');
    }
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: this.requestedFacingMode },
          width: { ideal: this.frameCost > 24 ? 960 : 1280 },
          height: { ideal: this.frameCost > 24 ? 540 : 720 },
          frameRate: { ideal: 30, max: 30 },
        },
      });
      if (generation !== this.generation) throw new Error('Camera request cancelled.');
      const track = stream.getVideoTracks()[0];
      const settings = track?.getSettings();
      track?.addEventListener('ended', () => {
        if (this.stream !== stream) return;
        this.stopCamera('Camera stream ended.', true);
      });
      this.facingMode = settings?.facingMode ?? 'unknown';
      const wrongCamera = this.requestedFacingMode === 'environment' ? this.facingMode === 'user' : this.facingMode === 'environment';
      if (wrongCamera) {
        const message = this.requestedFacingMode === 'environment'
          ? 'Only the front camera was returned. VISI0N OS did not switch silently.'
          : 'Only the rear camera was returned. Front hand tracking did not switch silently.';
        throw new Error(message);
      }
      this.stream = stream;
      this.video.srcObject = stream;
      await this.video.play();
      if (generation !== this.generation || this.stream !== stream) throw new Error('Camera request cancelled.');
      this.active = true;
      this.onStatus(this.facingMode === 'unknown'
        ? `${this.label} active; the browser did not report the selected camera.`
        : `${this.label} active.`);
      return stream;
    } catch (error) {
      stream?.getTracks().forEach((track) => track.stop());
      if (generation === this.generation) {
        const message = error instanceof Error ? error.message : 'Camera permission failed.';
        this.stopCamera(message, true);
      }
      throw error;
    }
  }

  private stopCamera(message: string, error = false): void {
    this.generation += 1;
    this.leases.clear();
    this.starting = null;
    const stream = this.stream;
    this.stream = null;
    this.video.srcObject = null;
    this.active = false;
    this.facingMode = 'unknown';
    stream?.getTracks().forEach((track) => track.stop());
    this.onStatus(message, error);
  }

  recordFrameCost(milliseconds: number): void {
    this.frameCost = this.frameCost * 0.9 + milliseconds * 0.1;
  }

  get ready(): boolean {
    return this.active && this.video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
  }
}

export class RearCamera extends CameraSource {
  constructor(onStatus: (message: string, error?: boolean) => void) {
    super(onStatus, 'environment', 'Rear camera');
  }
}

export class FrontCamera extends CameraSource {
  constructor(onStatus: (message: string, error?: boolean) => void) {
    super(onStatus, 'user', 'Front camera');
  }
}
