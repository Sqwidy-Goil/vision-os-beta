export interface CameraDimensions {
  width: number;
  height: number;
}

export interface NormalizedPoint {
  x: number;
  y: number;
}

export interface ViewportPoint {
  x: number;
  y: number;
}

export type CameraFit = 'cover' | 'contain';

export interface CameraPresentation {
  angle: number;
  sourceAngle: number;
  scale: number;
  renderedWidth: number;
  renderedHeight: number;
  offsetX: number;
  offsetY: number;
}

export function normalizeSourceAngle(angle: number): number {
  if (!Number.isFinite(angle)) return 0;
  return ((angle % 360) + 360) % 360;
}

export function normalizeScreenAngle(angle: number): number {
  if (!Number.isFinite(angle)) return 0;
  return ((angle % 360) + 360) % 360;
}

export function currentScreenAngle(): number {
  const orientationAngle = globalThis.screen?.orientation?.angle;
  if (typeof orientationAngle === 'number' && Number.isFinite(orientationAngle)) return normalizeScreenAngle(orientationAngle);
  const legacyAngle = (globalThis as typeof globalThis & { orientation?: number }).orientation;
  if (typeof legacyAngle === 'number' && Number.isFinite(legacyAngle)) return normalizeScreenAngle(legacyAngle);
  const orientationType = globalThis.screen?.orientation?.type;
  if (orientationType === 'landscape-primary') return 90;
  if (orientationType === 'landscape-secondary') return 270;
  return 0;
}

export function orientCameraDimensions(camera: CameraDimensions, sourceAngle = 0): CameraDimensions {
  const normalizedAngle = normalizeSourceAngle(sourceAngle);
  const quarterTurn = normalizedAngle === 90 || normalizedAngle === 270;
  return quarterTurn
    ? { width: camera.height, height: camera.width }
    : { width: camera.width, height: camera.height };
}

export function viewportPointToNdc(point: ViewportPoint, viewport: CameraDimensions): ViewportPoint | null {
  if (![point.x, point.y, viewport.width, viewport.height].every((value) => Number.isFinite(value))
    || viewport.width <= 0 || viewport.height <= 0) return null;
  return {
    x: point.x / viewport.width * 2 - 1,
    y: -(point.y / viewport.height) * 2 + 1,
  };
}

export function calculateCameraPresentation(
  camera: CameraDimensions,
  viewport: CameraDimensions,
  fit: CameraFit = 'cover',
  sourceAngle = 0,
): CameraPresentation | null {
  if (![camera.width, camera.height, viewport.width, viewport.height].every((value) => Number.isFinite(value) && value > 0)) return null;
  const normalizedAngle = normalizeSourceAngle(sourceAngle);
  const angle = normalizedAngle * Math.PI / 180;
  const cosine = normalizedAngle === 0 ? 1 : Math.cos(angle);
  const sine = normalizedAngle === 0 ? 0 : Math.sin(angle);
  const orientedWidth = Math.abs(cosine) * camera.width + Math.abs(sine) * camera.height;
  const orientedHeight = Math.abs(sine) * camera.width + Math.abs(cosine) * camera.height;
  const scale = fit === 'contain'
    ? Math.min(viewport.width / orientedWidth, viewport.height / orientedHeight)
    : Math.max(viewport.width / orientedWidth, viewport.height / orientedHeight);
  const renderedWidth = orientedWidth * scale;
  const renderedHeight = orientedHeight * scale;
  return {
    angle,
    sourceAngle: normalizedAngle,
    scale,
    renderedWidth,
    renderedHeight,
    offsetX: (viewport.width - renderedWidth) / 2,
    offsetY: (viewport.height - renderedHeight) / 2,
  };
}

export function projectCameraPoint(
  point: NormalizedPoint,
  presentation: CameraPresentation,
  mirror = true,
): ViewportPoint | null {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  const cosine = Math.cos(presentation.angle);
  const sine = Math.sin(presentation.angle);
  const centeredX = point.x - 0.5;
  const centeredY = point.y - 0.5;
  const orientedX = presentation.sourceAngle === 0 ? point.x : cosine * centeredX + sine * centeredY + 0.5;
  const orientedY = presentation.sourceAngle === 0 ? point.y : -sine * centeredX + cosine * centeredY + 0.5;
  const mapped = {
    x: (mirror ? 1 - orientedX : orientedX) * presentation.renderedWidth + presentation.offsetX,
    y: orientedY * presentation.renderedHeight + presentation.offsetY,
  };
  return Number.isFinite(mapped.x) && Number.isFinite(mapped.y) ? mapped : null;
}
