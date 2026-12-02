import { describe, expect, it } from 'vitest';
import { DEFAULT_GESTURE_OPTIONS, HandGestureRecognizer, handShape, type GestureCommand, type GestureHand } from '../src/tracking/handGestures';

const VIEWPORT = { width: 1200, height: 800 };

/**
 * Build a synthetic hand. `shape` decides the finger geometry; `tip` is the index fingertip,
 * which is what every gesture reads, and `wristY` moves the whole hand down the frame so a
 * fist can be scrolled without the hand leaving the picture.
 */
function makeHand(options: {
  id?: number;
  shape?: 'open' | 'fist' | 'pinch';
  tip?: { x: number; y: number };
  wristY?: number;
  delta?: number;
} = {}): GestureHand {
  const { id = 1, shape = 'open', tip = { x: 600, y: 400 }, wristY = 620, delta = 1 / 60 } = options;
  // The index finger is drawn last (at `tip`), so when it is the finger being pointed with the
  // geometry has to come from `tip` rather than the default curl.
  const indexCurls = shape === 'fist' || tip.y > wristY - 160;
  const landmarks = Array.from({ length: 21 }, () => ({ x: 600, y: wristY - 120 }));
  landmarks[0] = { x: 580, y: wristY };
  const fingers: Array<[number, number]> = [[8, 6], [12, 10], [16, 14], [20, 18]];
  fingers.forEach(([tipIndex, pipIndex], finger) => {
    const x = 570 + finger * 18;
    // Open: the tip is 60 px beyond the joint. Closed: it folds back over the palm, just
    // closer to the wrist than the joint, which is what MediaPipe reports for a curled finger.
    landmarks[pipIndex] = { x, y: wristY - 150 };
    const folded = shape === 'fist' || (tipIndex === 8 && indexCurls);
    landmarks[tipIndex] = { x, y: folded ? wristY - 130 : wristY - 210 };
  });
  // Thumb tip sits on the wrist when the hand is closed, and out to the side when it is open.
  landmarks[4] = shape === 'open' ? { x: 545, y: wristY - 100 } : { x: 583, y: wristY - 8 };
  landmarks[2] = { x: 570, y: wristY - 20 };
  // A fist has no pointing finger: the closed index finger wins over the default tip.
  if (shape !== 'fist') landmarks[8] = { x: tip.x, y: tip.y };
  return {
    id,
    handedness: 'Right',
    landmarks,
    pinching: shape === 'pinch',
    pinchDistance: shape === 'pinch' ? 0.1 : 1,
    delta,
  };
}

function collect(recognizer: HandGestureRecognizer, frames: GestureHand[][]): GestureCommand[] {
  const commands: GestureCommand[] = [];
  for (const frame of frames) commands.push(...recognizer.update(frame, VIEWPORT).commands);
  return commands;
}

describe('handShape', () => {
  it('reads an open palm', () => expect(handShape(makeHand())).toBe('open'));
  it('reads a fist', () => expect(handShape(makeHand({ shape: 'fist' }))).toBe('fist'));
  it('reads a pinch before anything else', () => expect(handShape(makeHand({ shape: 'pinch' }))).toBe('pinch'));
  it('gives up on an incomplete landmark set', () => {
    const hand = makeHand();
    expect(handShape({ ...hand, landmarks: hand.landmarks.slice(0, 10) })).toBe('unknown');
  });
});

describe('flicks', () => {
  it('turns a fast rightward sweep into a right swipe', () => {
    const recognizer = new HandGestureRecognizer();
    const frames = [0, 1, 2, 3, 4].map((step) => [makeHand({ tip: { x: 200 + step * 160, y: 400 } })]);
    expect(collect(recognizer, frames)).toContainEqual({ type: 'swipe', direction: 'right' });
  });

  it('turns a fast leftward sweep into a left swipe', () => {
    const recognizer = new HandGestureRecognizer();
    const frames = [0, 1, 2, 3, 4].map((step) => [makeHand({ tip: { x: 1000 - step * 160, y: 400 } })]);
    expect(collect(recognizer, frames)).toContainEqual({ type: 'swipe', direction: 'left' });
  });

  it('reads an upward sweep as swipe-up and a downward one as swipe-down', () => {
    const up = new HandGestureRecognizer();
    const upFrames = [0, 1, 2, 3, 4].map((step) => [makeHand({ tip: { x: 600, y: 700 - step * 120 } })]);
    expect(collect(up, upFrames)).toContainEqual({ type: 'swipe-up' });
    const down = new HandGestureRecognizer();
    const downFrames = [0, 1, 2, 3, 4].map((step) => [makeHand({ tip: { x: 600, y: 100 + step * 120 } })]);
    expect(collect(down, downFrames)).toContainEqual({ type: 'swipe-down' });
  });

  it('ignores a slow drift, which is just the hand settling', () => {
    const recognizer = new HandGestureRecognizer();
    const frames = Array.from({ length: 30 }, (_, step) => [makeHand({ tip: { x: 600 + step * 3, y: 400 } })]);
    expect(collect(recognizer, frames).filter((command) => command.type.startsWith('swipe'))).toHaveLength(0);
  });

  it('fires once per flick, not once per frame', () => {
    const recognizer = new HandGestureRecognizer();
    const frames = Array.from({ length: 12 }, (_, step) => [makeHand({ tip: { x: 150 + step * 90, y: 400 } })]);
    const swipes = collect(recognizer, frames).filter((command) => command.type === 'swipe');
    expect(swipes).toHaveLength(1);
  });

  it('never treats a pinch as a flick', () => {
    const recognizer = new HandGestureRecognizer();
    const frames = [0, 1, 2, 3, 4].map((step) => [makeHand({ shape: 'pinch', tip: { x: 200 + step * 160, y: 400 } })]);
    expect(collect(recognizer, frames)).toHaveLength(0);
  });
});

