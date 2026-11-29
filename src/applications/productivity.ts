import type { ApplicationContext, ApplicationInstance } from '../types';
import { ellipsis, fillRoundedRect, roundedRect } from '../spatial/canvasUi';
import { uiSound } from '../core/uiSound';
import { actionAt, drawButton, isTapEvent, type CanvasAction } from './ui';

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const CALCULATOR_KEYS = [
  ['AC', '⌫', '%', '÷'],
  ['7', '8', '9', '×'],
  ['4', '5', '6', '−'],
  ['1', '2', '3', '+'],
  ['±', '0', '.', '='],
] as const;

const CALCULATOR_OPERATORS = new Set(['+', '−', '×', '÷']);
const MAX_CALCULATOR_LENGTH = 160;

class ExpressionParser {
  private index = 0;

  constructor(private readonly source: string) {}

  parse(): number {
    const value = this.expression();
    this.whitespace();
    if (this.index !== this.source.length) throw new Error('Check the expression.');
    if (!Number.isFinite(value)) throw new Error('The result is not finite.');
    return value;
  }

  private expression(): number {
    let value = this.term();
    while (true) {
      this.whitespace();
      if (this.source[this.index] === '+') {
        this.index += 1;
        value += this.term();
      } else if (this.source[this.index] === '-') {
        this.index += 1;
        value -= this.term();
      } else return value;
    }
  }

  private term(): number {
    let value = this.unary();
    while (true) {
      this.whitespace();
      if (this.source[this.index] === '*') {
        this.index += 1;
        value *= this.unary();
      } else if (this.source[this.index] === '/') {
        this.index += 1;
        const divisor = this.unary();
        if (divisor === 0) throw new Error('Cannot divide by zero.');
        value /= divisor;
      } else return value;
    }
  }

  private unary(): number {
    this.whitespace();
    if (this.source[this.index] === '+') {
      this.index += 1;
      return this.unary();
    }
    if (this.source[this.index] === '-') {
      this.index += 1;
      return -this.unary();
    }
    return this.postfix();
  }

  private postfix(): number {
    let value = this.primary();
    this.whitespace();
    while (this.source[this.index] === '%') {
      this.index += 1;
      value /= 100;
      this.whitespace();
    }
    return value;
  }

  private primary(): number {
    this.whitespace();
    if (this.source[this.index] === '(') {
      this.index += 1;
      const value = this.expression();
      this.whitespace();
      if (this.source[this.index] !== ')') throw new Error('Missing closing parenthesis.');
      this.index += 1;
      return value;
    }
    const match = /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/i.exec(this.source.slice(this.index));
    if (!match) throw new Error('Enter a valid calculation.');
    this.index += match[0].length;
    const value = Number(match[0]);
    if (!Number.isFinite(value)) throw new Error('The number is too large.');
    return value;
  }

  private whitespace(): void {
    while (/\s/.test(this.source[this.index] ?? '')) this.index += 1;
  }
}

export function evaluateCalculatorExpression(value: string): number {
  const normalized = value.trim().replaceAll('×', '*').replaceAll('÷', '/').replaceAll('−', '-');
  if (!normalized) return 0;
  if (normalized.length > MAX_CALCULATOR_LENGTH * 2) throw new Error('The expression is too long.');
  return new ExpressionParser(normalized).parse();
}

export function formatCalculatorValue(value: number): string {
  if (!Number.isFinite(value)) throw new Error('The result is not finite.');
  if (Object.is(value, -0) || value === 0) return '0';
  const absolute = Math.abs(value);
  if (absolute >= 1e12 || absolute < 1e-9) return value.toExponential(8).replace(/\.?0+e/, 'e');
  return String(Number(value.toPrecision(12)));
}

export function calculatorLayout(width: number, height: number): Rect[] {
  const displayHeight = Math.max(88, Math.min(124, height * 0.3));
  const top = displayHeight + 30;
  const gap = width < 420 ? 6 : 9;
  const availableHeight = Math.max(5 * 30 + 4 * gap, height - top - 14);
  const buttonHeight = Math.min(70, (availableHeight - 4 * gap) / 5);
  const buttonWidth = (width - 32 - 3 * gap) / 4;
  return CALCULATOR_KEYS.flatMap((row, rowIndex) => row.map((_, columnIndex) => ({
    x: 16 + columnIndex * (buttonWidth + gap),
    y: top + rowIndex * (buttonHeight + gap),
    width: buttonWidth,
    height: buttonHeight,
  })));
}

