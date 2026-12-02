import { describe, expect, it } from 'vitest';
import { DEFAULT_LISTENER, distanceGain, panForSource, SpatialAudio } from '../src/spatial/spatialAudio';

describe('spatial audio math', () => {
  it('pans a source by its offset along the head right vector', () => {
    expect(panForSource(DEFAULT_LISTENER, { x: 1, y: 0, z: 0 })).toBeCloseTo(1, 6);
    expect(panForSource(DEFAULT_LISTENER, { x: 1, y: 0, z: -6 })).toBeCloseTo(0.1644, 3);
    expect(panForSource(DEFAULT_LISTENER, { x: -1, y: 0, z: -6 })).toBeCloseTo(-0.1644, 3);
    expect(panForSource(DEFAULT_LISTENER, { x: -2, y: 0, z: 0 })).toBeCloseTo(-1, 6);
    expect(panForSource(DEFAULT_LISTENER, { x: 0, y: 0, z: -6 })).toBe(0);
    expect(panForSource(DEFAULT_LISTENER, { x: 0, y: 0, z: 0 })).toBe(0);
    expect(panForSource(DEFAULT_LISTENER, { x: 1, y: 0, z: 0 })).toBeCloseTo(1, 6);
    expect(panForSource(DEFAULT_LISTENER, { x: 0, y: 1, z: 0 })).toBe(0);
  });

  it('attenuates with distance and keeps a floor', () => {
    expect(distanceGain(1)).toBe(1);
    expect(distanceGain(6)).toBeCloseTo(1 / 4, 6);
    expect(distanceGain(1000)).toBe(0.05);
    expect(distanceGain(Number.NaN)).toBe(1);
  });

  it('degrades gracefully without WebAudio', () => {
    const audio = new SpatialAudio({ volume: 0.4 });
    expect(audio.available).toBe(false);
    audio.unlock();
    audio.setVolume(0.8);
    audio.setMuted(true);
    expect(audio.isMuted).toBe(true);
    audio.setListener(DEFAULT_LISTENER);
    expect(audio.currentListener).toEqual(DEFAULT_LISTENER);
    const dispose = audio.attachElement({} as HTMLMediaElement, { x: 0, y: 0, z: -1 });
    expect(() => dispose()).not.toThrow();
    expect(() => audio.ping({ x: 0, y: 0, z: -1 })).not.toThrow();
    audio.dispose();
  });
});
