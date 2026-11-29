import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FrontCamera, RearCamera } from '../src/core/camera';
import { drawCameraFrame } from '../src/core/cameraFrame';

class VideoStub {
  playsInline = false;
  muted = false;
  autoplay = false;
  paused = false;
  readyState = 0;
  currentTime = 0;
  videoWidth = 1280;
  videoHeight = 720;
  private hasPlayed = false;
  srcObject: MediaStream | null = null;
  play = vi.fn(async () => {
    this.paused = false;
    this.readyState = 4;
    if (!this.hasPlayed) {
      this.hasPlayed = true;
      this.currentTime += 1 / 30;
    }
  });
  addEventListener = vi.fn();
  removeEventListener = vi.fn();
  setAttribute = vi.fn();
}

function createStream(facingMode: string | null = 'environment') {
  const track = {
    stop: vi.fn(),
    readyState: 'live',
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getSettings: vi.fn(() => ({ facingMode })),
  };
  const stream = {
    getTracks: vi.fn(() => [track]),
    getVideoTracks: vi.fn(() => [track]),
  } as unknown as MediaStream;
  return { stream, track };
}

describe('camera frame drawing', () => {
  it('fills a viewport with a centered cover crop without anisotropic stretching', () => {
    const context = {
      save: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      rotate: vi.fn(),
      drawImage: vi.fn(),
      restore: vi.fn(),
    };
    const source = {} as CanvasImageSource;
    drawCameraFrame(context as unknown as CanvasRenderingContext2D, source, 1280, 720, 0, 0, 844, 390);

    expect(context.translate).toHaveBeenCalledWith(422, 195);
    const [, x, y, width, height] = context.drawImage.mock.calls[0];
    expect(x).toBe(-422);
    expect(y).toBeCloseTo(-237.375);
    expect(width).toBe(844);
    expect(height).toBeCloseTo(474.75);
  });

  it('rotates and contains a landscape source without anisotropic stretching', () => {
    const context = {
      save: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      rotate: vi.fn(),
      drawImage: vi.fn(),
      restore: vi.fn(),
    };
    const source = {} as CanvasImageSource;
    drawCameraFrame(context as unknown as CanvasRenderingContext2D, source, 1280, 720, 0, 0, 844, 390, 'contain', 90);

    expect(context.rotate).toHaveBeenCalledWith(-Math.PI / 2);
    expect(context.scale).not.toHaveBeenCalled();
    expect(context.drawImage).toHaveBeenCalledWith(source, -195, -109.6875, 390, 219.375);
  });
});

