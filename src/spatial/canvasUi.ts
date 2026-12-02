import type { WindowHitRegion, WindowState } from '../types';
import { drawInterfaceIcon } from './interfaceIcons';

export const WINDOW_CHROME_HEIGHT = 92;
export const WINDOW_CONTROL_Y = WINDOW_CHROME_HEIGHT / 2;
export const WINDOW_CONTROL_ACTIONS = ['close', 'minimize', 'maximize', 'mode', 'rotate', 'roll', 'depth', 'anchor'] as const;
export const WINDOW_CONTROL_OFFSETS = [52, 140, 228, 316, 404, 492, 580, 668] as const;
export const WINDOW_CONTROL_HIT_RADIUS = 40;
const WINDOW_CONTROL_AREA_WIDTH = WINDOW_CONTROL_OFFSETS[WINDOW_CONTROL_OFFSETS.length - 1] + WINDOW_CONTROL_HIT_RADIUS;

export function roundedRect(context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number): void {
  const r = Math.min(radius, width / 2, height / 2);
  context.beginPath();
  context.moveTo(x + r, y);
  context.arcTo(x + width, y, x + width, y + height, r);
  context.arcTo(x + width, y + height, x, y + height, r);
  context.arcTo(x, y + height, x, y, r);
  context.arcTo(x, y, x + width, y, r);
  context.closePath();
}

export function fillRoundedRect(context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number, fill: string | CanvasGradient): void {
  roundedRect(context, x, y, width, height, radius);
  context.fillStyle = fill;
  context.fill();
}

export function drawWindowChrome(context: CanvasRenderingContext2D, width: number, height: number, state: WindowState, accent: string, transparency = 0.78, hoveredAction?: WindowHitRegion['action'], highlight = '#75e7ff'): void {
  const alpha = 0.96 - transparency * 0.22;
  const background = context.createLinearGradient(0, 0, width * 0.35, height);
  background.addColorStop(0, `rgba(37,42,51,${alpha})`);
  background.addColorStop(1, `rgba(20,23,30,${alpha})`);
  fillRoundedRect(context, 1, 1, width - 2, height - 2, 32, background);
  context.strokeStyle = 'rgba(231,239,255,0.2)';
  context.lineWidth = 2;
  roundedRect(context, 2, 2, width - 4, height - 4, 31);
  context.stroke();
  fillRoundedRect(context, 12, 10, width - 24, WINDOW_CHROME_HEIGHT - 20, 22, 'rgba(255,255,255,0.035)');
  if (hoveredAction === 'drag') fillRoundedRect(context, 12, 10, Math.max(0, width - WINDOW_CONTROL_AREA_WIDTH - 24), WINDOW_CHROME_HEIGHT - 20, 22, `${highlight}20`);
  context.fillStyle = 'rgba(232,239,255,0.08)';
  context.fillRect(24, WINDOW_CHROME_HEIGHT, width - 48, 1);

  fillRoundedRect(context, 24, 24, 44, 44, 14, `${accent}22`);
  drawInterfaceIcon(context, state.appId, 34, 34, 24, accent);
  const titleWidth = Math.max(40, width - WINDOW_CONTROL_AREA_WIDTH - 100);
  context.font = '600 22px -apple-system, BlinkMacSystemFont, sans-serif';
  context.fillStyle = '#f4f6fb';
  context.textBaseline = 'middle';
  context.textAlign = 'left';
  context.fillText(ellipsis(context, state.title, titleWidth), 84, 34);
  const modeLabel = state.pinned ? 'Pinned in space' : state.anchor ? 'Anchored' : state.mode === 'world' ? 'World locked' : state.mode === 'head' ? 'Follows your view' : 'Faces you';
  context.font = '500 13px -apple-system, BlinkMacSystemFont, sans-serif';
  context.fillStyle = '#b6c1d2';
  context.fillText(ellipsis(context, modeLabel, titleWidth), 84, 60);

  const labels = ['Close', 'Minimize', 'Expand', 'Mode', 'Rotate', 'Tilt', 'Depth', 'Anchor'];
  WINDOW_CONTROL_ACTIONS.forEach((action, index) => {
    const x = width - WINDOW_CONTROL_OFFSETS[index];
    const hovered = hoveredAction === action;
    const active = action === 'anchor' && state.anchor !== undefined;
    const color = hovered && action === 'close' ? '#ffb3bc' : active ? highlight : '#e7edf7';
    fillRoundedRect(context, x - 32, 14, 64, 64, 19, hovered ? `${color}26` : active ? `${highlight}18` : 'rgba(255,255,255,0.025)');
    if (hovered || active) {
      roundedRect(context, x - 32, 14, 64, 64, 19);
      context.strokeStyle = `${color}70`;
      context.lineWidth = 1.5;
      context.stroke();
    }
    drawInterfaceIcon(context, action, x - 12, 24, 24, color);
    context.textAlign = 'center';
    context.fillStyle = hovered || active ? color : '#aeb9ca';
    context.font = '500 11px -apple-system, BlinkMacSystemFont, sans-serif';
    context.fillText(labels[index], x, 65);
  });
  context.textAlign = 'left';
  fillRoundedRect(context, width - 29, height - 27, 16, 5, 2.5, hoveredAction === 'resize' ? highlight : 'rgba(220,231,247,0.45)');
  fillRoundedRect(context, width - 22, height - 18, 9, 4, 2, hoveredAction === 'resize' ? highlight : 'rgba(220,231,247,0.25)');
}

export function windowHitRegion(u: number, v: number, width: number, height: number): WindowHitRegion {
  const x = u * width;
  const y = (1 - v) * height;
  if (y <= WINDOW_CHROME_HEIGHT) {
    for (let index = 0; index < WINDOW_CONTROL_OFFSETS.length; index += 1) {
      const controlX = width - WINDOW_CONTROL_OFFSETS[index];
      if (Math.hypot(x - controlX, y - WINDOW_CONTROL_Y) <= WINDOW_CONTROL_HIT_RADIUS) {
        return { action: WINDOW_CONTROL_ACTIONS[index] };
      }
    }
    return { action: 'drag' };
  }
  if (x > width - 46 && y > height - 46) return { action: 'resize' };
  return { action: 'content', contentX: x, contentY: y - WINDOW_CHROME_HEIGHT };
}

export function ellipsis(context: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (context.measureText(text).width <= maxWidth) return text;
  let result = text;
  while (result.length > 1 && context.measureText(`${result}…`).width > maxWidth) result = result.slice(0, -1);
  return `${result}…`;
}

export function drawEmptyState(context: CanvasRenderingContext2D, width: number, height: number, title: string, detail: string, accent = '#75e7ff'): void {
  context.textAlign = 'center';
  context.fillStyle = accent;
  context.font = '600 12px -apple-system, BlinkMacSystemFont, sans-serif';
  context.fillText(title.toUpperCase(), width / 2, height / 2 - 20);
  context.fillStyle = '#9aacc4';
  context.font = '13px -apple-system, BlinkMacSystemFont, sans-serif';
  context.fillText(ellipsis(context, detail, width - 70), width / 2, height / 2 + 8, width - 70);
  context.textAlign = 'left';
}
