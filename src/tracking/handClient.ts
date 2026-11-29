import { normalizeSourceAngle } from '../core/cameraPresentation';

export interface WorkerHandResult {
  landmarks: Array<Array<{ x: number; y: number; z?: number; visibility?: number }>>;
  handednesses: Array<Array<{ categoryName?: string }>>;
  width: number;
  height: number;
  inferenceMs: number;
}

interface ReadyMessage { type: 'ready' }
interface ResultMessage extends WorkerHandResult { type: 'result'; id: number }
interface ErrorMessage { type: 'error'; id?: number; message: string }
type WorkerResponse = ReadyMessage | ResultMessage | ErrorMessage;

export class HandClient {
  private worker: Worker | null = null;
  private ready: Promise<void> | null = null;
  private inFlight = false;
  private pending: { video: HTMLVideoElement; sourceAngle: number; timestamp: number } | null = null;
  private nextId = 0;
  private cancelledThrough = 0;
  private generation = 0;
  private disposed = false;
  private resolveReady: (() => void) | null = null;
  private rejectReady: ((error: Error) => void) | null = null;
  private initTimeout: ReturnType<typeof setTimeout> | null = null;
  private initializationSettled = false;

  constructor(
    modelUrl: string,
    wasmPath: string,
    private readonly onResult: (id: number, result: WorkerHandResult) => void,
    private readonly onError: (message: string) => void,
  ) {
    if (typeof Worker === 'undefined' || typeof createImageBitmap === 'undefined') {
      this.ready = Promise.reject(new Error('Worker hand inference is unavailable.'));
      return;
    }
    try {
      this.worker = new Worker(new URL('./hand.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        if (this.disposed) return;
        const message = event.data;
        if (message.type === 'ready') {
          this.settleInitialization();
          return;
        }
        if (message.type === 'error') {
          if (message.id === undefined) {
            const error = new Error(message.message);
            this.settleInitialization(error);
            this.onError(message.message);
          } else {
            this.finish(message.id);
            this.onError(message.message);
          }
          return;
        }
        this.finish(message.id);
        if (message.id > this.cancelledThrough) this.onResult(message.id, message);
      };
      this.worker.onerror = (event) => {
        if (this.disposed) return;
        const error = new Error(event.message || 'Hand inference worker failed.');
        this.settleInitialization(error);
        this.onError(error.message);
      };
      this.ready = new Promise<void>((resolve, reject) => {
        this.resolveReady = resolve;
        this.rejectReady = reject;
        this.initTimeout = setTimeout(() => {
          this.settleInitialization(new Error('Hand model initialization timed out.'));
        }, 20_000);
        this.worker!.postMessage({ type: 'init', modelUrl, wasmPath });
      });
    } catch (error) {
      this.ready = Promise.reject(error instanceof Error ? error : new Error('Hand worker could not start.'));
    }
  }

  initialize(): Promise<void> {
    return this.ready ?? Promise.reject(new Error('Hand worker is unavailable.'));
  }

  submit(video: HTMLVideoElement, sourceAngle: number, timestamp: number): void {
    if (this.disposed || !this.worker) return;
    const request = { video, sourceAngle: normalizeSourceAngle(sourceAngle), timestamp };
    if (this.inFlight) {
      this.pending = request;
      return;
    }
    void this.capture(request);
  }

  cancel(): void {
    this.generation += 1;
    this.cancelledThrough = this.nextId;
    this.inFlight = false;
    this.pending = null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancel();
    this.settleInitialization(new Error('Hand worker was disposed before initialization completed.'));
    this.worker?.terminate();
    this.worker = null;
  }

  private settleInitialization(error?: Error): void {
    if (this.initializationSettled) return;
    this.initializationSettled = true;
    if (this.initTimeout) clearTimeout(this.initTimeout);
    this.initTimeout = null;
    const resolve = this.resolveReady;
    const reject = this.rejectReady;
    this.resolveReady = null;
    this.rejectReady = null;
    if (error) reject?.(error);
    else resolve?.();
  }

  private async capture(request: { video: HTMLVideoElement; sourceAngle: number; timestamp: number }): Promise<void> {
    if (this.inFlight || !this.worker || this.disposed) return;
    this.inFlight = true;
    const generation = this.generation;
    const id = ++this.nextId;
    try {
      const video = request.video;
      if (!video.videoWidth || !video.videoHeight) throw new Error('Tracking camera has no frame.');
      const resize = video.videoWidth >= video.videoHeight
        ? { resizeWidth: 640, resizeQuality: 'medium' as const }
        : { resizeHeight: 640, resizeQuality: 'medium' as const };
      const bitmap = await createImageBitmap(video, resize);
      if (generation !== this.generation || this.disposed) {
        bitmap.close();
        this.finish(id);
        return;
      }
      this.worker.postMessage({ type: 'detect', id, timestamp: request.timestamp, bitmap, sourceAngle: request.sourceAngle }, [bitmap]);
    } catch (error) {
      this.finish(id);
      if (!this.disposed) this.onError(error instanceof Error ? error.message : 'Could not capture a hand frame.');
    }
  }

  private finish(id: number): void {
    if (id !== this.nextId) return;
    this.inFlight = false;
    const pending = this.pending;
    this.pending = null;
    if (pending && !this.disposed) void this.capture(pending);
  }
}
