import { beforeEach, describe, expect, it, vi } from 'vitest';
import { actionAt, beginCanvasActionCapture, capturedCanvasActions, drawButton, isTapEvent, registerCanvasAction } from '../src/applications/ui';
import { uiSound } from '../src/core/uiSound';

function canvasContext(): CanvasRenderingContext2D {
  return {
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    arcTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    fillRect: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn(() => ({ width: 40 })),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
  } as unknown as CanvasRenderingContext2D;
}

describe('canvas controls', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('consumes disabled presses without executing or playing a sound', () => {
    const play = vi.spyOn(uiSound, 'play').mockReturnValue(false);
    const action = vi.fn();
    const control = drawButton(canvasContext(), 10, 20, 100, 40, 'Disabled', action, false, '#75e7ff', false);

    expect(actionAt([control], 30, 30)).toBe(true);
    expect(action).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
  });

  it('accepts only pointer release and click activation events', () => {
    expect(isTapEvent({ type: 'pointerup' } as PointerEvent)).toBe(true);
    expect(isTapEvent({ type: 'click' } as MouseEvent)).toBe(true);
    expect(isTapEvent({ type: 'pointerdown' } as PointerEvent)).toBe(false);
    expect(isTapEvent({ type: 'pointermove' } as PointerEvent)).toBe(false);
  });

  it('executes enabled presses once and ignores misses', () => {
    const play = vi.spyOn(uiSound, 'play').mockReturnValue(true);
    const action = vi.fn();
    const control = drawButton(canvasContext(), 10, 20, 100, 40, 'Enabled', action);

    expect(actionAt([control], 200, 200)).toBe(false);
    expect(actionAt([control], 30, 30)).toBe(true);
    expect(action).toHaveBeenCalledOnce();
    expect(play).toHaveBeenCalledWith('tap');
  });

  it('activates the topmost painted control when hitboxes overlap', () => {
    vi.spyOn(uiSound, 'play').mockReturnValue(true);
    const lower = vi.fn();
    const upper = vi.fn();
    const controls = [
      drawButton(canvasContext(), 10, 20, 100, 40, 'Lower', lower),
      drawButton(canvasContext(), 30, 30, 100, 40, 'Upper', upper),
    ];

    expect(actionAt(controls, 50, 50)).toBe(true);
    expect(lower).not.toHaveBeenCalled();
    expect(upper).toHaveBeenCalledOnce();
  });

  it('captures painted controls with accessible state and resets each frame', () => {
    const context = canvasContext();
    beginCanvasActionCapture(context);
    const action = vi.fn();
    drawButton(context, 4, 8, 120, 44, 'Visible label', action, true, '#75e7ff', true);

    expect(capturedCanvasActions(context)).toEqual([
      expect.objectContaining({ x: 4, y: 8, width: 120, height: 44, action, enabled: true, label: 'Visible label', pressed: true }),
    ]);
    beginCanvasActionCapture(context);
    expect(capturedCanvasActions(context)).toEqual([]);
  });

  it('captures custom hit regions without painting them', () => {
    const context = canvasContext();
    beginCanvasActionCapture(context);
    const action = vi.fn();
    registerCanvasAction(context, { x: 20, y: 14, width: 300, height: 43, action, enabled: true, label: 'Address' });

    expect(context.fillRect).not.toHaveBeenCalled();
    expect(capturedCanvasActions(context)).toEqual([
      expect.objectContaining({ x: 20, y: 14, width: 300, height: 43, action, enabled: true, label: 'Address' }),
    ]);
  });
});