function appendCalculatorInput(expression: string, key: string): string {
  if (expression.length >= MAX_CALCULATOR_LENGTH) return expression;
  if (key === '.') {
    const current = /(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.exec(expression)?.[0] ?? '';
    if (current.includes('.') || /e/i.test(current) || expression.endsWith('%')) return expression;
    if (!current) return `${expression}0.`;
  }
  if (/^\d$/.test(key) && /(?:^|[+\-−×÷(])0$/.test(expression)) return `${expression.slice(0, -1)}${key}`;
  return `${expression}${key}`;
}

export function createCalculatorApp(context: ApplicationContext): ApplicationInstance {
  const actions: CanvasAction[] = [];
  let expression = '';
  let result = '0';
  let error = '';
  let justEvaluated = false;
  let history: Array<{ expression: string; result: string }> = [];

  const clear = (): void => {
    expression = '';
    result = '0';
    error = '';
    justEvaluated = false;
  };

  const applyKey = (key: string): void => {
    error = '';
    if (key === 'AC') {
      clear();
      return;
    }
    if (key === '⌫') {
      if (justEvaluated) clear();
      else expression = expression.slice(0, -1);
      return;
    }
    if (key === '=') {
      if (!expression.trim()) return;
      try {
        const value = evaluateCalculatorExpression(expression);
        result = formatCalculatorValue(value);
        history = [{ expression, result }, ...history].slice(0, 8);
        justEvaluated = true;
      } catch (cause) {
        error = cause instanceof Error ? cause.message : 'The calculation is invalid.';
        result = '—';
      }
      return;
    }
    if (key === '±') {
      const value = justEvaluated ? result : expression;
      if (!value || value === '-') expression = '-';
      else if (value.startsWith('-(') && value.endsWith(')')) expression = value.slice(2, -1);
      else expression = `-(${value})`;
      justEvaluated = false;
      result = '0';
      return;
    }
    if (justEvaluated) {
      if (CALCULATOR_OPERATORS.has(key) || key === '%') expression = result;
      else clear();
    }
    if (CALCULATOR_OPERATORS.has(key)) {
      if (!expression && key !== '−') return;
      if (/[+\-−×÷]$/.test(expression)) expression = expression.slice(0, -1);
      expression = appendCalculatorInput(expression, key);
      result = '0';
      return;
    }
    if (key === '%') {
      if (expression && !/[+\-−×÷(]$/.test(expression) && !expression.endsWith('%')) expression = appendCalculatorInput(expression, key);
      return;
    }
    expression = appendCalculatorInput(expression, key);
  };

  const press = (key: string): void => {
    applyKey(key);
    context.window.requestRender();
  };

  return {
    render: (ctx, width, height) => {
      actions.length = 0;
      const layout = calculatorLayout(width, height);
      const displayHeight = Math.max(88, Math.min(124, height * 0.3));
      fillRoundedRect(ctx, 16, 14, width - 32, displayHeight, 18, 'rgba(117,231,255,.055)');
      roundedRect(ctx, 16, 14, width - 32, displayHeight, 18);
      ctx.strokeStyle = 'rgba(117,231,255,.17)';
      ctx.stroke();
      ctx.fillStyle = '#9aacc4';
      ctx.font = '600 10px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText('PRIVATE CALCULATOR  •  % MEANS ÷100', 32, 38);
      ctx.textAlign = 'right';
      ctx.fillStyle = error ? '#ffb3bc' : '#eaf6ff';
      ctx.font = '650 15px ui-monospace, SFMono-Regular, Menlo, monospace';
      const expressionY = 14 + displayHeight * 0.55;
      ctx.fillText(ellipsis(ctx, expression || '0', width - 64), width - 32, expressionY, width - 64);
      ctx.fillStyle = error ? '#ffb3bc' : '#75e7ff';
      ctx.font = '700 32px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText(ellipsis(ctx, error || result, width - 64), width - 32, 14 + displayHeight - 16, width - 64);
      ctx.textAlign = 'left';
      if (history.length && displayHeight >= 110) {
        ctx.fillStyle = 'rgba(154,172,196,.72)';
        ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText(ellipsis(ctx, history[0].expression, width * 0.42), 32, 60, width * 0.42);
        ctx.textAlign = 'right';
        ctx.fillText(`= ${history[0].result}`, width * 0.5, 60, width * 0.42);
        ctx.textAlign = 'left';
      }
      CALCULATOR_KEYS.flat().forEach((key, index) => {
        const rect = layout[index];
        const destructive = key === 'AC' || key === '⌫';
        const operator = CALCULATOR_OPERATORS.has(key) || key === '%';
        actions.push(drawButton(ctx, rect.x, rect.y, rect.width, rect.height, key, () => press(key), key === '=', destructive ? '#ff9db0' : operator ? '#75e7ff' : '#b694ff'));
      });
    },
    pointer: (x, y, event) => isTapEvent(event) && actionAt(actions, x, y),
    serialize: () => ({ expression, result, history }),
    restore: (value) => {
      if (!value || typeof value !== 'object') return;
      const candidate = value as Record<string, unknown>;
      expression = typeof candidate.expression === 'string' ? candidate.expression.slice(0, MAX_CALCULATOR_LENGTH) : '';
      result = typeof candidate.result === 'string' ? candidate.result.slice(0, 64) : '0';
      history = Array.isArray(candidate.history)
        ? candidate.history.flatMap((entry) => {
          if (!entry || typeof entry !== 'object') return [];
          const saved = entry as Record<string, unknown>;
          return typeof saved.expression === 'string' && typeof saved.result === 'string'
            ? [{ expression: saved.expression.slice(0, MAX_CALCULATOR_LENGTH), result: saved.result.slice(0, 64) }]
            : [];
        }).slice(0, 8)
        : [];
    },
  };
}

type ClockMode = 'clock' | 'stopwatch' | 'timer';

export interface ClockLayout {
  tabs: Rect[];
  display: Rect;
  presets: Rect[];
  controls: Rect[];
}

export function clockLayout(width: number, height: number, mode: ClockMode): ClockLayout {
  const gap = width < 420 ? 6 : 9;
  const tabWidth = (width - 32 - gap * 2) / 3;
  const tabs = ['clock', 'stopwatch', 'timer'].map((_, index) => ({
    x: 16 + index * (tabWidth + gap), y: 14, width: tabWidth, height: 38,
  }));
  const controlsY = height - 56;
  const presetsY = mode === 'timer' ? controlsY - 48 : controlsY;
  const displayHeight = Math.max(96, presetsY - 78);
  const display = { x: 16, y: 62, width: width - 32, height: displayHeight };
  const presetCount = mode === 'timer' ? 4 : 0;
  const presets = Array.from({ length: presetCount }, (_, index) => ({
    x: 16 + index * ((width - 32 - gap * 3) / 4 + gap),
    y: presetsY,
    width: (width - 32 - gap * 3) / 4,
    height: 38,
  }));
  const labels = mode === 'clock' ? 2 : mode === 'stopwatch' ? 3 : 2;
  const controls = Array.from({ length: labels }, (_, index) => ({
    x: 16 + index * ((width - 32 - gap * (labels - 1)) / labels + gap),
    y: controlsY,
    width: (width - 32 - gap * (labels - 1)) / labels,
    height: 42,
  }));
  return { tabs, display, presets, controls };
}

export function formatStopwatch(milliseconds: number): string {
  const total = Math.max(0, Math.floor(milliseconds));
  const hours = Math.floor(total / 3_600_000);
  const minutes = Math.floor(total / 60_000) % 60;
  const seconds = Math.floor(total / 1_000) % 60;
  const centiseconds = Math.floor(total / 10) % 100;
  const base = hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
    : `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  return `${base}.${String(centiseconds).padStart(2, '0')}`;
}

export function formatCountdown(milliseconds: number): string {
  const total = Math.max(0, Math.ceil(milliseconds / 1_000));
  const hours = Math.floor(total / 3_600);
  const minutes = Math.floor(total / 60) % 60;
  const seconds = total % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
    : `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function parseTimerMinutes(value: string): number {
  const minutes = Number(value.trim());
  if (!Number.isFinite(minutes) || minutes < 0.1 || minutes > 1_440) throw new Error('Enter a duration from 0.1 to 1,440 minutes.');
  return Math.round(minutes * 60_000);
}

function fittedText(ctx: CanvasRenderingContext2D, text: string, centerX: number, y: number, maxWidth: number, size: number): void {
  let fontSize = size;
  ctx.font = `650 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  while (fontSize > 18 && ctx.measureText(text).width > maxWidth) {
    fontSize -= 1;
    ctx.font = `650 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  }
  ctx.fillText(text, centerX, y, maxWidth);
}

export function createClockApp(context: ApplicationContext, options: { now?: () => number } = {}): ApplicationInstance {
  const actions: CanvasAction[] = [];
  const now = options.now ?? Date.now;
  let mode: ClockMode = 'clock';
  let use24Hour = true;
  let useUtc = false;
  let lastRender = 0;
  let interactionGeneration = 0;
  let destroyed = false;
  let stopwatchElapsed = 0;
  let stopwatchStartedAt: number | null = null;
  let laps: number[] = [];
  let timerDuration = 5 * 60_000;
  let timerRemaining = timerDuration;
  let timerEndAt: number | null = null;
  let timerCompleted = false;
  let timerNotified = false;

  const stopwatchRunning = (): boolean => stopwatchStartedAt !== null;
  const timerRunning = (): boolean => timerEndAt !== null;
  const currentStopwatch = (): number => stopwatchElapsed + (stopwatchStartedAt === null ? 0 : Math.max(0, now() - stopwatchStartedAt));
  const currentTimer = (): number => timerEndAt === null ? timerRemaining : Math.max(0, timerEndAt - now());
  const requestRender = (): void => {
    if (!destroyed) context.window.requestRender();
  };
  const notifyTimerComplete = (): void => {
    if (destroyed || !timerCompleted || timerNotified) return;
    timerNotified = true;
    context.notify('Countdown finished.');
    uiSound.play('confirm');
  };

  const toggleStopwatch = (): void => {
    const timestamp = now();
    if (stopwatchStartedAt === null) stopwatchStartedAt = timestamp;
    else {
      stopwatchElapsed = Math.max(0, timestamp - stopwatchStartedAt);
      stopwatchStartedAt = null;
    }
    requestRender();
  };

  const resetStopwatch = (): void => {
    stopwatchElapsed = 0;
    stopwatchStartedAt = null;
    laps = [];
    requestRender();
  };

  const setTimerDuration = (duration: number): void => {
    timerDuration = Math.max(1_000, Math.min(86_400_000, duration));
    timerRemaining = timerDuration;
    timerEndAt = null;
    timerCompleted = false;
    timerNotified = false;
    requestRender();
  };

  const toggleTimer = (): void => {
    if (timerEndAt !== null) {
      timerRemaining = Math.max(0, timerEndAt - now());
      timerEndAt = null;
    } else {
      if (timerRemaining <= 0) timerRemaining = timerDuration;
      timerCompleted = false;
      timerNotified = false;
      timerEndAt = now() + timerRemaining;
    }
    requestRender();
  };

  const customTimer = (): void => {
    const generation = ++interactionGeneration;
    void context.requestText({
      title: 'Countdown duration',
      value: String(Math.round(timerDuration / 60_000)),
      placeholder: 'Minutes, for example 25',
      submitLabel: 'Set timer',
    }).then((value) => {
      if (value === null || destroyed || generation !== interactionGeneration) return;
      try {
        setTimerDuration(parseTimerMinutes(value));
      } catch (error) {
        context.notify(error instanceof Error ? error.message : 'Invalid timer duration.');
      }
    }).catch((error: unknown) => {
      if (!destroyed && generation === interactionGeneration) context.notify(error instanceof Error ? error.message : 'Timer entry is unavailable.');
    });
  };

  return {
    update: (_delta, time) => {
      if (destroyed) return;
      if (timerRunning() && currentTimer() <= 0) {
        timerRemaining = 0;
        timerEndAt = null;
        timerCompleted = true;
        notifyTimerComplete();
      }
      const interval = mode === 'clock' ? 250 : 100;
      if (time - lastRender >= interval) {
        lastRender = time;
        requestRender();
      }
    },
    render: (ctx, width, height) => {
      actions.length = 0;
      const layout = clockLayout(width, height, mode);
      const tabModes: ClockMode[] = ['clock', 'stopwatch', 'timer'];
      const tabLabels = ['Clock', 'Stopwatch', 'Timer'];
      layout.tabs.forEach((rect, index) => {
        actions.push(drawButton(ctx, rect.x, rect.y, rect.width, rect.height, tabLabels[index], () => {
          mode = tabModes[index];
          requestRender();
        }, mode === tabModes[index], '#78f0d0'));
      });

      const card = layout.display;
      fillRoundedRect(ctx, card.x, card.y, card.width, card.height, 20, 'rgba(120,240,208,.045)');
      roundedRect(ctx, card.x, card.y, card.width, card.height, 20);
      ctx.strokeStyle = 'rgba(120,240,208,.15)';
      ctx.stroke();
      ctx.textAlign = 'center';
      const centerX = width / 2;
      const timestamp = now();
      const date = new Date(timestamp);
      const timezone = useUtc ? 'UTC' : Intl.DateTimeFormat().resolvedOptions().timeZone;
      ctx.fillStyle = '#9aacc4';
      ctx.font = '600 10px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText(timezone.toUpperCase(), centerX, card.y + 28, card.width - 48);

      if (mode === 'clock') {
        const hour = useUtc ? date.getUTCHours() : date.getHours();
        const minute = useUtc ? date.getUTCMinutes() : date.getMinutes();
        const second = useUtc ? date.getUTCSeconds() : date.getSeconds();
        const displayHour = use24Hour ? String(hour).padStart(2, '0') : String(hour % 12 || 12);
        const suffix = use24Hour ? '' : hour >= 12 ? ' PM' : ' AM';
        ctx.fillStyle = '#dffbef';
        fittedText(ctx, `${displayHour}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}${suffix}`, centerX, card.y + card.height * 0.52, card.width - 48, 54);
        ctx.fillStyle = '#9aacc4';
        ctx.font = '13px -apple-system, BlinkMacSystemFont, sans-serif';
        const dateText = date.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', ...(useUtc ? { timeZone: 'UTC' } : {}) });
        ctx.fillText(ellipsis(ctx, dateText, card.width - 48), centerX, card.y + card.height * 0.52 + 38, card.width - 48);
      } else if (mode === 'stopwatch') {
        const elapsed = currentStopwatch();
        ctx.fillStyle = stopwatchRunning() ? '#78f0d0' : '#dffbef';
        fittedText(ctx, formatStopwatch(elapsed), centerX, card.y + card.height * 0.45, card.width - 48, 50);
        ctx.fillStyle = '#9aacc4';
        ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
        const recent = laps.slice(-3).reverse();
        if (recent.length) recent.forEach((lap, index) => ctx.fillText(`LAP ${laps.length - index}  ${formatStopwatch(lap)}`, centerX, card.y + card.height * 0.45 + 34 + index * 20, card.width - 48));
        else ctx.fillText('LAP TIMES APPEAR HERE', centerX, card.y + card.height * 0.45 + 38, card.width - 48);
      } else {
        const remaining = currentTimer();
        ctx.fillStyle = timerCompleted || (timerRunning() && remaining <= 0) ? '#ffd28a' : '#dffbef';
        fittedText(ctx, timerCompleted ? "TIME'S UP" : formatCountdown(remaining), centerX, card.y + card.height * 0.48, card.width - 48, 54);
        const progress = timerDuration > 0 ? 1 - remaining / timerDuration : 0;
        const barWidth = card.width - 48;
        fillRoundedRect(ctx, centerX - barWidth / 2, card.y + card.height * 0.48 + 30, barWidth, 6, 3, 'rgba(255,255,255,.08)');
        if (progress > 0) fillRoundedRect(ctx, centerX - barWidth / 2, card.y + card.height * 0.48 + 30, barWidth * Math.max(0, Math.min(1, progress)), 6, 3, '#78f0d0');
        ctx.fillStyle = '#9aacc4';
        ctx.font = '11px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillText('Uses the device clock. No background alarm is promised.', centerX, card.y + card.height - 22, card.width - 48);
      }
      ctx.textAlign = 'left';

      if (mode === 'timer') {
        const presets = [1, 5, 10, 25];
        layout.presets.forEach((rect, index) => {
          actions.push(drawButton(ctx, rect.x, rect.y, rect.width, rect.height, index === 3 ? 'Custom' : `${presets[index]} min`, () => {
            if (index === 3) customTimer();
            else setTimerDuration(presets[index] * 60_000);
          }, timerDuration === presets[index] * 60_000 && index < 3, '#78f0d0', !timerRunning()));
        });
      }

      if (mode === 'clock') {
        const [formatButton, timezoneButton] = layout.controls;
        actions.push(drawButton(ctx, formatButton.x, formatButton.y, formatButton.width, formatButton.height, use24Hour ? '24-hour' : '12-hour', () => { use24Hour = !use24Hour; requestRender(); }, use24Hour, '#78f0d0'));
        actions.push(drawButton(ctx, timezoneButton.x, timezoneButton.y, timezoneButton.width, timezoneButton.height, useUtc ? 'UTC' : 'Local time', () => { useUtc = !useUtc; requestRender(); }, useUtc, '#78f0d0'));
      } else if (mode === 'stopwatch') {
        const [primary, lap, reset] = layout.controls;
        actions.push(drawButton(ctx, primary.x, primary.y, primary.width, primary.height, stopwatchRunning() ? 'Pause' : 'Start', toggleStopwatch, stopwatchRunning(), '#78f0d0'));
        actions.push(drawButton(ctx, lap.x, lap.y, lap.width, lap.height, 'Lap', () => {
          if (stopwatchRunning()) laps = [...laps.slice(-19), currentStopwatch()];
          requestRender();
        }, false, '#75e7ff', stopwatchRunning()));
        actions.push(drawButton(ctx, reset.x, reset.y, reset.width, reset.height, 'Reset', resetStopwatch, false, '#ff9db0', currentStopwatch() > 0 || laps.length > 0));
      } else {
        const [primary, reset] = layout.controls;
        actions.push(drawButton(ctx, primary.x, primary.y, primary.width, primary.height, timerRunning() ? 'Pause' : timerCompleted ? 'Again' : 'Start', toggleTimer, timerRunning(), '#78f0d0'));
        actions.push(drawButton(ctx, reset.x, reset.y, reset.width, reset.height, 'Reset', () => setTimerDuration(timerDuration), false, '#ff9db0', timerRunning() || currentTimer() !== timerDuration));
      }
    },
    pointer: (x, y, event) => isTapEvent(event) && actionAt(actions, x, y),
    serialize: () => ({
      mode,
      stopwatchElapsed: currentStopwatch(),
      laps,
      timerDuration,
      timerRemaining: currentTimer(),
    }),
    restore: (value) => {
      if (!value || typeof value !== 'object') return;
      const candidate = value as Record<string, unknown>;
      mode = candidate.mode === 'stopwatch' || candidate.mode === 'timer' ? candidate.mode : 'clock';
      stopwatchStartedAt = null;
      stopwatchElapsed = typeof candidate.stopwatchElapsed === 'number' && Number.isFinite(candidate.stopwatchElapsed) ? Math.max(0, candidate.stopwatchElapsed) : 0;
      laps = Array.isArray(candidate.laps) ? candidate.laps.filter((entry): entry is number => typeof entry === 'number' && Number.isFinite(entry) && entry >= 0).slice(-20) : [];
      timerEndAt = null;
      timerDuration = typeof candidate.timerDuration === 'number' && Number.isFinite(candidate.timerDuration) ? Math.max(1_000, Math.min(86_400_000, candidate.timerDuration)) : 300_000;
      timerRemaining = typeof candidate.timerRemaining === 'number' && Number.isFinite(candidate.timerRemaining) ? Math.max(0, Math.min(timerDuration, candidate.timerRemaining)) : timerDuration;
      timerCompleted = timerRemaining <= 0;
      timerNotified = timerCompleted;
      requestRender();
    },
    destroy: () => {
      destroyed = true;
      interactionGeneration += 1;
      actions.length = 0;
    },
  };
}
