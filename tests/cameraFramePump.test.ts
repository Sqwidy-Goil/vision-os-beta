import { afterEach, describe, expect, it, vi } from 'vitest';
import { CameraFramePump } from '../src/core/cameraFramePump';

describe('CameraFramePump', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('uses media-time heartbeats when video frame callbacks are unavailable', () => {
    vi.useFakeTimers();
    const video = { currentTime: 0 } as HTMLVideoElement;
    const listener = vi.fn();
    const pump = new CameraFramePump();

    pump.start(video, listener);
    vi.advanceTimersByTime(500);
    expect(listener).not.toHaveBeenCalled();

    video.currentTime = 0.033;
    vi.advanceTimersByTime(500);
    expect(listener).toHaveBeenCalledWith({ mediaTime: 0.033, capturedAt: 1000 });

    vi.advanceTimersByTime(1000);
    expect(listener).toHaveBeenCalledTimes(1);
    pump.stop();
  });

  it('stops scheduling callbacks after the video source is released', () => {
    let callback: ((now: number, metadata: { mediaTime: number }) => void) | undefined;
    const cancel = vi.fn();
    const video = {
      currentTime: 0,
      requestVideoFrameCallback: vi.fn((next: typeof callback) => { callback = next; return 7; }),
      cancelVideoFrameCallback: cancel,
    } as unknown as HTMLVideoElement;
    const listener = vi.fn();
    const pump = new CameraFramePump();

    pump.start(video, listener);
    callback?.(100, { mediaTime: 0.033 });
    expect(listener).toHaveBeenCalledTimes(1);
    pump.stop();
    callback?.(200, { mediaTime: 0.066 });

    expect(cancel).toHaveBeenCalledWith(7);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
