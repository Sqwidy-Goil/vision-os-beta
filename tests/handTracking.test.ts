import { describe, expect, it } from 'vitest';
import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import { HandObservationTracker, measurePinchDistance } from '../src/tracking/handTracking';

function hand(wristX: number, pinchDistance: number): NormalizedLandmark[] {
  const points: NormalizedLandmark[] = Array.from({ length: 21 }, (_, index) => ({
    x: wristX + index * 0.001,
    y: 0.5 - index * 0.005,
    z: -index * 0.002,
    visibility: 1,
  }));
  points[4] = { ...points[4], x: wristX + 0.08, y: 0.5 };
  points[8] = { ...points[8], x: wristX + 0.08 + pinchDistance, y: 0.5 };
  return points;
}

describe('production hand observations', () => {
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

  it('rejects invalid pinch measurements', () => {
    expect(measurePinchDistance(hand(0.3, 0.04), 0, 1000)).toBeNull();
    expect(measurePinchDistance(hand(0.3, 0.04), 1000, 1000)).toBeCloseTo(0.04);
  });
});
