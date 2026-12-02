/**
 * Gesture vocabulary for navigating VISI0N OS with bare hands.
 *
 * The scene already does the 3D part (ray casting, window picking, dragging). This module owns
 * only the *decision*: given a stream of hand observations, which command did the user mean?
 * Keeping it pure means the gesture set is unit-testable without a camera, a WebGL context or a
 * frame loop, which is the only way to be sure a gesture does not fire twice or steal another.
 *
 * Every gesture is a small state machine fed by `update()`. One command at most is emitted per
 * frame, by priority: two-hand gestures, then flicks, then the fist scroll, then the pinch. The
 * pinch itself is left to `HandInteractionController`, which owns dwell timing.
 */

export interface HandPoint {
  x: number;
  y: number;
  z?: number;
}

/** One detected hand for one frame, already smoothed and in viewport pixels. */
export interface GestureHand {
  id: number;
  handedness: string;
  /** 21 MediaPipe landmarks in viewport pixels (index 0 wrist, 4 thumb tip, 8 index tip). */
  landmarks: HandPoint[];
  pinching: boolean;
  /** Normalised 0..1 thumb-to-index distance; 0 is touching. */
  pinchDistance: number;
  /** Seconds since the previous frame for this hand. */
  delta: number;
}

export type GestureCommand =
  /** Both hands open, then spread apart: zoom the interface. */
  | { type: 'zoom'; scale: number }
  /** Both hands open, then slide together: pan the row of windows sideways. */
  | { type: 'pan'; delta: number }
  /** Fast sideways flick of an open hand: previous / next window. */
  | { type: 'swipe'; direction: 'left' | 'right' }
  /** Fast upward flick of an open hand: open the launcher. */
  | { type: 'swipe-up' }
  /** Fast downward flick of an open hand: go back / close the focused window. */
  | { type: 'swipe-down' }
  /** Closed fist held still: scroll the content under the cursor. */
  | { type: 'scroll'; amount: number }
  /** Open palm shown to the camera for a moment: pause hand navigation. */
  | { type: 'palm-stop' };

export interface GestureOptions {
  /** Metres per second a fingertip must travel for a flick. */
  swipeSpeed: number;
  /** Seconds the fist must stay closed before it starts scrolling. */
  fistHold: number;
  /** Seconds an open palm must be shown to pause navigation. */
  palmHold: number;
  /** Fraction of the viewport the two hands must change span to count as a zoom. */
  zoomThreshold: number;
  /** Fraction of the viewport the two hands must slide to count as a pan. */
  panThreshold: number;
  /** Seconds of stillness that re-arm a gesture after it fired. */
  cooldown: number;
}

export const DEFAULT_GESTURE_OPTIONS: GestureOptions = {
  swipeSpeed: 1.5,
  fistHold: 0.18,
  palmHold: 0.75,
  zoomThreshold: 0.12,
  panThreshold: 0.08,
  cooldown: 0.35,
};

/** MediaPipe landmark indices we rely on. */
const THUMB_TIP = 4;
const INDEX_TIP = 8;
const INDEX_PIP = 6;
const MIDDLE_TIP = 12;
const MIDDLE_PIP = 10;
const RING_TIP = 16;
const RING_PIP = 14;
const PINKY_TIP = 20;
const PINKY_PIP = 18;

/**
 * A finger counts as extended when its tip is clearly further from the wrist than its middle
 * joint. Distance from the wrist (rather than tip-to-joint) is what stays true when the hand is
 * tilted, small in frame, or seen at an angle, which is most of the time on a phone camera.
 */
function extended(hand: GestureHand, tip: number, pip: number): boolean {
  const wrist = hand.landmarks[0];
  const a = hand.landmarks[tip];
  const b = hand.landmarks[pip];
  if (!wrist || !a || !b) return false;
  const tipReach = Math.hypot(a.x - wrist.x, a.y - wrist.y);
  const jointReach = Math.hypot(b.x - wrist.x, b.y - wrist.y);
  return tipReach > jointReach * 1.12;
}

export type HandShape = 'open' | 'fist' | 'pinch' | 'unknown';

