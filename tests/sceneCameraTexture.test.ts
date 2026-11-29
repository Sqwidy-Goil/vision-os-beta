import { afterEach, describe, expect, it, vi } from 'vitest';
import { SpatialScene } from '../src/spatial/scene';
import type { EnvironmentId } from '../src/types';

interface CameraTextureScene {
  currentEnvironment: EnvironmentId;
  videoTexture: { needsUpdate: boolean } | null;
  ensureVideoTexture: () => { needsUpdate: boolean };
  updateCameraBackground: () => void;
  handleCameraFrame: () => void;
}

function cameraScene(environment: EnvironmentId) {
  const texture = { needsUpdate: false };
  const scene = Object.create(SpatialScene.prototype) as CameraTextureScene;
  const ensureVideoTexture = vi.fn(() => {
    scene.videoTexture = texture;
    return texture;
  });
  const updateCameraBackground = vi.fn();
  Object.assign(scene, {
    currentEnvironment: environment,
    videoTexture: null,
    ensureVideoTexture,
    updateCameraBackground,
  });
  return { scene, texture, ensureVideoTexture, updateCameraBackground };
}

afterEach(() => vi.unstubAllGlobals());

describe('camera environment texture updates', () => {
  it('does not create or upload a texture for a hidden panorama environment', () => {
    vi.stubGlobal('document', { visibilityState: 'visible' });
    const harness = cameraScene('venice');
    harness.scene.handleCameraFrame();
    expect(harness.ensureVideoTexture).not.toHaveBeenCalled();
    expect(harness.updateCameraBackground).not.toHaveBeenCalled();
  });

  it('does not upload camera frames while the document is hidden', () => {
    vi.stubGlobal('document', { visibilityState: 'hidden' });
    const harness = cameraScene('camera');
    harness.scene.handleCameraFrame();
    expect(harness.ensureVideoTexture).not.toHaveBeenCalled();
    expect(harness.updateCameraBackground).not.toHaveBeenCalled();
  });

  it('updates the visible camera environment without recreating its texture', () => {
    vi.stubGlobal('document', { visibilityState: 'visible' });
    const harness = cameraScene('camera');
    harness.scene.handleCameraFrame();
    harness.scene.handleCameraFrame();
    expect(harness.ensureVideoTexture).toHaveBeenCalledTimes(1);
    expect(harness.texture.needsUpdate).toBe(true);
    expect(harness.updateCameraBackground).toHaveBeenCalledTimes(2);
  });
});
