import { calculateCameraPresentation, normalizeSourceAngle, type CameraDimensions, type CameraFit } from './cameraPresentation';

export interface CameraFrame extends CameraDimensions {
  canvas: HTMLCanvasElement;
  context: CanvasRenderingContext2D;
}

export function drawCameraFrame(
  context: CanvasRenderingContext2D,
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  x: number,
  y: number,
  width: number,
  height: number,
  fit: CameraFit = 'contain',
  sourceAngle = 0,
  mirror = false,
): void {
  const presentation = calculateCameraPresentation(
    { width: sourceWidth, height: sourceHeight },
    { width, height },
    fit,
    sourceAngle,
  );
  if (!presentation) return;
  const drawWidth = sourceWidth * presentation.scale;
  const drawHeight = sourceHeight * presentation.scale;
  context.save();
  context.translate(x + width / 2, y + height / 2);
  if (mirror) context.scale(-1, 1);
  context.rotate(-presentation.angle);
  context.drawImage(source, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);
  context.restore();
}

export class RotatedVideoFrame {
  private frame: CameraFrame | null = null;
  private key = '';

  get(video: HTMLVideoElement, sourceAngle: number): CameraFrame | null {
    const width = video.videoWidth;
    const height = video.videoHeight;
    if (!width || !height) return null;
    sourceAngle = normalizeSourceAngle(sourceAngle);
    const quarterTurn = sourceAngle === 90 || sourceAngle === 270;
    const frameWidth = quarterTurn ? height : width;
    const frameHeight = quarterTurn ? width : height;
    const key = `${video.currentTime}:${width}x${height}:${sourceAngle}`;
    if (!this.frame || this.key !== key || this.frame.canvas.width !== frameWidth || this.frame.canvas.height !== frameHeight) {
      const canvas = this.frame?.canvas ?? document.createElement('canvas');
      canvas.width = frameWidth;
      canvas.height = frameHeight;
      const context = this.frame?.context ?? canvas.getContext('2d', { willReadFrequently: true });
      if (!context) return null;
      context.clearRect(0, 0, frameWidth, frameHeight);
      drawCameraFrame(context, video, width, height, 0, 0, frameWidth, frameHeight, 'contain', sourceAngle);
      this.frame = { canvas, context, width: frameWidth, height: frameHeight };
      this.key = key;
    }
    return this.frame;
  }
}
