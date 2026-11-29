import { drawCameraFrame } from '../core/cameraFrame';
import { normalizeSourceAngle } from '../core/cameraPresentation';

interface AnalysisResult {
  type: 'result';
  id: number;
  image: ImageData;
}

interface AnalysisError {
  type: 'error';
  id: number;
  message: string;
}

type AnalysisResponse = AnalysisResult | AnalysisError;
type FrameRequest = {
  video: HTMLVideoElement;
  sourceAngle: number;
  onFrame: (image: ImageData, timestamp: number) => void;
};

export class CameraAnalysisClient {
  private worker: Worker | null = null;
  private readonly canvas = document.createElement('canvas');
  private readonly context: CanvasRenderingContext2D | null;
  private busy = false;
  private pending: FrameRequest | null = null;
  private nextId = 0;
  private generation = 0;
  private disposed = false;

  constructor(
    private readonly onError: (message: string) => void,
    width = 320,
    height = 180,
  ) {
    this.canvas.width = width;
    this.canvas.height = height;
    this.context = this.canvas.getContext('2d', { willReadFrequently: true });
    if (typeof Worker !== 'undefined') {
      try {
        this.worker = new Worker(new URL('./cameraAnalysis.worker.ts', import.meta.url), { type: 'module' });
        this.worker.onmessage = (event: MessageEvent<AnalysisResponse>) => {
          const message = event.data;
          if (message.id !== this.nextId) return;
          if (message.type === 'error') {
            this.worker?.terminate();
            this.worker = null;
            this.onError(message.message);
          } else if (message.id === this.nextId) {
            this.currentCallback?.(message.image, this.currentTimestamp);
          }
          this.finish();
        };
        this.worker.onerror = (event) => {
          this.worker?.terminate();
          this.worker = null;
          this.onError(event.message || 'Camera analysis worker failed.');
          this.finish();
        };
      } catch {
        this.worker = null;
      }
    }
  }

  private currentCallback: FrameRequest['onFrame'] | null = null;
  private currentTimestamp = 0;

  submit(video: HTMLVideoElement, sourceAngle: number, onFrame: FrameRequest['onFrame']): void {
    if (this.disposed) return;
    const request = { video, sourceAngle: normalizeSourceAngle(sourceAngle), onFrame };
    if (this.busy) {
      this.pending = request;
      return;
    }
    void this.capture(request);
  }

  cancel(): void {
    this.generation += 1;
    this.pending = null;
  }

  dispose(): void {
    this.disposed = true;
    this.cancel();
    this.worker?.terminate();
    this.worker = null;
  }

  private async capture(request: FrameRequest): Promise<void> {
    if (this.busy || this.disposed) return;
    this.busy = true;
    const generation = this.generation;
    const id = ++this.nextId;
    this.currentCallback = request.onFrame;
    this.currentTimestamp = performance.now();
    try {
      if (!this.worker || typeof createImageBitmap === 'undefined') {
        this.deliverFallback(request, generation);
        return;
      }
      const resize = request.video.videoWidth >= request.video.videoHeight
        ? { resizeWidth: this.canvas.width, resizeQuality: 'medium' as const }
        : { resizeHeight: this.canvas.width, resizeQuality: 'medium' as const };
      const bitmap = await createImageBitmap(request.video, resize);
      if (generation !== this.generation || this.disposed) {
        bitmap.close();
        this.finish();
        return;
      }
      this.worker.postMessage({
        type: 'analyze',
        id,
        bitmap,
        sourceAngle: request.sourceAngle,
        width: this.canvas.width,
        height: this.canvas.height,
      }, [bitmap]);
    } catch (error) {
      this.deliverFallback(request, generation, error instanceof Error ? error.message : undefined);
    }
  }

  private deliverFallback(request: FrameRequest, generation: number, message?: string): void {
    if (generation !== this.generation || this.disposed) {
      this.finish();
      return;
    }
    if (message) this.onError(`${message} Using local camera analysis.`);
    if (this.context) {
      drawCameraFrame(
        this.context,
        request.video,
        request.video.videoWidth || 1,
        request.video.videoHeight || 1,
        0,
        0,
        this.canvas.width,
        this.canvas.height,
        'contain',
        request.sourceAngle,
      );
      const image = this.context.getImageData(0, 0, this.canvas.width, this.canvas.height);
      request.onFrame(image, this.currentTimestamp);
    }
    this.finish();
  }

  private finish(): void {
    this.busy = false;
    this.currentCallback = null;
    const pending = this.pending;
    this.pending = null;
    if (pending && !this.disposed) void this.capture(pending);
  }
}