/** Classify a hand from its landmark geometry alone. */
export function handShape(hand: GestureHand): HandShape {
  if (hand.landmarks.length < 21) return 'unknown';
  if (hand.pinching || hand.pinchDistance < 0.35) return 'pinch';
  const index = extended(hand, INDEX_TIP, INDEX_PIP);
  const middle = extended(hand, MIDDLE_TIP, MIDDLE_PIP);
  const ring = extended(hand, RING_TIP, RING_PIP);
  const pinky = extended(hand, PINKY_TIP, PINKY_PIP);
  const thumb = extended(hand, THUMB_TIP, 2);
  if (index && middle && ring && pinky) return 'open';
  if (!index && !middle && !ring && !pinky && !thumb) return 'fist';
  return 'unknown';
}

interface Track {
  x: number;
  y: number;
  /** Seconds since the hand first appeared, for the hold timers. */
  age: number;
  /** Seconds spent in the current shape. */
  shapeAge: number;
  shape: HandShape;
  /** Re-arm timer: no gesture fires while this is above zero. */
  cooldown: number;
  /** Flick detection uses a short sliding window of positions. */
  trail: Array<{ x: number; y: number; t: number }>;
  scrollAccumulator: number;
}

export interface GestureFrameResult {
  commands: GestureCommand[];
  /** Shape of each tracked hand, for the HUD and for debugging. */
  shapes: Map<number, HandShape>;
}

export class HandGestureRecognizer {
  private readonly tracks = new Map<number, Track>();
  private readonly options: GestureOptions;
  private clock = 0;
  /** Two-hand gesture baseline, captured when both hands are open together. */
  private twoHand: { span: number; centreX: number; active: boolean } | null = null;

  constructor(options: Partial<GestureOptions> = {}) {
    this.options = { ...DEFAULT_GESTURE_OPTIONS, ...options };
  }

  configure(options: Partial<GestureOptions>): void {
    Object.assign(this.options, options);
  }

  reset(): void {
    this.tracks.clear();
    this.twoHand = null;
  }

  /** Feed one frame of hands. Returns the commands the user just performed. */
  update(hands: GestureHand[], viewport: { width: number; height: number }): GestureFrameResult {
    const commands: GestureCommand[] = [];
    const shapes = new Map<number, HandShape>();
    const seen = new Set<number>();
    let step = 1 / 60;
    for (const hand of hands) {
      if (Number.isFinite(hand.delta) && hand.delta > 0) step = Math.max(step, Math.min(hand.delta, 0.1));
    }
    this.clock += step;

    const open: GestureHand[] = [];
    for (const hand of hands) {
      seen.add(hand.id);
      const shape = handShape(hand);
      shapes.set(hand.id, shape);
      this.track(hand, shape, step);
      if (shape === 'open' && hand.landmarks[INDEX_TIP]) open.push(hand);
    }
    for (const id of this.tracks.keys()) if (!seen.has(id)) this.tracks.delete(id);

    // 1. Two-hand gestures beat everything: they are deliberate and unambiguous.
    const twoHandCommand = this.readTwoHand(open, viewport);
    if (twoHandCommand) return { commands: [twoHandCommand], shapes };

    // 2. Flicks and holds, one hand at a time.
    for (const hand of hands) {
      const track = this.tracks.get(hand.id);
      if (!track || track.cooldown > 0) continue;
      const flick = this.readFlick(track, hand, viewport);
      if (flick) {
        commands.push(flick);
        track.cooldown = this.options.cooldown;
        continue;
      }
      if (track.shape === 'fist' && track.shapeAge >= this.options.fistHold) {
        const index = hand.landmarks[INDEX_TIP];
        const wrist = hand.landmarks[0];
        if (index && wrist) {
          // A fist scrolls in the direction the whole hand travels, at a readable rate. The
          // wrist is the stable anchor: the fingertips move far less than the hand does.
          const travel = track.y - wrist.y;
          if (Math.abs(travel) > 0.5) {
            commands.push({ type: 'scroll', amount: travel * 0.6 });
            track.scrollAccumulator += travel;
          }
        }
      }
      if (track.shape === 'open' && track.shapeAge >= this.options.palmHold) {
        // Still means still: a slow drift of a few pixels is a hand at rest, but a sweeping palm
        // must never be mistaken for the pause gesture.
        const still = this.still(track, 24);
        if (still) {
          commands.push({ type: 'palm-stop' });
          track.cooldown = 2;
        }
      }
    }
    return { commands, shapes };
  }

