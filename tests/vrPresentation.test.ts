import { describe, expect, it, vi } from 'vitest';
import { Quaternion, Scene, Vector3, type WebGLRenderer } from 'three';
import { CAMERA_BACKGROUND_FRAGMENT } from '../src/spatial/scene';
import { STEREO_FRAGMENT_SHADER, StereoRenderer } from '../src/spatial/stereo';

describe('VR presentation shaders', () => {
  it('fills each eye with a centered cover crop instead of letterboxing the camera', () => {
    expect(CAMERA_BACKGROUND_FRAGMENT).toContain('max(viewportSize.x / orientedSize.x, viewportSize.y / orientedSize.y)');
    expect(CAMERA_BACKGROUND_FRAGMENT).toContain('vec2 offset = (viewportSize - renderedSize) * 0.5;');
    expect(CAMERA_BACKGROUND_FRAGMENT).toContain('cosine * centered.x + sine * centered.y');
    expect(CAMERA_BACKGROUND_FRAGMENT).not.toContain('min(viewportSize.x / orientedSize.x');
  });

  it('uses the same inverse radial mapping for displayed pixels and pointer rays', () => {
    expect(STEREO_FRAGMENT_SHADER).toContain('for (int iteration = 0; iteration < 6; iteration++)');
    expect(STEREO_FRAGMENT_SHADER).toContain('radius - value / derivative');
    expect(STEREO_FRAGMENT_SHADER).toContain('return (p / scale) * 0.5 + 0.5;');
    expect(STEREO_FRAGMENT_SHADER).not.toContain('p *= 1.0 + distortion');
  });

  it('renders the hand overlay monoscopically into both eyes', () => {
    const render = vi.fn();
    const renderer = {
      autoClear: true,
      setScissorTest: vi.fn(),
      setRenderTarget: vi.fn(),
      setViewport: vi.fn(),
      clear: vi.fn(),
      clearDepth: vi.fn(),
      render,
    } as unknown as WebGLRenderer;
    const stereo = new StereoRenderer(renderer);
    const scene = new Scene();
    const overlay = new Scene();
    const background = new Scene();

    stereo.render(scene, new Vector3(), new Quaternion(), background, overlay);

    const overlayCalls = render.mock.calls.filter(([renderedScene]) => renderedScene === overlay);
    expect(overlayCalls).toHaveLength(2);
    expect(overlayCalls[0][1]).toBe(stereo.leftCamera);
    expect(overlayCalls[1][1]).toBe(stereo.leftCamera);
    expect(render.mock.calls.filter(([renderedScene]) => renderedScene === scene).map(([, camera]) => camera)).toEqual([
      stereo.leftCamera,
      stereo.rightCamera,
    ]);
    stereo.dispose();
  });
});
