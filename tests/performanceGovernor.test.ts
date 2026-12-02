import { describe, expect, it } from 'vitest';
import { FRAME_THRESHOLDS, PerformanceGovernor, tierForFrameTime, tierForThermal, tierSettings } from '../src/spatial/performanceGovernor';

describe('performance governor', () => {
  it('maps frame times to tiers', () => {
    expect(tierForFrameTime(10)).toBe('high');
    expect(tierForFrameTime(FRAME_THRESHOLDS.balanced)).toBe('balanced');
    expect(tierForFrameTime(22)).toBe('low');
    expect(tierForFrameTime(40)).toBe('survival');
    expect(tierForFrameTime(Number.NaN)).toBe('balanced');
  });

  it('reacts to thermal pressure', () => {
    expect(tierForThermal(undefined)).toBeNull();
    expect(tierForThermal(0.5)).toBe('balanced');
    expect(tierForThermal(0.7)).toBe('low');
    expect(tierForThermal(0.95)).toBe('survival');
    expect(tierSettings('low').pixelRatio).toBe(0.85);
  });

  it('degrades immediately and upgrades only after a stable hold', () => {
    const governor = new PerformanceGovernor(20);
    expect(governor.sample(16).tier).toBe('balanced');
    expect(governor.sample(45).tier).toBe('low');
    for (let frame = 0; frame < 20; frame += 1) governor.sample(45);
    expect(governor.sample(45).tier).toBe('survival');
    expect(governor.sample(45, { thermalLoad: 0.9 }).tier).toBe('survival');
    expect(governor.sample(45, { thermalLoad: 0.9 }).reason).toBe('thermal pressure');
    for (let frame = 0; frame < 80; frame += 1) governor.sample(12, {});
    expect(governor.currentTier).toBe('high');
    governor.reset();
    expect(governor.currentTier).toBe('balanced');
  });

  it('never starts high on a low-memory device', () => {
    const governor = new PerformanceGovernor(0);
    const recommendation = governor.sample(12, { deviceMemoryGb: 2 });
    expect(recommendation.tier).toBe('balanced');
  });
});