describe('fist scroll', () => {
  it('scrolls once the fist has been held', () => {
    const recognizer = new HandGestureRecognizer();
    // A fist held while the whole hand travels down the frame.
    const frames = Array.from({ length: 20 }, (_, step) => [makeHand({ shape: 'fist', tip: { x: 600, y: 300 + step * 25 }, wristY: 400 + step * 25 })]);
    const scrolls = collect(recognizer, frames).filter((command) => command.type === 'scroll');
    expect(scrolls.length).toBeGreaterThan(0);
    expect(scrolls.every((command) => command.type === 'scroll' && Number.isFinite(command.amount))).toBe(true);
  });

  it('does nothing during the first frames, so a quick fist is not a scroll', () => {
    const recognizer = new HandGestureRecognizer();
    const frames = Array.from({ length: 3 }, (_, step) => [makeHand({ shape: 'fist', tip: { x: 600, y: 300 + step * 25 }, wristY: 400 + step * 25 })]);
    expect(collect(recognizer, frames)).toHaveLength(0);
  });
});

describe('palm pause', () => {
  it('pauses when an open palm is held still', () => {
    const recognizer = new HandGestureRecognizer();
    const frames = Array.from({ length: 60 }, () => [makeHand()]);
    expect(collect(recognizer, frames)).toContainEqual({ type: 'palm-stop' });
  });

  it('does not pause on a moving palm', () => {
    const recognizer = new HandGestureRecognizer();
    // A palm that never settles: 3 px per frame is a real drift, not a resting hand.
    const frames = Array.from({ length: 60 }, (_, step) => [makeHand({ tip: { x: 300 + step * 3, y: 400 } })]);
    expect(collect(recognizer, frames).filter((command) => command.type === 'palm-stop')).toHaveLength(0);
  });
});

describe('two hands', () => {
  it('zooms in when both open hands spread apart', () => {
    const recognizer = new HandGestureRecognizer();
    const frames = [0, 1, 2, 3, 4].map((step) => [
      makeHand({ id: 1, tip: { x: 400 - step * 60, y: 400 } }),
      makeHand({ id: 2, tip: { x: 800 + step * 60, y: 400 } }),
    ]);
    const commands = collect(recognizer, frames);
    const zoom = commands.find((command) => command.type === 'zoom');
    expect(zoom).toBeDefined();
    expect(zoom && zoom.type === 'zoom' && zoom.scale).toBeGreaterThan(1);
  });

  it('pans when both hands slide sideways together', () => {
    const recognizer = new HandGestureRecognizer();
    const frames = [0, 1, 2, 3].map((step) => [
      makeHand({ id: 1, tip: { x: 400 + step * 40, y: 400 } }),
      makeHand({ id: 2, tip: { x: 800 + step * 40, y: 400 } }),
    ]);
    expect(collect(recognizer, frames).some((command) => command.type === 'pan')).toBe(true);
  });

  it('drops the two-hand baseline when one hand leaves', () => {
    const recognizer = new HandGestureRecognizer();
    recognizer.update([makeHand({ id: 1 }), makeHand({ id: 2 })], VIEWPORT);
    recognizer.update([makeHand({ id: 1 })], VIEWPORT);
    expect(recognizer.update([makeHand({ id: 1 }), makeHand({ id: 2 })], VIEWPORT).commands).toHaveLength(0);
  });
});

describe('options', () => {
  it('keeps a sane default set', () => {
    expect(DEFAULT_GESTURE_OPTIONS.swipeSpeed).toBeGreaterThan(0);
    expect(DEFAULT_GESTURE_OPTIONS.cooldown).toBeGreaterThan(0);
  });

  it('can be reconfigured and reset', () => {
    const recognizer = new HandGestureRecognizer();
    recognizer.configure({ swipeSpeed: 99 });
    const frames = [0, 1, 2, 3].map((step) => [makeHand({ tip: { x: 200 + step * 200, y: 400 } })]);
    expect(collect(recognizer, frames)).toHaveLength(0);
    recognizer.reset();
    expect(recognizer.update([makeHand()], VIEWPORT).commands).toHaveLength(0);
  });
});
