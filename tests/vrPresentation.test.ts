import { describe, expect, it, vi } from 'vitest';
import { Quaternion, Scene, Vector3, type WebGLRenderer } from 'three';
import { CAMERA_BACKGROUND_FRAGMENT } from '../src/spatial/scene';
import { CARDBOARD_PROFILE, STEREO_FRAGMENT_SHADER, StereoRenderer } from '../src/spatial/stereo';

describe('VR presentation shaders', () => {
  it('fills each eye with a centered cover crop instead of letterboxing the camera', () => {
    expect(CAMERA_BACKGROUND_FRAGMENT).toContain('max(viewportSize.x / orientedSize.x, viewportSize.y / orientedSize.y)');
    expect(CAMERA_BACKGROUND_FRAGMENT).toContain('vec2 offset = (viewportSize - renderedSize) * 0.5;');
    expect(CAMERA_BACKGROUND_FRAGMENT).toContain('cosine * centered.x + sine * centered.y');
    expect(CAMERA_BACKGROUND_FRAGMENT).not.toContain('min(viewportSize.x / orientedSize.x');
  });

  it('decodes camera sRGB once before the stereo output encode', () => {
    expect(CAMERA_BACKGROUND_FRAGMENT).toContain('sRGBTransferEOTF(texture2D(tVideo');
    expect(CAMERA_BACKGROUND_FRAGMENT).toContain('#include <colorspace_fragment>');
    expect(STEREO_FRAGMENT_SHADER).toContain('#include <tonemapping_fragment>');
    expect(STEREO_FRAGMENT_SHADER).toContain('#include <colorspace_fragment>');
  });

  it('uses the same inverse radial mapping for displayed pixels and pointer rays', () => {
    expect(STEREO_FRAGMENT_SHADER).toContain('for (int iteration = 0; iteration < 6; iteration++)');
    expect(STEREO_FRAGMENT_SHADER).toContain('radius - value / derivative');
    expect(STEREO_FRAGMENT_SHADER).toContain('return (p / scale) * 0.5 + 0.5;');
    expect(STEREO_FRAGMENT_SHADER).not.toContain('p *= 1.0 + distortion');
  });

  it('fades the stereo composite from black on VR entry', () => {
    const renderer = {
      autoClear: true,
      setScissorTest: vi.fn(),
      setRenderTarget: vi.fn(),
      setViewport: vi.fn(),
      clear: vi.fn(),
      clearDepth: vi.fn(),
      render: vi.fn(),
    } as unknown as WebGLRenderer;
    const stereo = new StereoRenderer(renderer);
    expect(stereo.fade).toBe(1);
    stereo.setFade(0);
    expect(stereo.fade).toBe(0);
    stereo.setFade(0.5);
    expect(stereo.fade).toBe(0.5);
    stereo.setFade(2);
    expect(stereo.fade).toBe(1);
    stereo.setFade(Number.NaN);
    expect(stereo.fade).toBe(1);
    expect(STEREO_FRAGMENT_SHADER).toContain('gl_FragColor.rgb *= fade;');
    stereo.dispose();
  });

  it('exposes one effective distortion value for shaders and ray picking', () => {
    const renderer = {
      autoClear: true,
      setScissorTest: vi.fn(),
      setRenderTarget: vi.fn(),
      setViewport: vi.fn(),
      clear: vi.fn(),
      clearDepth: vi.fn(),
      render: vi.fn(),
    } as unknown as WebGLRenderer;
    const stereo = new StereoRenderer(renderer);
    expect(stereo.effectiveDistortion).toBe(CARDBOARD_PROFILE.distortion);
    stereo.setSettings(60, 70, -1);
    expect(stereo.effectiveDistortion).toBe(0);
    stereo.setSettings(60, 70, Number.NaN);
    expect(stereo.effectiveDistortion).toBe(0);
    stereo.dispose();
  });

  it('preserves the hand overlay when no camera background is available', () => {
    const autoClearStates: boolean[] = [];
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
    render.mockImplementation(() => autoClearStates.push(renderer.autoClear));
    const stereo = new StereoRenderer(renderer);
    const scene = new Scene();
    const overlay = new Scene();

    stereo.render(scene, new Vector3(), new Quaternion(), null, overlay);

    expect(autoClearStates.slice(0, 4)).toEqual([false, false, false, false]);
    expect(autoClearStates.at(-1)).toBe(true);
    stereo.dispose();
  });

  it('renders the hand overlay through each eye camera', () => {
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
    expect(overlayCalls[1][1]).toBe(stereo.rightCamera);
    expect(render.mock.calls.slice(0, 6).map(([renderedScene]) => renderedScene === background ? 'background'
      : renderedScene === overlay ? 'overlay' : 'main')).toEqual([
      'background', 'overlay', 'main',
      'background', 'overlay', 'main',
    ]);
    expect(render.mock.calls.filter(([renderedScene]) => renderedScene === scene).map(([, camera]) => camera)).toEqual([
      stereo.leftCamera,
      stereo.rightCamera,
    ]);
    stereo.dispose();
  });
});