  private track(hand: GestureHand, shape: HandShape, step: number): Track {
    const tip = hand.landmarks[INDEX_TIP] ?? hand.landmarks[0] ?? { x: 0, y: 0 };
    let track = this.tracks.get(hand.id);
    if (!track) {
      track = { x: tip.x, y: tip.y, age: 0, shapeAge: 0, shape, cooldown: 0, trail: [], scrollAccumulator: 0 };
      this.tracks.set(hand.id, track);
    }
    track.age += step;
    if (track.shape === shape) track.shapeAge += step;
    else {
      track.shape = shape;
      track.shapeAge = 0;
    }
    track.cooldown = Math.max(0, track.cooldown - step);
    track.x = tip.x;
    track.y = tip.y;
    track.trail.push({ x: tip.x, y: tip.y, t: this.clock });
    // Keep about a fifth of a second of history: enough for a flick, short enough not to lag.
    while (track.trail.length > 2 && this.clock - track.trail[0].t > 0.2) track.trail.shift();
    return track;
  }

  private still(track: Track, tolerance: number): boolean {
    if (track.trail.length < 2) return false;
    const first = track.trail[0];
    const last = track.trail[track.trail.length - 1];
    return Math.hypot(last.x - first.x, last.y - first.y) < tolerance;
  }

  private readFlick(track: Track, hand: GestureHand, viewport: { width: number; height: number }): GestureCommand | null {
    if (track.shape !== 'open' || track.trail.length < 3 || track.shapeAge > 0.25) return null;
    const first = track.trail[0];
    const last = track.trail[track.trail.length - 1];
    const dt = Math.max(last.t - first.t, 1 / 120);
    const dx = (last.x - first.x) / Math.max(viewport.width, 1);
    const dy = (last.y - first.y) / Math.max(viewport.height, 1);
    const speed = Math.hypot(dx, dy) / dt;
    if (speed < this.options.swipeSpeed) return null;
    if (Math.abs(dx) > Math.abs(dy) * 1.4) {
      return dx > 0 ? { type: 'swipe', direction: 'right' } : { type: 'swipe', direction: 'left' };
    }
    if (Math.abs(dy) > Math.abs(dx) * 1.4) {
      // Screen y grows downwards, so a negative dy is an upward flick.
      return dy < 0 ? { type: 'swipe-up' } : { type: 'swipe-down' };
    }
    void hand;
    return null;
  }

  private readTwoHand(open: GestureHand[], viewport: { width: number; height: number }): GestureCommand | null {
    if (open.length < 2) {
      this.twoHand = null;
      return null;
    }
    const [a, b] = open;
    const pa = a.landmarks[INDEX_TIP];
    const pb = b.landmarks[INDEX_TIP];
    if (!pa || !pb) return null;
    const span = Math.hypot(pa.x - pb.x, pa.y - pb.y) / Math.max(viewport.width, 1);
    const centreX = (pa.x + pb.x) / 2 / Math.max(viewport.width, 1);
    if (!this.twoHand) {
      this.twoHand = { span, centreX, active: false };
      return null;
    }
    const spanChange = span - this.twoHand.span;
    const centreChange = centreX - this.twoHand.centreX;
    if (Math.abs(spanChange) >= this.options.zoomThreshold && Math.abs(spanChange) > Math.abs(centreChange)) {
      const scale = 1 + Math.max(-0.5, Math.min(0.5, spanChange * 2));
      this.twoHand = { span, centreX, active: true };
      return { type: 'zoom', scale };
    }
    if (Math.abs(centreChange) >= this.options.panThreshold) {
      const delta = Math.max(-1, Math.min(1, centreChange * 4));
      this.twoHand = { span, centreX, active: true };
      return { type: 'pan', delta };
    }
    return null;
  }
}
