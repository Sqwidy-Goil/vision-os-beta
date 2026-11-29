import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drawCameraFrame } from '../src/core/cameraFrame';
import { CameraAnalysisClient } from '../src/services/cameraAnalysis';

vi.mock('../src/core/cameraFrame', () => ({ drawCameraFrame: vi.fn() }));

class AnalysisWorkerStub {
  static instances: AnalysisWorkerStub[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  posted: Array<{ message: Record<string, unknown>; transfer: Transferable[] }> = [];
  terminated = false;

  constructor() {
    AnalysisWorkerStub.instances.push(this);
  }

  postMessage(message: Record<string, unknown>, transfer: Transferable[] = []): void {
    this.posted.push({ message, transfer });
  }

  terminate(): void {
    this.terminated = true;
  }

  respond(id: number): void {
    this.onmessage?.({
      data: { type: 'result', id, image: { data: new Uint8ClampedArray(4) } },
    });
  }
}

function video(time: number): HTMLVideoElement {
  return { currentTime: time, videoWidth: 1280, videoHeight: 720 } as HTMLVideoElement;
}

describe('CameraAnalysisClient', () => {
  beforeEach(() => {
    AnalysisWorkerStub.instances = [];
    vi.stubGlobal('Worker', AnalysisWorkerStub);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ close: vi.fn(), width: 1280, height: 720 }) as unknown as ImageBitmap));
    const context = {
      drawImage: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray(4) })),
    };
    vi.stubGlobal('document', {
      createElement: vi.fn(() => ({ width: 0, height: 0, getContext: vi.fn(() => context) })),
    });
    vi.mocked(drawCameraFrame).mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('keeps only the latest image while worker analysis is in flight', async () => {
    const onFrame = vi.fn();
    const client = new CameraAnalysisClient(vi.fn());
    const worker = AnalysisWorkerStub.instances[0];

    client.submit(video(1), 0, onFrame);
    await vi.waitFor(() => expect(worker.posted).toHaveLength(1));
    client.submit(video(2), 0, onFrame);
    client.submit(video(3), 90, onFrame);
    expect(worker.posted).toHaveLength(1);

    worker.respond(1);
    await vi.waitFor(() => expect(worker.posted).toHaveLength(2));
    expect(worker.posted[1]).toMatchObject({ message: { type: 'analyze', id: 2, sourceAngle: 90 } });
    expect(worker.posted[1].transfer).toHaveLength(1);
    worker.respond(2);

    expect(onFrame).toHaveBeenCalledTimes(2);
    expect(drawCameraFrame).not.toHaveBeenCalled();
    client.dispose();
    expect(worker.terminated).toBe(true);
  });

  it('closes a captured image when the request is cancelled before transfer', async () => {
    let resolveBitmap!: (bitmap: ImageBitmap) => void;
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn(() => new Promise<ImageBitmap>((resolve) => { resolveBitmap = resolve; })));
    const onFrame = vi.fn();
    const client = new CameraAnalysisClient(vi.fn());
    const worker = AnalysisWorkerStub.instances[0];

    client.submit(video(1), 0, onFrame);
    client.cancel();
    resolveBitmap({ close } as unknown as ImageBitmap);
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());

    expect(worker.posted).toHaveLength(0);
    expect(onFrame).not.toHaveBeenCalled();
    client.dispose();
  });

  it('uses local analysis when worker support or bitmap capture is unavailable', async () => {
    vi.stubGlobal('Worker', undefined);
    vi.stubGlobal('createImageBitmap', undefined);
    const onError = vi.fn();
    const onFrame = vi.fn();
    const client = new CameraAnalysisClient(onError);

    client.submit(video(1), 90, onFrame);

    expect(drawCameraFrame).toHaveBeenCalledOnce();
    expect(onFrame).toHaveBeenCalledWith(expect.objectContaining({ data: expect.any(Uint8ClampedArray) }), expect.any(Number));
    expect(onError).not.toHaveBeenCalled();
    client.dispose();
  });

  it('falls back locally and reports a bitmap capture failure', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('capture failed'); }));
    const onError = vi.fn();
    const onFrame = vi.fn();
    const client = new CameraAnalysisClient(onError);

    client.submit(video(1), 0, onFrame);
    await vi.waitFor(() => expect(onFrame).toHaveBeenCalledOnce());

    expect(onError).toHaveBeenCalledWith('capture failed Using local camera analysis.');
    expect(drawCameraFrame).toHaveBeenCalledOnce();
    client.dispose();
  });
});
