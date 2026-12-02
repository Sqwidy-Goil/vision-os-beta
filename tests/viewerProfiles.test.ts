import { describe, expect, it } from 'vitest';
import { eyeOverlap, recommendedDistance, sanitizeViewerProfile, verticalFovForHorizontal, VIEWER_PROFILES, viewerProfile } from '../src/spatial/viewerProfiles';

describe('viewer profiles', () => {
  it('falls back to the reference Cardboard viewer', () => {
    expect(viewerProfile('unknown').id).toBe('cardboard-v2');
    expect(viewerProfile('quest-like').fov).toBe(78);
    expect(VIEWER_PROFILES.every((profile) => profile.distortion > 0 && profile.distortion < 0.7)).toBe(true);
  });

  it('converts horizontal lens FOV to a vertical renderer FOV', () => {
    expect(verticalFovForHorizontal(90, 1)).toBeCloseTo(90, 6);
    expect(verticalFovForHorizontal(90, 2)).toBeCloseTo(53.130102, 4);
    expect(verticalFovForHorizontal(Number.NaN, Number.NaN)).toBeCloseTo(70, 6);
    expect(verticalFovForHorizontal(500, 1)).toBe(150);
  });

  it('computes the eye overlap from lens spacing', () => {
    expect(eyeOverlap(62, 62)).toBe(0);
    expect(eyeOverlap(60, 64)).toBeCloseTo(0.02, 6);
    expect(eyeOverlap(50, 200)).toBe(0.25);
    expect(eyeOverlap(Number.NaN, Number.NaN)).toBe(0.01);
  });

  it('recommends a bounded virtual distance and sanitises manual profiles', () => {
    const wide = VIEWER_PROFILES.find((profile) => profile.id === 'box-wide')!;
    expect(recommendedDistance(wide)).toBeCloseTo(6.943, 2);
    const sanitized = sanitizeViewerProfile({ id: 'custom', fov: 400, distortion: -4, ipd: 10, distance: 99 });
    expect(sanitized.id).toBe('custom');
    expect(sanitized.fov).toBe(110);
    expect(sanitized.distortion).toBe(0);
    expect(sanitized.ipd).toBe(50);
    expect(sanitized.distance).toBe(12);
    expect(sanitizeViewerProfile(null).id).toBe('cardboard-v2');
  });
});
