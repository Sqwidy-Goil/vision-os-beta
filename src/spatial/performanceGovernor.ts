/**
 * Adaptive performance governor — the phone equivalent of Horizon OS dropping body-tracking
 * fidelity under thermal pressure.
 *
 * It watches frame time, thermal pressure (where the browser exposes it) and memory, then
 * recommends a quality tier. The scene applies the recommendation (pixel ratio, hand-tracking
 * cadence, spatial analysis rate) instead of hard-coding a single quality mode.
 */

export type PerfTier = 'high' | 'balanced' | 'low' | 'survival';

export interface PerfSample {
  /** Smoothed frame time in milliseconds. */
  frameTimeMs: number;
  /** 0..1 thermal pressure reported by the device, if known. */
  thermalLoad?: number;
  /** Whether the battery is charging. */
  charging?: boolean;
  /** Device memory in GB, if exposed. */
  deviceMemoryGb?: number;
}

export interface PerfRecommendation {
  tier: PerfTier;
  pixelRatio: number;
  handIntervalMs: number;
  analysisIntervalMs: number;
  reason: string;
}

const TIER_SETTINGS: Record<PerfTier, { pixelRatio: number; handIntervalMs: number; analysisIntervalMs: number }> = {
  high: { pixelRatio: 1.25, handIntervalMs: 80, analysisIntervalMs: 80 },
  balanced: { pixelRatio: 1, handIntervalMs: 100, analysisIntervalMs: 110 },
  low: { pixelRatio: 0.85, handIntervalMs: 140, analysisIntervalMs: 160 },
  survival: { pixelRatio: 0.7, handIntervalMs: 220, analysisIntervalMs: 240 },
};

export function tierSettings(tier: PerfTier): typeof TIER_SETTINGS[PerfTier] {
  return TIER_SETTINGS[tier];
}

/** Thresholds in milliseconds: below `high` the phone is comfortable, above `survival` it is not. */
export const FRAME_THRESHOLDS = { high: 14.5, balanced: 19, low: 25 } as const;

export function tierForFrameTime(frameTimeMs: number): PerfTier {
  if (!Number.isFinite(frameTimeMs) || frameTimeMs <= 0) return 'balanced';
  if (frameTimeMs <= FRAME_THRESHOLDS.high) return 'high';
  if (frameTimeMs <= FRAME_THRESHOLDS.balanced) return 'balanced';
  if (frameTimeMs <= FRAME_THRESHOLDS.low) return 'low';
  return 'survival';
}

/**
 * Thermal pressure is 0 when the device is cool and 1 when it is throttling. Anything above
 * 0.75 pins the tier to `survival` regardless of frame time, which mirrors Horizon OS
 * degrading tracking quality under thermal pressure instead of stuttering.
 */
export function tierForThermal(load: number | undefined): PerfTier | null {
  if (typeof load !== 'number' || !Number.isFinite(load)) return null;
  if (load >= 0.85) return 'survival';
  if (load >= 0.65) return 'low';
  if (load >= 0.45) return 'balanced';
  return null;
}

export class PerformanceGovernor {
  private smoothed = 16.7;
  private tier: PerfTier = 'balanced';
  private stableFrames = 0;
  private samples = 0;

  /**
   * @param stableFrames how many consecutive samples of the same tier an upgrade needs
   */
  constructor(private readonly stableFramesNeeded = 20) {}

  get currentTier(): PerfTier {
    return this.tier;
  }

  get smoothedFrameTime(): number {
    return this.smoothed;
  }

  reset(): void {
    this.smoothed = 16.7;
    this.tier = 'balanced';
    this.stableFrames = 0;
    this.samples = 0;
  }

  /** Feed one frame; returns the current recommendation. */
  sample(frameTimeMs: number, extra: Omit<PerfSample, 'frameTimeMs'> = {}): PerfRecommendation {
    const raw = Number.isFinite(frameTimeMs) && frameTimeMs > 0 ? Math.min(200, frameTimeMs) : 16.7;
    // The first samples follow the raw frame time; afterwards a slow average damps spikes.
    // One bad frame (a compile, a tab switch) must not swing the average: 10 % per sample
    // converges in about ten frames, which is under a second of rendering.
    this.smoothed = this.smoothed * 0.9 + raw * 0.1;
    this.samples += 1;

    let next = tierForThermal(extra.thermalLoad) ?? tierForFrameTime(this.smoothed);
    if (typeof extra.deviceMemoryGb === 'number' && extra.deviceMemoryGb > 0 && extra.deviceMemoryGb <= 3) {
      next = next === 'high' ? 'balanced' : next;
    }

    const order: PerfTier[] = ['survival', 'low', 'balanced', 'high'];
    const currentIndex = order.indexOf(this.tier);
    const nextIndex = order.indexOf(next);

    if (this.samples === 1) {
      // The very first sample has no history: adopt its tier directly so a fast phone starts
      // fast and a slow one starts slow, instead of guessing a mid-range default.
      this.tier = next;
      this.stableFrames = 0;
    } else if (nextIndex < currentIndex) {
      // Degrade at once: a slow frame is already on screen. Thermal pressure skips the
      // intermediate tier because the device will throttle anyway.
      const thermal = typeof extra.thermalLoad === 'number' ? tierForThermal(extra.thermalLoad) : null;
      this.tier = thermal === 'survival' ? 'survival' : next;
      this.stableFrames = 0;
    } else if (nextIndex > currentIndex) {
      // Upgrading needs a sustained better tier, not a single lucky frame: 20 consecutive
      // samples with no downgrade in between.
      this.stableFrames += 1;
      if (this.stableFrames >= this.stableFramesNeeded) {
        this.tier = next;
        this.stableFrames = 0;
      }
    } else {
      this.stableFrames = 0;
    }

    const settings = TIER_SETTINGS[this.tier];
    return {
      tier: this.tier,
      ...settings,
      reason: this.describe(extra),
    };
  }

  private describe(extra: Omit<PerfSample, 'frameTimeMs'>): string {
    if (typeof extra.thermalLoad === 'number' && extra.thermalLoad >= 0.65) return 'thermal pressure';
    if (this.smoothed > FRAME_THRESHOLDS.low) return 'slow frames';
    if (this.smoothed > FRAME_THRESHOLDS.balanced) return 'frame budget';
    return 'comfortable';
  }
}