describe('RearCamera leases', () => {
  let video: VideoStub;
  let getUserMedia: ReturnType<typeof vi.fn>;
  const cameras: RearCamera[] = [];
  const createRearCamera = (onStatus: (message: string, error?: boolean) => void = vi.fn(), options?: ConstructorParameters<typeof RearCamera>[1]) => {
    const camera = new RearCamera(onStatus, options);
    cameras.push(camera);
    return camera;
  };

  beforeEach(() => {
    video = new VideoStub();
    getUserMedia = vi.fn();
    vi.stubGlobal('document', { createElement: vi.fn(() => video), visibilityState: 'visible' });
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    vi.stubGlobal('addEventListener', vi.fn());
    vi.stubGlobal('removeEventListener', vi.fn());
    vi.stubGlobal('HTMLMediaElement', { HAVE_CURRENT_DATA: 2, HAVE_FUTURE_DATA: 3 });
  });

  afterEach(() => {
    cameras.splice(0).forEach((camera) => camera.dispose());
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('shares one stream until the final owner releases it', async () => {
    const { stream, track } = createStream();
    getUserMedia.mockResolvedValue(stream);
    const statuses: string[] = [];
    const camera = createRearCamera((message) => statuses.push(message));

    const hands = await camera.acquire('hands');
    const background = await camera.acquire('camera-background');

    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(hands.stream).toBe(stream);
    expect(background.stream).toBe(stream);
    camera.release('hands');
    hands.release();
    expect(track.stop).not.toHaveBeenCalled();
    expect(camera.active).toBe(true);
    expect(statuses).not.toContain('Camera off.');

    background.release();
    background.release();
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(camera.active).toBe(false);
    expect(video.srcObject).toBeNull();
    expect(statuses.at(-1)).toBe('Camera off.');
  });

  it('does not let an old lease release a newer acquisition with the same owner', async () => {
    const first = createStream();
    const second = createStream();
    getUserMedia.mockResolvedValueOnce(first.stream).mockResolvedValueOnce(second.stream);
    const camera = createRearCamera(vi.fn());

    const oldLease = await camera.acquire('hands');
    camera.release('hands');
    const currentLease = await camera.acquire('hands');
    oldLease.release();

    expect(first.track.stop).toHaveBeenCalledTimes(1);
    expect(second.track.stop).not.toHaveBeenCalled();
    expect(camera.active).toBe(true);
    expect(video.srcObject).toBe(second.stream);
    currentLease.release();
  });

  it('resumes a paused video without dropping the active stream', async () => {
    const { stream, track } = createStream();
    getUserMedia.mockResolvedValue(stream);
    const onStatus = vi.fn();
    const camera = createRearCamera(onStatus);
    const lease = await camera.acquire('environment');
    const pause = video.addEventListener.mock.calls.find(([event]) => event === 'pause')?.[1] as () => void;

    video.paused = true;
    pause();
    await Promise.resolve();

    expect(video.play).toHaveBeenCalledTimes(2);
    expect(track.stop).not.toHaveBeenCalled();
    expect(camera.active).toBe(true);
    expect(onStatus).not.toHaveBeenCalledWith(expect.stringContaining('playback is paused'), true);
    lease.release();
  });

  it('keeps start and stop compatible without taking another owner stream', async () => {
    const { stream, track } = createStream();
    getUserMedia.mockResolvedValue(stream);
    const camera = createRearCamera(vi.fn());
    const spatial = await camera.acquire('spatial-analysis');

    await Promise.all([camera.start(), camera.start()]);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    camera.stop();
    expect(track.stop).not.toHaveBeenCalled();
    expect(camera.active).toBe(true);

    spatial.release();
    expect(track.stop).toHaveBeenCalledTimes(1);
  });

  it('cancels stale requests without disturbing a newer generation', async () => {
    const pending: Array<(stream: MediaStream) => void> = [];
    getUserMedia.mockImplementation(() => new Promise<MediaStream>((resolve) => pending.push(resolve)));
    const statuses: string[] = [];
    const camera = createRearCamera((message) => statuses.push(message));
    const stale = camera.start();
    const staleResult = expect(stale).rejects.toThrow('Camera request cancelled.');

    camera.stop();
    const current = camera.start();
    const first = createStream();
    const second = createStream();
    pending[1](second.stream);
    await expect(current).resolves.toBe(true);
    pending[0](first.stream);
    await staleResult;

    expect(first.track.stop).toHaveBeenCalledTimes(1);
    expect(second.track.stop).not.toHaveBeenCalled();
    expect(camera.active).toBe(true);
    expect(video.srcObject).toBe(second.stream);
    expect(statuses).not.toContain('Camera request cancelled.');
    camera.stop();
  });

  it('reopens an unexpectedly ended stream while a lease is still active', async () => {
    const first = createStream();
    const second = createStream();
    first.track.readyState = 'ended';
    getUserMedia.mockResolvedValueOnce(first.stream).mockResolvedValueOnce(second.stream);
    const onStatus = vi.fn();
    const camera = createRearCamera(onStatus);
    const lease = await camera.acquire('hands');
    const ended = first.track.addEventListener.mock.calls.find(([event]) => event === 'ended')?.[1] as () => void;

    ended();
    await vi.waitFor(() => expect(camera.health).toBe('live'));

    expect(camera.active).toBe(true);
    expect(first.track.stop).toHaveBeenCalledTimes(1);
    expect(lease.stream).toBe(second.stream);
    expect(video.srcObject).toBe(second.stream);
    lease.release();
    expect(second.track.stop).toHaveBeenCalledTimes(1);
  });

  it('rejects a front-camera fallback without reporting it as active', async () => {
    const { stream, track } = createStream('user');
    getUserMedia.mockResolvedValue(stream);
    const onStatus = vi.fn();
    const camera = createRearCamera(onStatus);

    await expect(camera.acquire('hands')).rejects.toThrow('Only the front camera was returned');
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(camera.active).toBe(false);
    expect(onStatus).toHaveBeenLastCalledWith(
      'Only the front camera was returned. VISI0N OS did not switch silently.',
      true,
    );
  });

  it('keeps an unknown-facing stream with an honest status instead of claiming a verified rear camera', async () => {
    const { stream, track } = createStream(null);
    getUserMedia.mockResolvedValue(stream);
    const onStatus = vi.fn();
    const camera = createRearCamera(onStatus);

    const lease = await camera.acquire('environment');

    expect(camera.active).toBe(true);
    expect(camera.facingMode).toBe('unknown');
    expect(onStatus).toHaveBeenCalledWith(expect.stringContaining('did not report the selected camera'));
    lease.release();
    expect(track.stop).toHaveBeenCalledTimes(1);
  });

  it('marks a non-paused frozen stream unready and reopens it after playback recovery fails', async () => {
    vi.useFakeTimers();
    const first = createStream();
    const second = createStream();
    getUserMedia.mockResolvedValueOnce(first.stream).mockResolvedValueOnce(second.stream);
    const camera = createRearCamera(vi.fn(), { stallTimeoutMs: 500, watchdogIntervalMs: 60_000 });
    const lease = await camera.acquire('environment');

    vi.advanceTimersByTime(600);
    expect(camera.ready).toBe(false);
    const playbackRecovery = camera.recover();
    await vi.advanceTimersByTimeAsync(1200);
    await playbackRecovery;
    expect(video.play).toHaveBeenCalledTimes(2);
    expect(camera.active).toBe(true);
    expect(camera.ready).toBe(false);

    vi.advanceTimersByTime(1300);
    await expect(camera.recover()).resolves.toBe(true);
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(first.track.stop).toHaveBeenCalledTimes(1);
    expect(lease.stream).toBe(second.stream);
    expect(camera.ready).toBe(true);
    lease.release();
  });

  it('reports a muted track as degraded before the watchdog attempts recovery', async () => {
    const { stream, track } = createStream();
    getUserMedia.mockResolvedValue(stream);
    const onStatus = vi.fn();
    const camera = createRearCamera(onStatus);
    await camera.acquire('hands');
    const muted = track.addEventListener.mock.calls.find(([event]) => event === 'mute')?.[1] as () => void;

    muted();

    expect(camera.health).toBe('degraded');
    expect(onStatus).toHaveBeenCalledWith(expect.stringContaining('stopped sending images'), true);
  });

  it('times out a hanging permission request and stops a late camera result', async () => {
    vi.useFakeTimers();
    let resolveRequest: ((stream: MediaStream) => void) | undefined;
    getUserMedia.mockImplementation(() => new Promise<MediaStream>((resolve) => { resolveRequest = resolve; }));
    const camera = createRearCamera(vi.fn(), { startupTimeoutMs: 50 });
    const result = expect(camera.start()).rejects.toThrow('request timed out');

    await vi.advanceTimersByTimeAsync(60);
    await result;
    const late = createStream();
    resolveRequest?.(late.stream);
    await Promise.resolve();

    expect(late.track.stop).toHaveBeenCalledTimes(1);
    expect(camera.active).toBe(false);
    expect(camera.health).toBe('failed');
  });

  it('recovers a stale stream when the page becomes visible again', async () => {
    vi.useFakeTimers();
    const { stream } = createStream();
    getUserMedia.mockResolvedValue(stream);
    const camera = createRearCamera(vi.fn(), { stallTimeoutMs: 500, watchdogIntervalMs: 60_000 });
    const lease = await camera.acquire('environment');
    const visibilityChange = vi.mocked(globalThis.addEventListener).mock.calls.find(([event]) => event === 'visibilitychange')?.[1] as () => void;

    vi.advanceTimersByTime(600);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    visibilityChange();
    await vi.advanceTimersByTimeAsync(1_200);

    expect(video.play).toHaveBeenCalledTimes(2);
    expect(camera.ready).toBe(false);
    lease.release();
  });

  it('requests the front camera explicitly outside VR', async () => {
    const { stream, track } = createStream('user');
    getUserMedia.mockResolvedValue(stream);
    const camera = new FrontCamera(vi.fn());

    const lease = await camera.acquire('hands');
    expect(lease.stream).toBe(stream);
    expect(getUserMedia).toHaveBeenCalledWith(expect.objectContaining({
      video: expect.objectContaining({ facingMode: { ideal: 'user' } }),
    }));
    lease.release();
    expect(track.stop).toHaveBeenCalledTimes(1);
  });

  it('rejects a rear-camera result when the front hand camera was requested', async () => {
    const { stream, track } = createStream('environment');
    getUserMedia.mockResolvedValue(stream);
    const camera = new FrontCamera(vi.fn());

    await expect(camera.acquire('hands')).rejects.toThrow('Only the rear camera was returned');
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(camera.active).toBe(false);
  });

  it('stops every lease when a single-camera device must switch sources', async () => {
    const { stream, track } = createStream();
    getUserMedia.mockResolvedValue(stream);
    const camera = createRearCamera(vi.fn());
    await camera.acquire('environment');
    await camera.acquire('spatial');

    camera.stopAll();
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(camera.active).toBe(false);
    expect(video.srcObject).toBeNull();
  });
});
