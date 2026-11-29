import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  calculatorLayout,
  clockLayout,
  createCalculatorApp,
  createClockApp,
  evaluateCalculatorExpression,
  formatCalculatorValue,
  formatCountdown,
  formatStopwatch,
  parseTimerMinutes,
} from '../src/applications/productivity';
import { getApplication } from '../src/applications/registry';
import { uiSound } from '../src/core/uiSound';
import type { ApplicationContext, ApplicationInstance } from '../src/types';

function canvasContext(): CanvasRenderingContext2D {
  return {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    arcTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 8 })),
  } as unknown as CanvasRenderingContext2D;
}

function appHarness() {
  const requestRender = vi.fn();
  const notify = vi.fn();
  const requestText = vi.fn().mockResolvedValue(null);
  const context = {
    window: { id: 'utility-test', requestRender },
    notify,
    requestText,
  } as unknown as ApplicationContext;
  return { context, requestRender, notify, requestText };
}

function click(app: ApplicationInstance, rect: { x: number; y: number; width: number; height: number }, type = 'pointerup'): boolean {
  return app.pointer?.(rect.x + rect.width / 2, rect.y + rect.height / 2, { type } as PointerEvent) ?? false;
}

function expectNoOverlap(rects: Array<{ x: number; y: number; width: number; height: number }>): void {
  rects.forEach((rect, index) => {
    expect(rect.width).toBeGreaterThan(0);
    expect(rect.height).toBeGreaterThan(0);
    rects.slice(index + 1).forEach((other) => {
      expect(rect.x < other.x + other.width && rect.x + rect.width > other.x
        && rect.y < other.y + other.height && rect.y + rect.height > other.y).toBe(false);
    });
  });
}

beforeEach(() => {
  vi.spyOn(uiSound, 'play').mockReturnValue(false);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('calculator expression engine', () => {
  it.each([
    ['2+3×4', 14],
    ['(2+3)×4', 20],
    ['−5 + +2', -3],
    ['50%', 0.5],
    ['200×10%', 20],
    ['.5+1.25', 1.75],
    ['1e3÷2', 500],
  ])('evaluates %s without eval', (expression, expected) => {
    expect(evaluateCalculatorExpression(expression)).toBe(expected);
  });

  it.each(['', '2+', '(2+3', '2**3', '4÷0', 'alert(1)', '2 3'])('rejects invalid or unsafe input %j', (expression) => {
    if (!expression) expect(evaluateCalculatorExpression(expression)).toBe(0);
    else expect(() => evaluateCalculatorExpression(expression)).toThrow();
  });

  it('formats zero, precision, and large or small results safely', () => {
    expect(formatCalculatorValue(-0)).toBe('0');
    expect(formatCalculatorValue(1 / 3)).toBe('0.333333333333');
    expect(formatCalculatorValue(1e13)).toBe('1e+13');
    expect(formatCalculatorValue(1e-10)).toBe('1e-10');
    expect(() => formatCalculatorValue(Number.POSITIVE_INFINITY)).toThrow();
  });
});

describe('calculator application', () => {
  it('registers as a stereo-safe standard application', () => {
    expect(getApplication('calculator')).toMatchObject({ name: 'Calculator', stereoSafe: true });
    expect(getApplication('clock')).toMatchObject({ name: 'Clock', stereoSafe: true });
  });

  it.each([320, 480, 800])('keeps every key inside width %i', (width) => {
    const layout = calculatorLayout(width, 420);
    expectNoOverlap(layout);
    layout.forEach((rect) => {
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.width).toBeLessThanOrEqual(width);
      expect(rect.y + rect.height).toBeLessThanOrEqual(420);
    });
  });

  it('calculates with button presses and ignores pointer movement', () => {
    const harness = appHarness();
    const app = createCalculatorApp(harness.context);
    const ctx = canvasContext();
    const layout = calculatorLayout(480, 420);
    app.render(ctx, 480, 420, 0);

    expect(click(app, layout[4], 'pointermove')).toBe(false);
    for (const index of [4, 15, 5, 19]) {
      click(app, layout[index]);
      app.render(ctx, 480, 420, 0);
    }

    expect(app.serialize?.()).toMatchObject({ expression: '7+8', result: '15' });
    expect(vi.mocked(ctx.fillText).mock.calls.some(([text]) => text === '15')).toBe(true);
  });

  it('reports division by zero and recovers with clear', () => {
    const harness = appHarness();
    const app = createCalculatorApp(harness.context);
    const ctx = canvasContext();
    const layout = calculatorLayout(480, 420);
    app.render(ctx, 480, 420, 0);
    for (const index of [8, 3, 17, 19]) {
      click(app, layout[index]);
      app.render(ctx, 480, 420, 0);
    }
    expect(vi.mocked(ctx.fillText).mock.calls.some(([text]) => text === 'Cannot divide by zero.')).toBe(true);
    click(app, layout[0]);
    app.render(ctx, 480, 420, 0);
    expect(app.serialize?.()).toMatchObject({ expression: '', result: '0' });
  });
});

describe('clock helpers and layout', () => {
  it('formats stopwatch and countdown values', () => {
    expect(formatStopwatch(0)).toBe('00:00.00');
    expect(formatStopwatch(65_432)).toBe('01:05.43');
    expect(formatStopwatch(3_725_432)).toBe('1:02:05.43');
    expect(formatCountdown(0)).toBe('00:00');
    expect(formatCountdown(65_001)).toBe('01:06');
    expect(formatCountdown(3_725_000)).toBe('1:02:05');
  });

  it('validates custom timer durations', () => {
    expect(parseTimerMinutes('0.5')).toBe(30_000);
    expect(parseTimerMinutes('1440')).toBe(86_400_000);
    expect(() => parseTimerMinutes('0')).toThrow();
    expect(() => parseTimerMinutes('1441')).toThrow();
    expect(() => parseTimerMinutes('later')).toThrow();
  });

  it.each([
    [320, 320, 'clock'],
    [320, 420, 'stopwatch'],
    [480, 420, 'timer'],
    [800, 640, 'timer'],
  ] as const)('keeps %s×%s %s controls separated', (width, height, mode) => {
    const layout = clockLayout(width, height, mode);
    expectNoOverlap([...layout.tabs, layout.display, ...layout.presets, ...layout.controls]);
    [...layout.tabs, layout.display, ...layout.presets, ...layout.controls].forEach((rect) => {
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.width).toBeLessThanOrEqual(width);
      expect(rect.y + rect.height).toBeLessThanOrEqual(height);
    });
  });
});

