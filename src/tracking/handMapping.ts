import {
  calculateCameraPresentation,
  projectCameraPoint,
  type CameraDimensions,
  type CameraFit,
  type NormalizedPoint,
  type ViewportPoint,
} from '../core/cameraPresentation';

export type { CameraDimensions, CameraFit, NormalizedPoint, ViewportPoint } from '../core/cameraPresentation';

/** Maps through the oriented camera presentation and mirrors the source horizontally. */
export function mapCameraLandmarkToViewport(
  point: NormalizedPoint,
  camera: CameraDimensions,
  viewport: CameraDimensions,
  fit: CameraFit = 'cover',
  screenAngle = 0,
  mirror = true,
): ViewportPoint | null {
  const presentation = calculateCameraPresentation(camera, viewport, fit, screenAngle);
  return presentation ? projectCameraPoint(point, presentation, mirror) : null;
}

/** Enters at enterDistance and remains pinching until releaseDistance is reached. */
export function applyPinchHysteresis(
  distance: number | null,
  wasPinching: boolean,
  enterDistance: number,
  releaseDistance: number,
): boolean {
  if (distance === null || !Number.isFinite(distance) || distance < 0
    || !Number.isFinite(enterDistance) || enterDistance < 0
    || !Number.isFinite(releaseDistance) || releaseDistance < enterDistance) return false;

  return wasPinching ? distance < releaseDistance : distance <= enterDistance;
}

function isPositiveFinite(value: number | null): value is number {
  return value !== null && Number.isFinite(value) && value > 0;
}

/** Returns a neutral ratio for invalid measurements or ranges, otherwise clamps current/start. */
export function pinchResizeRatio(
  currentDistance: number | null,
  startDistance: number | null,
  minRatio: number,
  maxRatio: number,
): number {
  if (!isPositiveFinite(currentDistance) || !isPositiveFinite(startDistance)
    || !Number.isFinite(minRatio) || !Number.isFinite(maxRatio)
    || minRatio <= 0 || maxRatio < minRatio) return 1;

  return Math.min(maxRatio, Math.max(minRatio, currentDistance / startDistance));
}
