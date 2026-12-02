import { DEFAULT_SETTINGS, type AppSettings, type CameraRotation, type EnvironmentId, type HandColorId, type InterfacePaletteId, type KeyboardLayout, type LayoutIdSetting, type QualityMode, type SpatialMode, type TaskbarMode, type WindowPoseState } from '../types';
import { restoreWindowState } from '../spatial/windowState';

const SETTINGS_KEY = 'vision.settings.v1';
const WINDOWS_KEY = 'vision.windows.v1';
const BUILTIN_ENVIRONMENTS: EnvironmentId[] = ['venice', 'loft', 'camera'];
const QUALITIES: QualityMode[] = ['auto', 'high', 'low'];
const SPATIAL_MODES: SpatialMode[] = ['off', 'economy', 'camera', 'full'];
const KEYBOARD_LAYOUTS: KeyboardLayout[] = ['azerty', 'qwerty'];
const TASKBAR_MODES: TaskbarMode[] = ['follow', 'world'];
const INTERFACE_PALETTES: InterfacePaletteId[] = ['aurora', 'graphite', 'glacier', 'lagoon', 'sunset', 'orchid', 'citrus'];
const LAYOUT_SETTINGS: LayoutIdSetting[] = ['focus', 'side-by-side', 'grid', 'surround'];
const SNAP_DEGREES = [15, 30, 45, 90];
const VIGNETTE_LEVELS: AppSettings['vignetteComfort'][] = ['off', 'subtle', 'strong'];
const VIEWER_IDS = ['cardboard-v2', 'cardboard-v1', 'quest-like', 'box-wide', 'custom'];
const HAND_COLORS: HandColorId[] = ['beige', 'light', 'tan', 'brown', 'dark', 'porcelain'];
const CAMERA_ROTATIONS: CameraRotation[] = [0, 90, 180, 270];
const WINDOW_RECORD_KEYS = [
  'id', 'appId', 'position', 'quaternion', 'size', 'rotation', 'schemaVersion',
  'mode', 'positioningExplicit', 'minimized', 'maximized', 'restore', 'anchor',
  'anchorKind', 'anchorSnapshot', 'anchorOffset', 'anchorConfidence',
  'anchorObservedAt', 'anchorAvailable', 'pinned', 'z',
] as const;

function windowRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.id !== 'string' || !candidate.id || candidate.id.length > 128) return null;
  if (typeof candidate.appId !== 'string' || !candidate.appId || candidate.appId.length > 128) return null;
  return Object.fromEntries(WINDOW_RECORD_KEYS.flatMap((key) => candidate[key] === undefined ? [] : [[key, candidate[key]]]));
}

function environmentId(value: unknown): EnvironmentId {
  if (BUILTIN_ENVIRONMENTS.includes(value as EnvironmentId)) return value as EnvironmentId;
  if (typeof value === 'string' && /^custom:[a-zA-Z0-9-]+$/.test(value)) return value as EnvironmentId;
  return DEFAULT_SETTINGS.environment;
}

function finite(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function pose(value: unknown): WindowPoseState | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as Partial<WindowPoseState>;
  const quaternion = candidate.quaternion;
  const size = candidate.size;
  if (!quaternion || typeof quaternion !== 'object' || !size || typeof size !== 'object') return undefined;
  const length = Math.hypot(quaternion.x ?? 0, quaternion.y ?? 0, quaternion.z ?? 0, quaternion.w ?? 1);
  if (!Number.isFinite(length) || length < 0.0001) return undefined;
  return {
    position: {
      x: finite(candidate.position?.x, 0, -24, 24),
      y: finite(candidate.position?.y, 0, -12, 12),
      z: finite(candidate.position?.z, -6, -30, 12),
    },
    quaternion: {
      x: (quaternion.x ?? 0) / length,
      y: (quaternion.y ?? 0) / length,
      z: (quaternion.z ?? 0) / length,
      w: (quaternion.w ?? 1) / length,
    },
    size: {
      width: finite(size.width, 5.2, 1.2, 8),
      height: finite(size.height, 0.65, 0.75, 5),
    },
  };
}

