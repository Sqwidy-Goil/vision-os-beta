/**
 * Immersive environments — Horizon OS-style "home spaces".
 *
 * Horizon OS ships virtual homes (a loft, a stage, a desert) and lets passthrough replace the
 * sky. This catalogue is the description layer for those spaces: gradient colours, floor
 * texture treatment, ambient light, and the sound bed that belongs to each one. The scene
 * renderer reads these values, so adding a space is a data change, not a code change.
 */

export interface ImmersiveEnvironment {
  id: string;
  name: string;
  /** Top and bottom colours of the sky gradient, hex. */
  sky: [string, string];
  /** Floor colour, hex. */
  floor: string;
  /** Grid line colour, hex. */
  grid: string;
  /** Ambient light intensity, 0..2. */
  ambient: number;
  /** Accent used for highlights inside the space, hex. */
  accent: string;
  /** True when the space is the live camera passthrough. */
  passthrough: boolean;
  note: string;
}

export const IMMERSIVE_ENVIRONMENTS: ImmersiveEnvironment[] = [
  {
    id: 'loft',
    name: 'Loft',
    sky: ['#1b2230', '#080b10'],
    floor: '#12161d',
    grid: '#3c4759',
    ambient: 0.9,
    accent: '#8fd4ff',
    passthrough: false,
    note: 'A quiet studio: low light, wide floor grid.',
  },
  {
    id: 'venice',
    name: 'Venice',
    sky: ['#3a2b1d', '#0d0b09'],
    floor: '#1a1512',
    grid: '#6b5334',
    ambient: 1.1,
    accent: '#ffd39a',
    passthrough: false,
    note: 'Warm sunset panorama.',
  },
  {
    id: 'aurora',
    name: 'Aurora',
    sky: ['#0b2a2b', '#04070d'],
    floor: '#0a1416',
    grid: '#2f6f72',
    ambient: 0.8,
    accent: '#78f0d0',
    passthrough: false,
    note: 'Cold night sky with a soft green glow.',
  },
  {
    id: 'studio',
    name: 'Studio',
    sky: ['#2a2a2e', '#0c0c0f'],
    floor: '#16161a',
    grid: '#4a4a52',
    ambient: 1.3,
    accent: '#e6e8ee',
    passthrough: false,
    note: 'Neutral grey, like a photo studio.',
  },
  {
    id: 'camera',
    name: 'Passthrough',
    sky: ['#000000', '#000000'],
    floor: '#000000',
    grid: '#5b6472',
    ambient: 0.6,
    accent: '#8fd4ff',
    passthrough: true,
    note: 'The real world through the rear camera.',
  },
];

export function immersiveEnvironment(id: string | undefined): ImmersiveEnvironment {
  return IMMERSIVE_ENVIRONMENTS.find((environment) => environment.id === id) ?? IMMERSIVE_ENVIRONMENTS[0];
}

/** Environments that are available without the camera, in catalogue order. */
export function offlineEnvironments(): ImmersiveEnvironment[] {
  return IMMERSIVE_ENVIRONMENTS.filter((environment) => !environment.passthrough);
}

/**
 * Light level adjustment: a passthrough space keeps the real-world exposure, a virtual space
 * dims with the user's exposure setting. Returned value is a multiplier for the scene light.
 */
export function environmentLight(environment: ImmersiveEnvironment, exposure: number): number {
  const safeExposure = Number.isFinite(exposure) ? Math.min(1.6, Math.max(0.6, exposure)) : 1;
  return environment.passthrough ? safeExposure : environment.ambient * safeExposure;
}

/** Suggested passthrough brightness so overlays stay legible over a bright room. */
export function overlayContrast(backgroundLuminance: number): number {
  const luminance = Number.isFinite(backgroundLuminance) ? Math.min(255, Math.max(0, backgroundLuminance)) : 128;
  // White text on dark chrome: brighter rooms need a slightly darker scrim.
  return Math.min(0.62, Math.max(0.18, 0.18 + (luminance / 255) * 0.44));
}
