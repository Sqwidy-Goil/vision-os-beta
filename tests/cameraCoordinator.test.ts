import { describe, expect, it, vi } from 'vitest';
import { CameraCoordinator } from '../src/core/cameraCoordinator';
import type { CameraFacingMode, CameraLease, CameraSource } from '../src/core/camera';

class CameraStub {
  readonly acquisitions: Array<{ owner: string; lease: CameraLease }> = [];
  ready = true;
  failNext = false;

  constructor(readonly requestedFacingMode: CameraFacingMode) {}

  acquire = vi.fn(async (owner: string): Promise<CameraLease> => {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('Camera unavailable');
    }
    const lease = { stream: {} as MediaStream, release: vi.fn() };
    this.acquisitions.push({ owner, lease });
    return lease;
  });
}

function coordinator() {
  const calls: string[] = [];
  const rear = new CameraStub('environment');
  const front = new CameraStub('user');
  const originalRear = rear.acquire.getMockImplementation();
  const originalFront = front.acquire.getMockImplementation();
  rear.acquire.mockImplementation(async (owner) => {
    calls.push(`rear:${owner}`);
    return originalRear!(owner);
  });
  front.acquire.mockImplementation(async (owner) => {
    calls.push(`front:${owner}`);
    return originalFront!(owner);
  });
  return {
    coordinator: new CameraCoordinator(rear as unknown as CameraSource, front as unknown as CameraSource),
    rear,
    front,
    calls,
  };
}

describe('CameraCoordinator', () => {
  it('acquires the rear passthrough before moving front hands to the rear camera', async () => {
    const { coordinator: camera, rear, front, calls } = coordinator();
    await camera.acquire('hands', true);
    expect(front.acquire).toHaveBeenCalledTimes(1);

    await expect(camera.enterVr()).resolves.toBe(true);

    expect(calls[1]).toMatch(/^rear:vr-passthrough:\d+$/);
    expect(camera.getSource('hands')).toBe('environment');
    expect(camera.getCamera('hands')).toBe(rear);
    expect(front.acquisitions[0].lease.release).toHaveBeenCalledTimes(1);
    expect(rear.acquire).toHaveBeenCalledTimes(2);
  });

  it('releases a delayed front acquisition after VR has already selected the rear camera', async () => {
    const { coordinator: camera, rear, front } = coordinator();
    let resolveFront: ((lease: CameraLease) => void) | undefined;
    front.acquire.mockImplementationOnce(() => new Promise<CameraLease>((resolve) => { resolveFront = resolve; }));
    const pending = camera.acquire('hands', true);

    await expect(camera.enterVr()).resolves.toBe(true);
    const delayedLease = { stream: {} as MediaStream, release: vi.fn() };
    resolveFront?.(delayedLease);
    await expect(pending).resolves.toBeNull();

    expect(delayedLease.release).toHaveBeenCalledTimes(1);
    expect(camera.getCamera('hands')).toBe(rear);
    expect(front.acquire).toHaveBeenCalledTimes(1);
  });

  it('does not probe the front camera on repeated VR cycles', async () => {
    const { coordinator: camera, front } = coordinator();
    await camera.acquire('hands', false);
    await camera.enterVr();
    camera.exitVr();
    await camera.enterVr();
    camera.exitVr();

    expect(front.acquire).not.toHaveBeenCalled();
    expect(camera.getSource('hands')).toBe('environment');
  });

  it('rolls back VR entry without interrupting front hands when the rear camera fails', async () => {
    const { coordinator: camera, rear, front } = coordinator();
    await camera.acquire('hands', true);
    rear.failNext = true;

    await expect(camera.enterVr()).resolves.toBe(false);

    expect(camera.getCamera('hands')).toBe(front);
    expect(front.acquisitions[0].lease.release).not.toHaveBeenCalled();
  });
});
