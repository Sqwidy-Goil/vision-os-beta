import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import { HandObservationTracker, HandTracker, measurePinchDistance } from '../src/tracking/handTracking';

class InitializingWorker {
  static instances: InitializingWorker[] = [];
  terminated = false;

  constructor() {
    InitializingWorker.instances.push(this);
  }

  postMessage(): void {}

  terminate(): void {
    this.terminated = true;
  }
}

function hand(wristX: number, pinchDistance: number): NormalizedLandmark[] {  const points: NormalizedLandmark[] = Array.from({ length: 21 }, (_, index) => ({
    x: wristX + index * 0.001,
    y: 0.5 - index * 0.005,
    z: -index * 0.002,
    visibility: 1,
  }));
  points[4] = { ...points[4], x: wristX + 0.08, y: 0.5 };
  points[8] = { ...points[8], x: wristX + 0.08 + pinchDistance, y: 0.5 };
  return points;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('production hand observations', () => {
  it('ships the hand model and both WASM variants locally', () => {
    const model = readFileSync(new URL('../public/models/hand_landmarker.task', import.meta.url));
    expect(model.byteLength).toBeGreaterThan(1_000_000);
    for (const file of ['vision_wasm_internal', 'vision_wasm_module_internal', 'vision_wasm_nosimd_internal']) {
      expect(readFileSync(new URL(`../public/mediapipe/wasm/${file}.wasm`, import.meta.url)).byteLength).toBeGreaterThan(1_000_000);
      expect(readFileSync(new URL(`../public/mediapipe/wasm/${file}.js`, import.meta.url)).byteLength).toBeGreaterThan(100_000);
    }
  });

  it('holds a pinch through hysteresis and releases only past the upper threshold', () => {
    const tracker = new HandObservationTracker();
    const states = [0.1, 0.04, 0.07, 0.1].map((distance) => tracker.update(
      [hand(0.3, distance)],
      [[{ categoryName: 'Right' }]],
      1000,
      1000,
    )[0].pinching);
    expect(states).toEqual([false, true, true, false]);
  });

  it('keeps stable identities when MediaPipe reverses the hand order', () => {
    const tracker = new HandObservationTracker();
    const first = tracker.update(
      [hand(0.2, 0.1), hand(0.7, 0.1)],
      [[{ categoryName: 'Left' }], [{ categoryName: 'Right' }]],
      1000,
      1000,
    );
    const second = tracker.update(
      [hand(0.7, 0.1), hand(0.2, 0.1)],
      [[{ categoryName: 'Right' }], [{ categoryName: 'Left' }]],
      1000,
      1000,
    );
    expect(second[0].id).toBe(first[1].id);
    expect(second[1].id).toBe(first[0].id);
  });

  it('tracks independent pinch state for each hand', () => {
    const tracker = new HandObservationTracker();
    const first = tracker.update(
      [hand(0.2, 0.04), hand(0.7, 0.1)],
      [[{ categoryName: 'Left' }], [{ categoryName: 'Right' }]],
      1000,
      1000,
    );
    expect(first.map((observation) => observation.pinching)).toEqual([true, false]);
    const second = tracker.update(
      [hand(0.2, 0.07), hand(0.7, 0.04)],
      [[{ categoryName: 'Left' }], [{ categoryName: 'Right' }]],
      1000,
      1000,
    );
    expect(second.map((observation) => observation.pinching)).toEqual([true, true]);
  });

  it('clears tracking state when hands disappear', () => {
    const tracker = new HandObservationTracker();
    const first = tracker.update([hand(0.3, 0.1)], [[{ categoryName: 'Right' }]], 1000, 1000);
    expect(tracker.update([], [], 1000, 1000)).toEqual([]);
    const second = tracker.update([hand(0.3, 0.1)], [[{ categoryName: 'Right' }]], 1000, 1000);
    expect(second[0].id).not.toBe(first[0].id);
  });

  it('marks only new inference frames so cached detections can expire', () => {
    vi.stubGlobal('HTMLMediaElement', { HAVE_CURRENT_DATA: 4 });
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const detectForVideo = vi.fn(() => ({
      landmarks: [hand(0.3, 0.1)],
      handednesses: [[{ categoryName: 'Right' }]],
    }));
    const tracker = new HandTracker(vi.fn());
    tracker.active = true;
    (tracker as unknown as { landmarker: unknown }).landmarker = { detectForVideo };
    const video = { readyState: 4, currentTime: 1, videoWidth: 1000, videoHeight: 1000 } as HTMLVideoElement;

    const first = tracker.detect(video);
    const cached = tracker.detect(video);
    expect(first.sequence).toBe(1);
    expect(cached.sequence).toBe(first.sequence);
    expect(detectForVideo).toHaveBeenCalledTimes(1);

    now.mockReturnValue(1100);
    video.currentTime = 2;
    const next = tracker.detect(video);
    expect(next.sequence).toBe(2);
    expect(next.updatedAt).toBe(1100);
    expect(detectForVideo).toHaveBeenCalledTimes(2);
  });

  it('keeps inference timestamps monotonic when tracking is disabled and re-enabled', async () => {
    vi.stubGlobal('HTMLMediaElement', { HAVE_CURRENT_DATA: 4 });
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const detectForVideo = vi.fn<(input: HTMLVideoElement, timestamp: number) => unknown>(() => ({
      landmarks: [hand(0.3, 0.1)],
      handednesses: [[{ categoryName: 'Right' }]],
    }));
    const tracker = new HandTracker(vi.fn());
    tracker.active = true;
    (tracker as unknown as { landmarker: unknown }).landmarker = { detectForVideo };
    const video = { readyState: 4, currentTime: 1, videoWidth: 1000, videoHeight: 1000 } as HTMLVideoElement;

    tracker.detect(video);
    tracker.disable();
    now.mockReturnValue(1050);
    video.currentTime = 2;
    await tracker.enable();
    tracker.detect(video);

    expect(detectForVideo.mock.calls.map((call) => call[1])).toEqual([1000, 1100]);
  });

  it.each(['disable', 'dispose'] as const)('terminates hand-worker initialization when %s is called', async (action) => {
    InitializingWorker.instances = [];
    vi.stubGlobal('WebAssembly', {});
    vi.stubGlobal('Worker', InitializingWorker);
    vi.stubGlobal('createImageBitmap', vi.fn());
    const tracker = new HandTracker(vi.fn());

    const enabling = tracker.enable();
    expect(InitializingWorker.instances).toHaveLength(1);
    tracker[action]();

    await expect(enabling).resolves.toBe(false);
    expect(InitializingWorker.instances[0].terminated).toBe(true);
    expect(tracker.active).toBe(false);
  });

  it('rejects invalid pinch measurements', () => {
    expect(measurePinchDistance(hand(0.3, 0.04), 0, 1000)).toBeNull();
    expect(measurePinchDistance(hand(0.3, 0.04), 1000, 1000)).toBeCloseTo(0.04);
  });
});
