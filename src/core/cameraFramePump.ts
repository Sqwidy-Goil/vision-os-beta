export interface CameraFrameSample {
  mediaTime: number;
  capturedAt: number;
}

type VideoFrameCallback = (now: number, metadata: { mediaTime: number }) => void;
type VideoWithFrames = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: VideoFrameCallback) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

export class CameraFramePump {
  private video: VideoWithFrames | null = null;
  private listener: ((sample: CameraFrameSample) => void) | null = null;
  private callbackHandle: number | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private generation = 0;
  private lastCallbackAt = 0;
  private lastMediaTime = -1;

  start(video: HTMLVideoElement, listener: (sample: CameraFrameSample) => void): void {
    this.stop();
    this.generation += 1;
    const generation = this.generation;
    this.video = video as VideoWithFrames;
    this.listener = listener;
    this.lastCallbackAt = 0;
    this.lastMediaTime = video.currentTime;
    this.heartbeat = setInterval(() => this.heartbeatFrame(generation), 500);
    this.requestFrame(generation);
  }

  stop(): void {
    this.generation += 1;
    if (this.video && this.callbackHandle !== null) {
      this.video.cancelVideoFrameCallback?.(this.callbackHandle);
    }
    if (this.heartbeat !== null) clearInterval(this.heartbeat);
    this.video = null;
    this.listener = null;
    this.callbackHandle = null;
    this.heartbeat = null;
  }

  private requestFrame(generation: number): void {
    const video = this.video;
    if (!video || generation !== this.generation) return;
    if (typeof video.requestVideoFrameCallback !== 'function') return;
    try {
      this.callbackHandle = video.requestVideoFrameCallback((now, metadata) => {
        if (generation !== this.generation || this.video !== video) return;
        this.callbackHandle = null;
        this.lastCallbackAt = now;
        this.emit(metadata.mediaTime, now);
        this.requestFrame(generation);
      });
    } catch {
      this.heartbeatFrame(generation);
    }
  }

  private heartbeatFrame(generation: number): void {
    const video = this.video;
    if (!video || generation !== this.generation) return;
    const now = performance.now();
    if (video.currentTime === this.lastMediaTime) return;
    if (this.lastCallbackAt && now - this.lastCallbackAt < 1200) return;
    this.lastCallbackAt = now;
    this.emit(video.currentTime, now);
  }

  private emit(mediaTime: number, capturedAt: number): void {
    if (!this.listener || !Number.isFinite(mediaTime)) return;
    this.lastMediaTime = mediaTime;
    this.listener({ mediaTime, capturedAt });
  }
}
