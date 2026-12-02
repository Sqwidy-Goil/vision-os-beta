import { describe, expect, it } from 'vitest';
import {
  applyMotionGain,
  clampPitch,
  comfortIpd,
  DEFAULT_COMFORT,
  resolveTurn,
  sanitizeComfort,
  snapAngle,
  vignetteForRate,
  vignetteStrength,
} from '../src/spatial/comfort';

describe('comfort settings', () => {
  it('maps vignette levels to strengths', () => {
    expect(vignetteStrength('off')).toBe(0);
    expect(vignetteStrength('subtle')).toBeCloseTo(0.35);
    expect(vignetteStrength('strong')).toBeCloseTo(0.7);
  });

  it('only fades the periphery above the rotation threshold', () => {
    expect(vignetteForRate('subtle', 40)).toBe(0);
    expect(vignetteForRate('subtle', 175)).toBeCloseTo(0.175, 3);
    expect(vignetteForRate('subtle', 1000)).toBeCloseTo(0.35, 6);
    expect(vignetteForRate('off', 1000)).toBe(0);
    expect(vignetteForRate('subtle', Number.NaN)).toBe(0);
  });

  it('applies and clamps the motion gain', () => {
    expect(applyMotionGain(1, 1)).toBe(1);
    expect(applyMotionGain(1, 0.5)).toBe(0.5);
    expect(applyMotionGain(1, 9)).toBe(2);
    expect(applyMotionGain(1, 0)).toBe(0.2);
    expect(applyMotionGain(Number.NaN, 1)).toBe(0);
  });

  it('snaps turns to whole steps in the direction of travel', () => {
    expect(snapAngle(44, 30)).toBe(30);
    expect(snapAngle(46, 30)).toBe(60);
    expect(snapAngle(Number.NaN, 30)).toBe(0);
    expect(resolveTurn(0, 44, { turnMode: 'snap', snapDegrees: 30 })).toBe(30);
    expect(resolveTurn(0, 70, { turnMode: 'snap', snapDegrees: 30 })).toBe(60);
    expect(resolveTurn(0, -20, { turnMode: 'snap', snapDegrees: 30 })).toBe(-30);
    expect(resolveTurn(0, 44, { turnMode: 'smooth', snapDegrees: 30 })).toBe(44);
  });

  it('pulls the IPD inward for stereo comfort and clamps the pitch', () => {
    expect(comfortIpd(60, { ...DEFAULT_COMFORT, stereoComfort: false })).toBe(60);
    expect(comfortIpd(60, { ...DEFAULT_COMFORT, stereoComfort: true })).toBeCloseTo(56.4, 5);
    expect(comfortIpd(Number.NaN, DEFAULT_COMFORT)).toBe(60);
    expect(clampPitch(Math.PI / 2, 80)).toBeCloseTo((80 * Math.PI) / 180, 6);
    expect(clampPitch(-Math.PI / 2, 80)).toBeCloseTo((-80 * Math.PI) / 180, 6);
    expect(clampPitch(Number.NaN)).toBe(0);
  });

  it('sanitises stored comfort options', () => {
    expect(sanitizeComfort(null)).toEqual(DEFAULT_COMFORT);
    const sanitized = sanitizeComfort({ turnMode: 'smooth', snapDegrees: 33, vignette: 'extreme', motionGain: 5, horizonLock: true, stereoComfort: true });
    expect(sanitized.turnMode).toBe('smooth');
    expect(sanitized.snapDegrees).toBe(DEFAULT_COMFORT.snapDegrees);
    expect(sanitized.vignette).toBe(DEFAULT_COMFORT.vignette);
    expect(sanitized.motionGain).toBe(1.5);
    expect(sanitized.horizonLock).toBe(true);
    expect(sanitized.stereoComfort).toBe(true);
  });
});
