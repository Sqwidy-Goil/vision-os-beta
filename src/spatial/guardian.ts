/**
 * Guardian — Horizon OS-style play-area safety system.
 *
 * Horizon OS draws a visible boundary at the edge of the play area and warns the user as they
 * approach walls or obstacles. A phone inside a Cardboard viewer has no room-scale tracking
 * (orientation only), so this guardian works on the two signals that do exist:
 *
 *  - **Cone of safety**: the virtual workspace is placed ahead of the user inside a horizontal
 *    field-of-view cone. A boundary arc is drawn where the content field ends, so windows are
 *    never placed outside the safe cone.
 *  - **Motion budget**: sustained, fast head rotation is a reliable proxy for stepping / turning
 *    in place. Once the budget is spent the guardian asks the user to clear their space, the
 *    same way Horizon OS interrupts the session when it loses the boundary.
 *
 * Everything here is pure math so it can be unit-tested without WebGL.
 */

export type GuardianLevel = 'safe' | 'near' | 'breach';
export type GuardianState = 'idle' | 'monitoring' | 'paused' | 'warning';

export interface GuardianOptions {
  /** Total horizontal field the workspace may occupy, in degrees (default 220). */
  coneDegrees?: number;
  /** Yaw beyond this fraction of the half cone starts the "near boundary" warning. */
  nearRatio?: number;
  /** Degrees per second of head yaw that counts as "moving" (default 120). */
  motionThresholdDegPerSecond?: number;
  /** Motion budget in seconds of fast movement before a warning (default 45). */
  motionBudgetSeconds?: number;
  /** Seconds of calm needed before a warning clears itself (default 3.5). */
  calmSeconds?: number;
  /** Minimum time between two warnings, seconds (default 25). */
  warningCooldownSeconds?: number;
}

export const DEFAULT_GUARDIAN: Required<GuardianOptions> = {
  coneDegrees: 220,
  nearRatio: 0.82,
  motionThresholdDegPerSecond: 120,
  motionBudgetSeconds: 45,
  calmSeconds: 3.5,
  warningCooldownSeconds: 25,
};

export interface GuardianFrame {
  /** Horizontal angle from the calibrated forward direction, degrees, -180..180. */
  yawDegrees: number;
  /** Time elapsed since the previous frame, seconds. */
  deltaSeconds: number;
}

export interface GuardianSnapshot {
  state: GuardianState;
  level: GuardianLevel;
  /** 0..1 fraction of the motion budget spent. */
  motionLoad: number;
  /** 0..1 fraction of the half cone used by the current yaw. */
  coneUsage: number;
  /** Half width of the safe cone, degrees. */
  halfConeDegrees: number;
  warning: string | null;
  breachCount: number;
}

/** Wraps an angle in degrees into -180..180. */
export function wrapDegrees(angle: number): number {
  if (!Number.isFinite(angle)) return 0;
  const wrapped = ((angle + 180) % 360 + 360) % 360 - 180;
  return wrapped === -180 ? 180 : wrapped;
}

/** Half of the safe cone, in degrees, clamped to a usable range. */
export function halfConeDegrees(coneDegrees: number): number {
  const total = Number.isFinite(coneDegrees) ? Math.min(360, Math.max(60, coneDegrees)) : DEFAULT_GUARDIAN.coneDegrees;
  return total / 2;
}

/**
 * Radial distance (0..1) of a horizontal direction from the centre of the safe cone.
 * 0 = straight ahead, 1 = exactly on the boundary, >1 = outside.
 */
export function coneUsage(yawDegrees: number, coneDegrees: number): number {
  const half = halfConeDegrees(coneDegrees);
  return Math.min(4, Math.abs(wrapDegrees(yawDegrees)) / half);
}

/** Level for a single yaw sample. */
export function guardianLevel(yawDegrees: number, coneDegrees: number, nearRatio = DEFAULT_GUARDIAN.nearRatio): GuardianLevel {
  const usage = coneUsage(yawDegrees, coneDegrees);
  if (usage >= 1) return 'breach';
  if (usage >= Math.min(0.98, Math.max(0.4, nearRatio))) return 'near';
  return 'safe';
}

/**
 * Keeps the guardian's runtime state and turns orientation samples into warnings.
 * Pure logic: feed it frames, read `snapshot()` and drain `drainEvents()`.
 */
export class Guardian {
  private options: Required<GuardianOptions>;
  private state: GuardianState = 'idle';
  private level: GuardianLevel = 'safe';
  private budgetUsed = 0;
  private calmTime = 0;
  private cooldown = 0;
  private breachCount = 0;
  private lastYaw = 0;
  private hasLastYaw = false;
  private lastUpdateAt = 0;
  private lastUsage = 0;
  private events: string[] = [];
  private frames = 0;

  constructor(options: GuardianOptions = {}) {
    this.options = { ...DEFAULT_GUARDIAN, ...options };
  }

  configure(options: GuardianOptions): void {
    this.options = { ...this.options, ...options };
  }

  get settings(): Required<GuardianOptions> {
    return this.options;
  }

  start(): void {
    this.state = 'monitoring';
    this.budgetUsed = 0;
    this.calmTime = 0;
    this.cooldown = 0;
    this.hasLastYaw = false;
    this.lastUpdateAt = 0;
  }

  stop(): void {
    this.state = 'idle';
    this.level = 'safe';
    this.budgetUsed = 0;
    this.lastUsage = 0;
  }

