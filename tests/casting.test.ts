import { describe, expect, it } from 'vitest';
import { castAllowed, castDue, CastScheduler, castSize, DEFAULT_CAST } from '../src/spatial/casting';

describe('screen casting', () => {
  it('scales a frame down to the poster limit without upscaling', () => {
    expect(castSize(1920, 1080, 960)).toEqual({ width: 960, height: 540 });
    expect(castSize(400, 300, 960)).toEqual({ width: 400, height: 300 });
    expect(castSize(0, Number.NaN)).toEqual({ width: 1, height: 1 });
  });

  it('only casts on the interval and never over passthrough', () => {
    expect(castDue(0, 100)).toBe(true);
    expect(castDue(1000, 1200, 500)).toBe(false);
    expect(castDue(1000, 1600, 500)).toBe(true);
    expect(castDue(Number.NaN, 100)).toBe(true);
    expect(castAllowed(false, true)).toBe(true);
    expect(castAllowed(true, true)).toBe(false);
    expect(castAllowed(false, false)).toBe(false);
  });

  it('throttles frames through the scheduler', () => {
    const scheduler = new CastScheduler({ intervalMs: 400, quality: 5 });
    expect(scheduler.tick(1000)).toBe(true);
    expect(scheduler.tick(1200)).toBe(false);
    expect(scheduler.tick(1500)).toBe(true);
    expect(scheduler.lastCaptureAt).toBe(1500);
    expect(scheduler.quality).toBe(1);
    expect(scheduler.intervalMs).toBe(400);
    expect(DEFAULT_CAST.maxEdge).toBe(960);
    scheduler.reset();
    expect(scheduler.tick(600)).toBe(true);
  });
});