describe('clock application', () => {
  it('runs, laps, and pauses a stopwatch using elapsed device time', () => {
    let timestamp = 1_000_000;
    const harness = appHarness();
    const app = createClockApp(harness.context, { now: () => timestamp });
    const ctx = canvasContext();
    app.render(ctx, 480, 420, 0);
    click(app, clockLayout(480, 420, 'clock').tabs[1]);
    timestamp += 1_234;
    app.render(ctx, 480, 420, 0);
    const layout = clockLayout(480, 420, 'stopwatch');
    click(app, layout.controls[0]);
    timestamp += 2_500;
    app.render(ctx, 480, 420, 0);
    click(app, layout.controls[1]);
    click(app, layout.controls[0]);
    expect(app.serialize?.()).toMatchObject({ stopwatchElapsed: 2_500, laps: [2_500] });
  });

  it('completes a countdown once and can start it again', () => {
    let timestamp = 1_000_000;
    const harness = appHarness();
    const app = createClockApp(harness.context, { now: () => timestamp });
    const ctx = canvasContext();
    app.render(ctx, 480, 420, 0);
    click(app, clockLayout(480, 420, 'clock').tabs[2]);
    const layout = clockLayout(480, 420, 'timer');
    app.render(ctx, 480, 420, 0);
    click(app, layout.presets[0]);
    app.render(ctx, 480, 420, 0);
    click(app, layout.controls[0]);
    timestamp += 60_000;
    app.update?.(0, 1_000);
    app.update?.(0, 2_000);
    expect(harness.notify).toHaveBeenCalledOnce();
    expect(harness.notify).toHaveBeenCalledWith('Countdown finished.');
    expect(app.serialize?.()).toMatchObject({ timerRemaining: 0 });

    app.render(ctx, 480, 420, 0);
    expect(vi.mocked(ctx.fillText).mock.calls.some(([text]) => text === "TIME'S UP")).toBe(true);
    click(app, layout.controls[0]);
    expect(app.serialize?.()).toMatchObject({ timerRemaining: 60_000 });
  });

  it('surfaces invalid custom durations without changing the timer', async () => {
    const harness = appHarness();
    harness.requestText.mockResolvedValue('0');
    const app = createClockApp(harness.context);
    const ctx = canvasContext();
    app.render(ctx, 480, 420, 0);
    click(app, clockLayout(480, 420, 'clock').tabs[2]);
    const layout = clockLayout(480, 420, 'timer');
    app.render(ctx, 480, 420, 0);
    click(app, layout.presets[3]);
    await vi.waitFor(() => expect(harness.notify).toHaveBeenCalledWith('Enter a duration from 0.1 to 1,440 minutes.'));
    expect(app.serialize?.()).toMatchObject({ timerDuration: 300_000, timerRemaining: 300_000 });
  });
});
