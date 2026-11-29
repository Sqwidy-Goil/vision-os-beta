import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HandClient } from '../src/tracking/handClient';

class WorkerStub {
  static instances: WorkerStub[] = [];
  static autoReady = true;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  posted: Array<{ message: Record<string, unknown>; transfer: Transferable[] }> = [];
  terminated = false;

  constructor() {
    WorkerStub.instances.push(this);
  }

  postMessage(message: Record<string, unknown>, transfer: Transferable[] = []): void {
    this.posted.push({ message, transfer });
    if (message.type === 'init' && WorkerStub.autoReady) queueMicrotask(() => this.onmessage?.({ data: { type: 'ready' } }));
  }

  terminate(): void {
    this.terminated = true;
  }

  respond(id: number): void {
    this.onmessage?.({
      data: {
        type: 'result',
        id,
        landmarks: [],
        handednesses: [],
        width: 640,
        height: 360,
        inferenceMs: 42,
      },
    });
  }
}

function video(time: number): HTMLVideoElement {
  return { currentTime: time, videoWidth: 1280, videoHeight: 720 } as HTMLVideoElement;
}

describe('HandClient', () => {
  beforeEach(() => {
    WorkerStub.instances = [];
    WorkerStub.autoReady = true;
    vi.stubGlobal('Worker', WorkerStub);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ close: vi.fn() }) as unknown as ImageBitmap));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('keeps only the latest frame while one inference is in flight', async () => {
    const onResult = vi.fn();
    const client = new HandClient('/model', '/wasm', onResult, vi.fn());
    await client.initialize();
    const worker = WorkerStub.instances[0];

    client.submit(video(1), 0, 100);
    await vi.waitFor(() => expect(worker.posted.filter((entry) => entry.message.type === 'detect')).toHaveLength(1));
    client.submit(video(2), 0, 200);
    client.submit(video(3), 90, 300);
    expect(worker.posted.filter((entry) => entry.message.type === 'detect')).toHaveLength(1);

    worker.respond(1);
    await vi.waitFor(() => expect(worker.posted.filter((entry) => entry.message.type === 'detect')).toHaveLength(2));
    const latest = worker.posted.filter((entry) => entry.message.type === 'detect')[1];
    expect(latest.message).toMatchObject({ id: 2, timestamp: 300, sourceAngle: 90 });
    expect(latest.transfer).toHaveLength(1);
    worker.respond(2);
    expect(onResult).toHaveBeenCalledTimes(2);
    client.dispose();
  });

  it('settles initialization and terminates promptly when disposed before ready', async () => {
    WorkerStub.autoReady = false;
    const onResult = vi.fn();
    const onError = vi.fn();
    const client = new HandClient('/model', '/wasm', onResult, onError);
    const initialization = client.initialize();

    client.dispose();
    client.dispose();

    await expect(initialization).rejects.toThrow('disposed before initialization');
    expect(WorkerStub.instances[0].terminated).toBe(true);
    WorkerStub.instances[0].onmessage?.({ data: { type: 'ready' } });
    expect(onResult).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('ignores results that arrive after cancellation', async () => {
    const onResult = vi.fn();
    const client = new HandClient('/model', '/wasm', onResult, vi.fn());
    await client.initialize();
    const worker = WorkerStub.instances[0];
    client.submit(video(1), 0, 100);
    await vi.waitFor(() => expect(worker.posted.some((entry) => entry.message.type === 'detect')).toBe(true));

    client.cancel();
    worker.respond(1);

    expect(onResult).not.toHaveBeenCalled();
    client.dispose();
    expect(worker.terminated).toBe(true);
  });
});
