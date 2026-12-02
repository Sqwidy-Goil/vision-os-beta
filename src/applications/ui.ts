import { ellipsis, fillRoundedRect, roundedRect } from '../spatial/canvasUi';
import { uiSound } from '../core/uiSound';
import { calculateCameraPresentation, type CameraFit } from '../core/cameraPresentation';
import { drawCameraFrame } from '../core/cameraFrame';

export interface CanvasAction {
  x: number;
  y: number;
  width: number;
  height: number;
  action: () => void;
  enabled: boolean;
  label?: string;
  pressed?: boolean;
}

const capturedActions = new WeakMap<CanvasRenderingContext2D, CanvasAction[]>();

export function beginCanvasActionCapture(context: CanvasRenderingContext2D): void {
  capturedActions.set(context, []);
}

export function capturedCanvasActions(context: CanvasRenderingContext2D): CanvasAction[] {
  return capturedActions.get(context) ?? [];
}

export function registerCanvasAction(context: CanvasRenderingContext2D, action: CanvasAction): void {
  capturedActions.get(context)?.push(action);
}

export function drawButton(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  label: string,
  action: () => void,
  active = false,
  accent = '#75e7ff',
  enabled = true,
): CanvasAction {
  const radius = Math.min(16, height / 2);
  fillRoundedRect(context, x, y, width, height, radius, !enabled ? 'rgba(255,255,255,0.025)' : active ? accent : 'rgba(225,235,255,0.09)');
  roundedRect(context, x, y, width, height, radius);
  context.strokeStyle = !enabled ? 'rgba(255,255,255,0.04)' : active ? accent : 'rgba(225,235,255,0.13)';
  context.lineWidth = 1;
  context.stroke();
  context.fillStyle = !enabled ? '#7f8999' : active ? '#122035' : '#edf2fb';
  context.font = `600 ${height >= 42 ? 16 : 13}px -apple-system, BlinkMacSystemFont, sans-serif`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(ellipsis(context, label, width - 16), x + width / 2, y + height / 2);
  context.textAlign = 'left';
  context.textBaseline = 'alphabetic';
  const control = { x, y, width, height, action, enabled, label, pressed: active };
  registerCanvasAction(context, control);
  return control;
}

export function isTapEvent(event: PointerEvent | MouseEvent): boolean {
  return event.type === 'pointerup' || event.type === 'click';
}

export function actionAt(actions: CanvasAction[], x: number, y: number): boolean {
  for (let index = actions.length - 1; index >= 0; index -= 1) {
    const action = actions[index];
    if (x < action.x || x > action.x + action.width || y < action.y || y > action.y + action.height) continue;
    if (!action.enabled) return true;
    uiSound.play('tap');
    action.action();
    return true;
  }
  return false;
}

export function videoCoverTransform(video: HTMLVideoElement, x: number, y: number, width: number, height: number, fit: CameraFit = 'cover', sourceAngle = 0): { scale: number; offsetX: number; offsetY: number; sourceWidth: number; sourceHeight: number; angle: number } {
  const sourceWidth = video.videoWidth || 1;
  const sourceHeight = video.videoHeight || 1;
  const presentation = calculateCameraPresentation({ width: sourceWidth, height: sourceHeight }, { width, height }, fit, sourceAngle)!;
  return {
    scale: presentation.scale,
    offsetX: x + presentation.offsetX,
    offsetY: y + presentation.offsetY,
    sourceWidth,
    sourceHeight,
    angle: presentation.angle,
  };
}

function drawVideo(context: CanvasRenderingContext2D, video: HTMLVideoElement, x: number, y: number, width: number, height: number, fit: CameraFit, mirror: boolean, sourceAngle: number, rounded: boolean): void {
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
  context.save();
  if (rounded) roundedRect(context, x, y, width, height, 15);
  else context.rect(x, y, width, height);
  context.clip();
  drawCameraFrame(context, video, video.videoWidth || 1, video.videoHeight || 1, x, y, width, height, fit, sourceAngle, mirror);
  context.restore();
}

export function drawVideoCover(context: CanvasRenderingContext2D, video: HTMLVideoElement, x: number, y: number, width: number, height: number): void {
  drawVideo(context, video, x, y, width, height, 'cover', false, 0, true);
}

export function drawVideoContain(context: CanvasRenderingContext2D, video: HTMLVideoElement, x: number, y: number, width: number, height: number, sourceAngle = 0): void {
  drawVideo(context, video, x, y, width, height, 'contain', false, sourceAngle, false);
}

export function drawImageCover(context: CanvasRenderingContext2D, image: HTMLImageElement, x: number, y: number, width: number, height: number): void {
  const sourceWidth = image.naturalWidth || 1;
  const sourceHeight = image.naturalHeight || 1;
  const scale = Math.max(width / sourceWidth, height / sourceHeight);
  const drawWidth = sourceWidth * scale;
  const drawHeight = sourceHeight * scale;
  context.save();
  roundedRect(context, x, y, width, height, 13);
  context.clip();
  context.drawImage(image, x + (width - drawWidth) / 2, y + (height - drawHeight) / 2, drawWidth, drawHeight);
  context.restore();
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds)) return '0:00';
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${Math.floor(seconds % 60).toString().padStart(2, '0')}`;
}
