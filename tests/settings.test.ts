import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadWindowRecords, sanitizeSettings, saveWindowRecords } from '../src/core/settings';
import { DEFAULT_SETTINGS } from '../src/types';

afterEach(() => vi.unstubAllGlobals());

describe('settings validation', () => {
  it('uses safe defaults for invalid values', () => {
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings({ ipd: Number.NaN, quality: 'ultra', environment: 'unknown' })).toEqual(DEFAULT_SETTINGS);
  });

  it('accepts panorama and camera environments', () => {
    expect(sanitizeSettings({ environment: 'venice' }).environment).toBe('venice');
    expect(sanitizeSettings({ environment: 'loft' }).environment).toBe('loft');
    expect(sanitizeSettings({ environment: 'camera' }).environment).toBe('camera');
  });

  it('clamps numeric ranges and preserves valid choices', () => {
    const settings = sanitizeSettings({
      motionSensitivity: 9,
      ipd: 20,
      vrDistance: 99,
      fov: 10,
      distortion: -1,
      quality: 'low',
      environment: 'custom:panorama-123',
      headLockDefault: true,
      glassTransparency: 1,
      glassBlur: 99,
      defaultWindowScale: -1,
      environmentExposure: 0,
      handSmoothing: 2,
      dwellTime: 0,
      uiSoundEnabled: false,
      uiSoundVolume: 4,
    });
    expect(settings.motionSensitivity).toBe(2);
    expect(settings.ipd).toBe(50);
    expect(settings.vrDistance).toBe(12);
    expect(settings.fov).toBe(50);
    expect(settings.distortion).toBe(0);
    expect(settings.quality).toBe('low');
    expect(settings.environment).toBe('custom:panorama-123');
    expect(settings.headLockDefault).toBe(true);
    expect(settings.glassTransparency).toBe(0.95);
    expect(settings.glassBlur).toBe(40);
    expect(settings.defaultWindowScale).toBe(0.7);
    expect(settings.environmentExposure).toBe(0.6);
    expect(settings.handSmoothing).toBe(0.75);
    expect(settings.dwellTime).toBe(0.4);
    expect(settings.uiSoundEnabled).toBe(false);
    expect(settings.uiSoundVolume).toBe(1);
  });

  it('accepts known interface palettes and rejects unknown palette identifiers', () => {
    expect(sanitizeSettings({ palette: 'lagoon' }).palette).toBe('lagoon');
    expect(sanitizeSettings({ palette: 'sunset' }).palette).toBe('sunset');
    expect(sanitizeSettings({ palette: 'neon' }).palette).toBe(DEFAULT_SETTINGS.palette);
  });

  it('defaults to beige and accepts only known hand colors', () => {
    expect(DEFAULT_SETTINGS.handColor).toBe('beige');
    expect(sanitizeSettings({ handColor: 'brown' }).handColor).toBe('brown');
    expect(sanitizeSettings({ handColor: 'blue' }).handColor).toBe('beige');
  });

  it('migrates the old default VR profile to Google Cardboard v1', () => {
    expect(DEFAULT_SETTINGS.ipd).toBe(60);
    expect(DEFAULT_SETTINGS.distortion).toBeCloseTo(0.441);
    expect(sanitizeSettings({ ipd: 64, fov: 70, distortion: 0.08 })).toMatchObject({
      ipd: 60,
      fov: 70,
      distortion: 0.441,
    });
    expect(sanitizeSettings({ ipd: 64, fov: 70, distortion: 0.2, vrDistance: 8 })).toMatchObject({
      ipd: 64,
      vrDistance: 8,
    });
  });

  it('accepts only known camera frame rotations', () => {
    for (const cameraRotation of [0, 90, 180, 270] as const) {
      expect(sanitizeSettings({ cameraRotation }).cameraRotation).toBe(cameraRotation);
    }
    expect(sanitizeSettings({ cameraRotation: 45 }).cameraRotation).toBe(DEFAULT_SETTINGS.cameraRotation);
    expect(sanitizeSettings({ cameraRotation: '90' }).cameraRotation).toBe(DEFAULT_SETTINGS.cameraRotation);
  });

  it('migrates removed procedural environments to a real panorama', () => {
    for (const environment of ['aurora', 'studio', 'cyber', 'void']) {
      expect(sanitizeSettings({ environment }).environment).toBe(DEFAULT_SETTINGS.environment);
    }
    expect(sanitizeSettings({ environment: 'custom:bad/id' }).environment).toBe(DEFAULT_SETTINGS.environment);
  });

  it('persists only sanitized window geometry and removes legacy application content', () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    const legacy = {
      id: 'notes-window',
      appId: 'notes',
      title: 'Private note title',
      position: { x: 1, y: 2, z: -6, privateValue: 'hidden' },
      quaternion: { x: 0, y: 0, z: 0, w: 1 },
      size: { width: 4, height: 2.5 },
      rotation: { x: 0, y: 0, z: 0 },
      mode: 'world',
      minimized: false,
      maximized: false,
      z: 1,
      appState: { body: 'secret note', apiKey: 'secret-key' },
    };
    values.set('vision.windows.v1', JSON.stringify([legacy]));

    const restored = loadWindowRecords();
    expect(restored).toHaveLength(1);
    expect(restored[0]).toMatchObject({ id: 'notes-window', appId: 'notes', position: { x: 1, y: 2, z: -6 } });
    expect(restored[0]).not.toHaveProperty('appState');
    expect(restored[0]).not.toHaveProperty('title');
    const stored = values.get('vision.windows.v1')!;
    expect(stored).not.toContain('secret note');
    expect(stored).not.toContain('secret-key');
    expect(stored).not.toContain('Private note title');
    expect(stored).not.toContain('privateValue');

    expect(saveWindowRecords([{ ...legacy, appState: { body: 'another secret' } }])).toBe(true);
    expect(values.get('vision.windows.v1')).not.toContain('another secret');
  });
});
