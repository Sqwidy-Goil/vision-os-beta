/**
 * Screen casting / remote assist — a Quest-like "cast to phone" for a Cardboard device.
 *
 * Horizon OS can cast what the headset sees to a phone or the web so someone else can follow
 * along or help. Here the roles are reversed: the viewer is the phone, so this module produces a
 * low-rate JPEG poster of the rendered frame that can be handed to a second screen (a laptop, a
 * TV, a friend's phone) through a plain `<img>` data URL or the Web Share API.
 *
 * The maths and gating live here so they can be tested without a canvas.
 */

export interface CastOptions {
  /** Target frame interval in milliseconds (default 500 ms → 2 fps). */
  intervalMs?: number;
  /** JPEG quality, 0..1. */
  quality?: number;
  /** Longest edge in pixels; the poster is scaled down to keep it small. */
  maxEdge?: number;
}

export const DEFAULT_CAST: Required<CastOptions> = { intervalMs: 500, quality: 0.6, maxEdge: 960 };

/** Output size for a source frame, preserving aspect ratio and never upscaling. */
export function castSize(width: number, height: number, maxEdge = DEFAULT_CAST.maxEdge): { width: number; height: number } {
  const w = Number.isFinite(width) ? Math.max(1, Math.round(width)) : 1;
  const h = Number.isFinite(height) ? Math.max(1, Math.round(height)) : 1;
  const limit = Number.isFinite(maxEdge) ? Math.max(160, Math.round(maxEdge)) : DEFAULT_CAST.maxEdge;
  const longest = Math.max(w, h);
  if (longest <= limit) return { width: w, height: h };
  const scale = limit / longest;
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

/** True when a new cast frame is due. */
export function castDue(lastCaptureAt: number, now: number, intervalMs = DEFAULT_CAST.intervalMs): boolean {
  const interval = Number.isFinite(intervalMs) ? Math.max(120, intervalMs) : DEFAULT_CAST.intervalMs;
  return !Number.isFinite(lastCaptureAt) || lastCaptureAt <= 0 || now - lastCaptureAt >= interval;
}

/** Whether the current environment allows casting (never while the camera passthrough is on). */
export function castAllowed(passthrough: boolean, consented: boolean): boolean {
  return consented && !passthrough;
}

/**
 * Throttles a render loop into a cast loop. Call `tick` every frame; it returns true when the
 * caller should capture the canvas.
 */
export class CastScheduler {
  private last = 0;
  private options: Required<CastOptions>;

  constructor(options: CastOptions = {}) {
    this.options = { ...DEFAULT_CAST, ...options };
  }

  configure(options: CastOptions): void {
    this.options = { ...this.options, ...options };
  }

  get intervalMs(): number {
    return this.options.intervalMs;
  }

  reset(): void {
    this.last = 0;
  }

  get lastCaptureAt(): number {
    return this.last;
  }

  tick(now: number): boolean {
    // The first frame is always due; afterwards the clock is monotonic.
    if (this.last > 0 && !castDue(this.last, now, this.options.intervalMs)) return false;
    this.last = now;
    return true;
  }

  get quality(): number {
    return Math.min(1, Math.max(0.1, this.options.quality));
  }
}
