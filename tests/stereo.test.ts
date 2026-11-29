import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Raycaster, Vector2 } from 'three';
import { viewportPointToNdc } from '../src/core/cameraPresentation';
import { CARDBOARD_PROFILE, eyeCameraPositions, undoLensDistortion } from '../src/spatial/stereo';

describe('stereo eye cameras', () => {
  it('creates distinct symmetric camera positions from IPD', () => {
    const [left, right] = eyeCameraPositions(CARDBOARD_PROFILE.ipdMillimeters);
    expect(left).toBeCloseTo(-0.03);
    expect(right).toBeCloseTo(0.03);
    expect(left).not.toBe(right);
  });

  it('handles invalid negative separation safely', () => {
    expect(eyeCameraPositions(-10)).toEqual([0, 0]);
  });

  it('maps tracked left-eye pixels to an undistorted left-camera ray', () => {
    const eyeWidth = 390;
    const height = 844;
    const camera = new PerspectiveCamera(70, eyeWidth / height, 0.05, 100);
    camera.position.set(eyeCameraPositions(64)[0], 0, 0);
    camera.updateMatrixWorld();
    const point = viewportPointToNdc({ x: eyeWidth * 0.75, y: height * 0.25 }, { width: eyeWidth, height });
    expect(point).toEqual({ x: 0.5, y: 0.5 });
    if (!point) return;
    const raycaster = new Raycaster();
    raycaster.setFromCamera(new Vector2(point.x, point.y), camera);
    expect(raycaster.ray.origin.x).toBeCloseTo(-0.032);
    expect(raycaster.ray.direction.x).toBeGreaterThan(0);
    expect(raycaster.ray.direction.y).toBeGreaterThan(0);
  });

  it('rejects invalid viewport coordinates before creating a hand ray', () => {
    expect(viewportPointToNdc({ x: 10, y: Number.NaN }, { width: 390, height: 844 })).toBeNull();
    expect(viewportPointToNdc({ x: 10, y: 10 }, { width: 0, height: 844 })).toBeNull();
  });

  it('uses the Google Cardboard v1 lens profile', () => {
    expect(CARDBOARD_PROFILE.ipdMillimeters).toBe(60);
    expect(CARDBOARD_PROFILE.distortion).toBeCloseTo(0.441);
    expect(CARDBOARD_PROFILE.distortion * CARDBOARD_PROFILE.quarticRatio).toBeCloseTo(0.156);
  });

  it('inverts lens distortion for centered and off-center pointer rays', () => {
    for (const distortion of [0, 0.08, CARDBOARD_PROFILE.distortion, 0.6]) {
      for (const [u, v] of [[0.5, 0.5], [0.7, 0.35], [0.2, 0.8], [0.99, 0.99]]) {
        const px = u * 2 - 1;
        const py = v * 2 - 1;
        const radius = px * px + py * py;
        const scale = 1 + distortion * radius + distortion * CARDBOARD_PROFILE.quarticRatio * radius * radius;
        const distorted = { u: (px * scale * 0.5) + 0.5, v: (py * scale * 0.5) + 0.5 };
        const corrected = undoLensDistortion(distorted.u, distorted.v, distortion);
        expect(corrected.u).toBeCloseTo(u, 4);
        expect(corrected.v).toBeCloseTo(v, 4);
      }
    }
  });
});
