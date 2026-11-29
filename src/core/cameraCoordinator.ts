import type { CameraFacingMode, CameraLease, CameraSource } from './camera';

interface ActiveCameraLease {
  camera: CameraSource;
  lease: CameraLease;
}

export class CameraCoordinator {
  private readonly desired = new Map<string, CameraFacingMode>();
  private readonly active = new Map<string, ActiveCameraLease>();
  private generation = 0;
  private vrLease: CameraLease | null = null;
  private vrActive = false;

  constructor(
    private readonly rearCamera: CameraSource,
    private readonly frontCamera: CameraSource,
  ) {}

  async acquire(owner: string, preferFront: boolean): Promise<CameraFacingMode | null> {
    const generation = this.generation;
    const desired: CameraFacingMode = preferFront && !this.vrActive ? 'user' : 'environment';
    this.desired.set(owner, desired);
    const current = this.active.get(owner);
    if (current && current.camera.requestedFacingMode === desired && current.camera.ready) return desired;
    if (desired === 'environment') return this.acquireFrom(owner, this.rearCamera, generation);
    try {
      return await this.acquireFrom(owner, this.frontCamera, generation);
    } catch {
      if (generation !== this.generation) return null;
      return this.acquireFrom(owner, this.rearCamera, generation);
    }
  }

  release(owner: string): void {
    this.generation += 1;
    this.desired.delete(owner);
    this.active.get(owner)?.lease.release();
    this.active.delete(owner);
  }

  releaseAll(): void {
    this.generation += 1;
    this.desired.clear();
    for (const entry of this.active.values()) entry.lease.release();
    this.active.clear();
    this.vrLease?.release();
    this.vrLease = null;
    this.vrActive = false;
  }

  getCamera(owner: string | null): CameraSource {
    if (!owner) return this.rearCamera;
    return this.active.get(owner)?.camera ?? this.rearCamera;
  }

  getSource(owner: string | null): CameraFacingMode {
    if (!owner) return 'environment';
    return this.active.get(owner)?.camera.requestedFacingMode ?? 'environment';
  }

  async enterVr(): Promise<boolean> {
    if (this.vrActive) return Boolean(this.vrLease);
    const generation = ++this.generation;
    this.vrActive = true;
    const previousDesired = new Map(this.desired);
    let lease: CameraLease | null = null;
    try {
      lease = await this.rearCamera.acquire(`vr-passthrough:${generation}`);
      if (generation !== this.generation || !this.vrActive) {
        lease.release();
        return false;
      }
      this.vrLease = lease;
      for (const [owner] of this.desired) {
        this.desired.set(owner, 'environment');
        const acquired = await this.acquireFrom(owner, this.rearCamera, generation);
        if (!acquired) throw new Error('The rear camera could not take over hand tracking.');
      }
      return true;
    } catch {
      lease?.release();
      if (this.vrLease === lease) this.vrLease = null;
      this.desired.clear();
      for (const [owner, source] of previousDesired) this.desired.set(owner, source);
      this.vrActive = false;
      return false;
    }
  }

  exitVr(): void {
    if (!this.vrActive && !this.vrLease) return;
    this.generation += 1;
    this.vrActive = false;
    this.vrLease?.release();
    this.vrLease = null;
  }

  private async acquireFrom(owner: string, camera: CameraSource, generation: number): Promise<CameraFacingMode | null> {
    const lease = await camera.acquire(owner);
    if (generation !== this.generation || this.desired.get(owner) !== camera.requestedFacingMode) {
      lease.release();
      return null;
    }
    const previous = this.active.get(owner);
    if (previous && previous.camera !== camera) previous.lease.release();
    this.active.set(owner, { camera, lease });
    return camera.requestedFacingMode;
  }
}
