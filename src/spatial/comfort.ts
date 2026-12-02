/**
 * Comfort profiles — the Horizon OS "comfort" knobs, expressed for a Cardboard-class device.
 *
 * Horizon OS offers snap turning, vignette comfort, horizon lock, and different home
 * environments. On a phone in a Cardboard viewer the equivalent problems are: vestibular
 * mismatch while turning, horizon drift from gyro integration, and eye strain from the
 * stereo rig. This module owns the numbers behind those options so the renderer and the
 * settings panel share one source of truth.
 */

export type TurnMode = 'smooth' | 'snap';
export type ComfortLevel = 'off' | 'subtle' | 'strong';

export interface ComfortOptions {
  /** Snap (30°) or smooth artificial turning for controller / swipe turning. */
  turnMode: TurnMode;
  /** Degrees per snap step. */
  snapDegrees: number;
  /** Vignette strength while the view is rotating, 0..1. */
  vignette: ComfortLevel;
  /** Keep the virtual horizon level even when the phone is tilted. */
  horizonLock: boolean;
  /** Scale applied to head rotation (1 = 1:1, lower = gentler). */
  motionGain: number;
  /** Stereo comfort: shrink the eye separation for users who feel cross-eyed. */
  stereoComfort: boolean;
}

export const DEFAULT_COMFORT: ComfortOptions = {
  turnMode: 'snap',
  snapDegrees: 30,
  vignette: 'subtle',
  horizonLock: false,
  motionGain: 1,
  stereoComfort: false,
};

export const SNAP_STEPS = [15, 30, 45, 90] as const;
export const COMFORT_LEVELS: ComfortLevel[] = ['off', 'subtle', 'strong'];

const VIGNETTE_STRENGTH: Record<ComfortLevel, number> = { off: 0, subtle: 0.35, strong: 0.7 };

/** Converts the coarse level into a 0..1 vignette opacity. */
export function vignetteStrength(level: ComfortLevel): number {
  return VIGNETTE_STRENGTH[level] ?? VIGNETTE_STRENGTH.subtle;
}

/**
 * Vignette opacity for the current rotation rate.
 * Below `startDegPerSecond` there is no vignette; it ramps to the full strength at
 * `fullDegPerSecond`, which keeps the periphery quiet during fast head turns.
 */
export function vignetteForRate(level: ComfortLevel, degreesPerSecond: number, startDegPerSecond = 90, fullDegPerSecond = 260): number {
  const strength = vignetteStrength(level);
  if (strength === 0) return 0;
  const rate = Number.isFinite(degreesPerSecond) ? Math.abs(degreesPerSecond) : 0;
  const start = Math.max(1, startDegPerSecond);
  const full = Math.max(start + 1, fullDegPerSecond);
  if (rate <= start) return 0;
  const progress = Math.min(1, (rate - start) / (full - start));
  return strength * progress;
}

/** Applies the motion gain to a yaw/pitch delta (radians). */
export function applyMotionGain(delta: number, gain: number): number {
  const clamped = Number.isFinite(gain) ? Math.min(2, Math.max(0.2, gain)) : 1;
  return Number.isFinite(delta) ? delta * clamped : 0;
}

/** Snaps an angle (degrees) to the nearest multiple of `step`. */
export function snapAngle(degrees: number, step = DEFAULT_COMFORT.snapDegrees): number {
  const size = Number.isFinite(step) && step > 0 ? step : DEFAULT_COMFORT.snapDegrees;
  if (!Number.isFinite(degrees)) return 0;
  return Math.round(degrees / size) * size;
}

/**
 * Where a turn gesture lands. `current` and `target` are yaw in degrees; a snap mode returns
 * the nearest step in the direction of travel, a smooth mode returns the target unchanged.
 */
export function resolveTurn(current: number, target: number, options: Pick<ComfortOptions, 'turnMode' | 'snapDegrees'>): number {
  if (options.turnMode !== 'snap') return target;
  const step = Number.isFinite(options.snapDegrees) && options.snapDegrees > 0 ? options.snapDegrees : DEFAULT_COMFORT.snapDegrees;
  const delta = target - current;
  if (!Number.isFinite(delta) || Math.abs(delta) < step * 0.35) return snapAngle(current, step);
  const steps = Math.max(1, Math.round(Math.abs(delta) / step));
  return current + Math.sign(delta) * steps * step;
}

/**
 * Comfort-adjusted interpupillary distance. Stereo comfort pulls the eyes slightly inward,
 * which removes the "wall-eyed" feeling on small Cardboard lenses without changing depth cues
 * beyond what the eye can resolve.
 */
export function comfortIpd(ipdMillimeters: number, comfort: ComfortOptions): number {
  const ipd = Number.isFinite(ipdMillimeters) ? Math.min(80, Math.max(50, ipdMillimeters)) : 60;
  return comfort.stereoComfort ? Math.max(50, ipd * 0.94) : ipd;
}

/**
 * Keeps a pitch angle inside the range the neck can actually reach in a viewer, so the
 * virtual horizon never rolls away when the phone is tilted up or down.
 */
export function clampPitch(pitchRadians: number, limitDegrees = 80): number {
  const limit = Math.max(10, Math.min(89, limitDegrees)) * Math.PI / 180;
  if (!Number.isFinite(pitchRadians)) return 0;
  return Math.min(limit, Math.max(-limit, pitchRadians));
}

export function sanitizeComfort(value: unknown): ComfortOptions {
  if (!value || typeof value !== 'object') return { ...DEFAULT_COMFORT };
  const candidate = value as Partial<ComfortOptions>;
  const snap = SNAP_STEPS.includes(candidate.snapDegrees as (typeof SNAP_STEPS)[number])
    ? candidate.snapDegrees as number
    : DEFAULT_COMFORT.snapDegrees;
  return {
    turnMode: candidate.turnMode === 'smooth' ? 'smooth' : 'snap',
    snapDegrees: snap,
    vignette: COMFORT_LEVELS.includes(candidate.vignette as ComfortLevel) ? candidate.vignette as ComfortLevel : DEFAULT_COMFORT.vignette,
    horizonLock: candidate.horizonLock === true,
    motionGain: typeof candidate.motionGain === 'number' && Number.isFinite(candidate.motionGain)
      ? Math.min(1.5, Math.max(0.4, candidate.motionGain))
      : DEFAULT_COMFORT.motionGain,
    stereoComfort: candidate.stereoComfort === true,
  };
}