  /** Temporarily ignore movement (e.g. while the phone is being taken off). */
  pause(paused: boolean): void {
    if (this.state === 'idle') return;
    this.state = paused ? 'paused' : 'monitoring';
    if (paused) this.calmTime = 0;
  }

  reset(): void {
    this.budgetUsed = 0;
    this.calmTime = 0;
    this.cooldown = 0;
    this.level = 'safe';
    this.lastUsage = 0;
    if (this.state !== 'idle') this.state = 'monitoring';
  }

  /** Number of frames fed since the last start, for diagnostics. */
  get frameCount(): number {
    return this.frames;
  }

  /** Milliseconds since the previous update, 0 before the first one. */
  get frameAgeMs(): number {
    return this.lastUpdateAt ? performance.now() - this.lastUpdateAt : 0;
  }

  /** Call once per rendered frame while VR is active. */
  update(frame: GuardianFrame): GuardianSnapshot {
    if (this.state === 'idle') return this.snapshot();
    this.frames += 1;
    // Frames can be longer than a quarter second (tab switch, GC pause): the motion budget
    // must still count the real elapsed time, otherwise a slow frame hides a real move.
    const delta = Number.isFinite(frame.deltaSeconds) ? Math.min(2, Math.max(0, frame.deltaSeconds)) : 0;
    if (this.cooldown > 0) this.cooldown = Math.max(0, this.cooldown - delta);
    const yaw = wrapDegrees(frame.yawDegrees);
    if (this.state === 'paused') {
      this.lastYaw = yaw;
      this.hasLastYaw = true;
      this.lastUpdateAt = performance.now();
      return this.snapshot();
    }

    // The first sample after a start only establishes the reference: a yaw of 0 is a real
    // direction, so it cannot double as "no previous sample". The rate is measured on the raw
    // frame delta, before any clamping, so a slow frame cannot fake a fast turn.
    const step = this.hasLastYaw ? Math.abs(wrapDegrees(yaw - this.lastYaw)) : 0;
    const frameDelta = Number.isFinite(frame.deltaSeconds) ? Math.max(0, frame.deltaSeconds) : 0;
    const rate = frameDelta > 0 ? step / frameDelta : 0;
    const level = guardianLevel(yaw, this.options.coneDegrees, this.options.nearRatio);
    this.level = level;
    this.lastUsage = coneUsage(yaw, this.options.coneDegrees);

    // A jump larger than the cone itself is a re-centre (or a sensor glitch), not a step.
    const plausible = delta > 0 && step < 90;
    this.lastYaw = yaw;
    this.hasLastYaw = true;
    this.lastUpdateAt = performance.now();
    const threshold = this.options.motionThresholdDegPerSecond;
    const moving = plausible && rate >= threshold;
    if (moving) {
      this.budgetUsed = Math.min(this.options.motionBudgetSeconds, this.budgetUsed + delta);
      this.calmTime = 0;
    } else {
      this.calmTime += delta;
      // The budget recovers at a third of the rate it is spent, so scanning back and forth
      // slowly cannot hold the budget down forever but a real move still registers.
      this.budgetUsed = Math.max(0, this.budgetUsed - delta / 3);
    }

    if (level === 'breach') this.breachCount += 1;

    // A warning lifts once the user is calm and back inside the cone; only then may a new one fire.
    if (this.state === 'warning' && this.calmTime >= this.options.calmSeconds && level !== 'breach') {
      this.state = 'monitoring';
    }
    if (this.state === 'monitoring' && this.cooldown <= 0) {
      if (level === 'breach') {
        this.raise('Boundary reached. Turn back toward the centre of your workspace, and make sure the space around you is clear.');
      } else if (this.budgetUsed >= this.options.motionBudgetSeconds) {
        this.raise('You have moved a lot. Check that the area around you is clear before you keep going.');
      }
    }

    return this.snapshot();
  }

  private raise(message: string): void {
    this.state = 'warning';
    this.cooldown = this.options.warningCooldownSeconds;
    this.budgetUsed = Math.max(0, this.budgetUsed * 0.5);
    this.calmTime = 0;
    this.events.push(message);
  }

  /** Messages produced since the last call. */
  drainEvents(): string[] {
    if (!this.events.length) return [];
    const events = this.events;
    this.events = [];
    return events;
  }

  snapshot(): GuardianSnapshot {
    const budget = Math.max(1, this.options.motionBudgetSeconds);
    return {
      state: this.state,
      level: this.level,
      motionLoad: Math.min(1, this.budgetUsed / budget),
      coneUsage: this.lastUsage,
      halfConeDegrees: halfConeDegrees(this.options.coneDegrees),
      warning: this.state === 'warning' ? 'Keep your play area clear' : null,
      breachCount: this.breachCount,
    };
  }
}

/**
 * Points of the boundary arc drawn on the floor of the immersive scene, in metres.
 * `radius` is the workspace distance, `segments` the arc resolution.
 */
export function boundaryArcPoints(coneDegrees: number, radius = 3.2, segments = 64): Array<{ x: number; z: number }> {
  const half = halfConeDegrees(coneDegrees);
  const safeRadius = Number.isFinite(radius) ? Math.min(20, Math.max(0.4, radius)) : 3.2;
  const count = Math.min(360, Math.max(8, Math.floor(segments)));
  const points: Array<{ x: number; z: number }> = [];
  for (let index = 0; index <= count; index += 1) {
    const angle = (-half + (2 * half * index) / count) * Math.PI / 180;
    points.push({ x: Math.sin(angle) * safeRadius, z: -Math.cos(angle) * safeRadius });
  }
  return points;
}
