import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FrontCamera, RearCamera } from '../src/core/camera';
import { drawCameraFrame } from '../src/core/cameraFrame';

class VideoStub {
  playsInline = false;
  muted = false;
  autoplay = false;
  paused = false;
  readyState = 0;
  srcObject: MediaStream | null = null;
  play = vi.fn(async () => { this.paused = false; this.readyState = 4; });
  addEventListener = vi.fn();
  setAttribute = vi.fn();
}

function createStream(facingMode: string | null = 'environment') {
  const track = {
    stop: vi.fn(),
    addEventListener: vi.fn(),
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

  beforeEach(() => {
    video = new VideoStub();
    getUserMedia = vi.fn();
    vi.stubGlobal('document', { createElement: vi.fn(() => video) });
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    vi.stubGlobal('HTMLMediaElement', { HAVE_CURRENT_DATA: 4 });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('shares one stream until the final owner releases it', async () => {
    const { stream, track } = createStream();
    getUserMedia.mockResolvedValue(stream);
    const statuses: string[] = [];
    const camera = new RearCamera((message) => statuses.push(message));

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
    const camera = new RearCamera(vi.fn());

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
    const camera = new RearCamera(onStatus);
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
    const camera = new RearCamera(vi.fn());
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
    const camera = new RearCamera((message) => statuses.push(message));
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

  it('reports an unexpected stream ending and invalidates its leases', async () => {
    const { stream, track } = createStream();
    getUserMedia.mockResolvedValue(stream);
    const onStatus = vi.fn();
    const camera = new RearCamera(onStatus);
    const lease = await camera.acquire('hands');
    const ended = track.addEventListener.mock.calls[0][1] as () => void;

    ended();
    expect(camera.active).toBe(false);
    expect(video.srcObject).toBeNull();
    expect(onStatus).toHaveBeenLastCalledWith('Camera stream ended.', true);
    lease.release();
    expect(track.stop).toHaveBeenCalledTimes(1);
  });

  it('rejects a front-camera fallback without reporting it as active', async () => {
    const { stream, track } = createStream('user');
    getUserMedia.mockResolvedValue(stream);
    const onStatus = vi.fn();
    const camera = new RearCamera(onStatus);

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
    const camera = new RearCamera(onStatus);

    const lease = await camera.acquire('environment');

    expect(camera.active).toBe(true);
    expect(camera.facingMode).toBe('unknown');
    expect(onStatus).toHaveBeenCalledWith(expect.stringContaining('did not report the selected camera'));
    lease.release();
    expect(track.stop).toHaveBeenCalledTimes(1);
  });

  it('requests the front camera explicitly for in-headset hand tracking', async () => {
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
    const camera = new RearCamera(vi.fn());
    await camera.acquire('environment');
    await camera.acquire('spatial');

    camera.stopAll();
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(camera.active).toBe(false);
    expect(video.srcObject).toBeNull();
  });
});