export function sanitizeSettings(value: unknown): AppSettings {
  if (!value || typeof value !== 'object') return { ...DEFAULT_SETTINGS };
  const settings = value as Partial<AppSettings>;
  const legacyCardboardDefaults = settings.ipd === 64 && settings.fov === 70 && settings.distortion === 0.08;
  return {
    motionSensitivity: finite(settings.motionSensitivity, DEFAULT_SETTINGS.motionSensitivity, 0.25, 2),
    quality: QUALITIES.includes(settings.quality as QualityMode) ? settings.quality as QualityMode : DEFAULT_SETTINGS.quality,
    ipd: finite(legacyCardboardDefaults ? DEFAULT_SETTINGS.ipd : settings.ipd, DEFAULT_SETTINGS.ipd, 50, 80),
    vrDistance: finite(settings.vrDistance, DEFAULT_SETTINGS.vrDistance, 3, 12),
    fov: finite(legacyCardboardDefaults ? DEFAULT_SETTINGS.fov : settings.fov, DEFAULT_SETTINGS.fov, 50, 100),
    distortion: finite(legacyCardboardDefaults ? DEFAULT_SETTINGS.distortion : settings.distortion, DEFAULT_SETTINGS.distortion, 0, 0.6),
    environment: environmentId(settings.environment),
    headLockDefault: settings.headLockDefault === true,
    glassTransparency: finite(settings.glassTransparency, DEFAULT_SETTINGS.glassTransparency, 0, 0.95),
    glassBlur: finite(settings.glassBlur, DEFAULT_SETTINGS.glassBlur, 0, 40),
    palette: INTERFACE_PALETTES.includes(settings.palette as InterfacePaletteId) ? settings.palette as InterfacePaletteId : DEFAULT_SETTINGS.palette,
    defaultWindowScale: finite(settings.defaultWindowScale, DEFAULT_SETTINGS.defaultWindowScale, 0.7, 1.3),
    environmentExposure: finite(settings.environmentExposure, DEFAULT_SETTINGS.environmentExposure, 0.6, 1.6),
    handSmoothing: finite(settings.handSmoothing, DEFAULT_SETTINGS.handSmoothing, 0, 0.75),
    handColor: HAND_COLORS.includes(settings.handColor as HandColorId) ? settings.handColor as HandColorId : DEFAULT_SETTINGS.handColor,
    showHandModel: settings.showHandModel !== false,
    handGestures: settings.handGestures !== false,
    showTutorial: settings.showTutorial !== false,
    cameraRotation: CAMERA_ROTATIONS.includes(settings.cameraRotation as CameraRotation) ? settings.cameraRotation as CameraRotation : DEFAULT_SETTINGS.cameraRotation,
    dwellTime: finite(settings.dwellTime, DEFAULT_SETTINGS.dwellTime, 0.4, 1.6),
    spatialMode: SPATIAL_MODES.includes(settings.spatialMode as SpatialMode) ? settings.spatialMode as SpatialMode : DEFAULT_SETTINGS.spatialMode,
    showEnvironmentMap: settings.showEnvironmentMap === true,
    keyboardLayout: KEYBOARD_LAYOUTS.includes(settings.keyboardLayout as KeyboardLayout) ? settings.keyboardLayout as KeyboardLayout : DEFAULT_SETTINGS.keyboardLayout,
    taskbarMode: TASKBAR_MODES.includes(settings.taskbarMode as TaskbarMode) ? settings.taskbarMode as TaskbarMode : DEFAULT_SETTINGS.taskbarMode,
    taskbarAnchor: pose(settings.taskbarAnchor),
    windowInertia: settings.windowInertia !== false,
    windowSnapping: settings.windowSnapping !== false,
    companionEnabled: settings.companionEnabled === true,
    uiSoundEnabled: settings.uiSoundEnabled !== false,
    uiSoundVolume: finite(settings.uiSoundVolume, DEFAULT_SETTINGS.uiSoundVolume, 0, 1),
    viewerProfile: VIEWER_IDS.includes(settings.viewerProfile as string) ? settings.viewerProfile as string : DEFAULT_SETTINGS.viewerProfile,
    guardianEnabled: settings.guardianEnabled !== false,
    guardianConeDegrees: finite(settings.guardianConeDegrees, DEFAULT_SETTINGS.guardianConeDegrees, 60, 340),
    turnMode: settings.turnMode === 'smooth' ? 'smooth' : 'snap',
    snapDegrees: SNAP_DEGREES.includes(settings.snapDegrees as number) ? settings.snapDegrees as number : DEFAULT_SETTINGS.snapDegrees,
    vignetteComfort: VIGNETTE_LEVELS.includes(settings.vignetteComfort as AppSettings['vignetteComfort']) ? settings.vignetteComfort as AppSettings['vignetteComfort'] : DEFAULT_SETTINGS.vignetteComfort,
    horizonLock: settings.horizonLock === true,
    motionGain: finite(settings.motionGain, DEFAULT_SETTINGS.motionGain, 0.4, 1.5),
    stereoComfort: settings.stereoComfort === true,
    spatialAudio: settings.spatialAudio !== false,
    preferredLayout: LAYOUT_SETTINGS.includes(settings.preferredLayout as LayoutIdSetting) ? settings.preferredLayout as LayoutIdSetting : DEFAULT_SETTINGS.preferredLayout,
    focusDimming: finite(settings.focusDimming, DEFAULT_SETTINGS.focusDimming, 0, 0.6),
    handCasting: settings.handCasting === true,
    showComfortHud: settings.showComfortHud !== false,
    environmentAmbient: settings.environmentAmbient !== false,
  };
}

/**
 * The very first launch has no saved settings at all. That is the moment the gesture tour is
 * due; every later launch keeps whatever the user chose (including "Skip").
 */
export function isFirstLaunch(): boolean {
  try {
    return localStorage.getItem(SETTINGS_KEY) === null;
  } catch {
    return false;
  }
}

export function loadSettings(): AppSettings {
  try {
    const stored = localStorage.getItem(SETTINGS_KEY);
    // Nothing saved yet: the tour is on, whatever a partial record from an older version says.
    if (stored === null) return { ...DEFAULT_SETTINGS, showTutorial: true };
    return sanitizeSettings(JSON.parse(stored));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: AppSettings): boolean {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}

export function loadWindowRecords(): unknown[] {
  try {
    const stored = localStorage.getItem(WINDOWS_KEY);
    if (!stored) return [];
    const value: unknown = JSON.parse(stored);
    if (!Array.isArray(value)) return [];
    const records = value.slice(0, 64).map((record, index) => {
      const restored = restoreWindowState(record, index);
      return restored ? windowRecord(restored) : null;
    }).filter((record): record is Record<string, unknown> => record !== null);
    const safeValue = JSON.stringify(records);
    if (safeValue !== stored) localStorage.setItem(WINDOWS_KEY, safeValue);
    return records;
  } catch {
    return [];
  }
}

export function saveWindowRecords(windows: unknown[]): boolean {
  try {
    const records = windows.slice(0, 64).map((record, index) => {
      const restored = restoreWindowState(record, index);
      return restored ? windowRecord(restored) : null;
    }).filter((record): record is Record<string, unknown> => record !== null);
    localStorage.setItem(WINDOWS_KEY, JSON.stringify(records));
    return true;
  } catch {
    return false;
  }
}
