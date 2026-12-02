/**
 * Viewer profiles — lens geometry for the viewer the phone is slipped into.
 *
 * The stereo renderer undoes the barrel distortion of the lenses. The right numbers depend on
 * the viewer (field of view, lens power, eye distance), so instead of one hard-coded Cardboard
 * profile the app ships a small catalogue and lets the user pick, or dial it in by hand.
 */

export interface ViewerProfile {
  id: string;
  name: string;
  /** Horizontal field of view of the lenses, degrees. */
  fov: number;
  /** Barrel distortion coefficient of the lens. */
  distortion: number;
  /** Default eye separation, millimetres. */
  ipd: number;
  /** Distance from the eyes to the virtual screen, metres. */
  distance: number;
  /** Short note shown in settings. */
  note: string;
}

export const VIEWER_PROFILES: ViewerProfile[] = [
  { id: 'cardboard-v2', name: 'Google Cardboard v2', fov: 70, distortion: 0.441, ipd: 60, distance: 6, note: 'The reference viewer: 70° lenses, 60 mm eye spacing.' },
  { id: 'cardboard-v1', name: 'Google Cardboard v1', fov: 66, distortion: 0.34, ipd: 60, distance: 6.4, note: 'Older Cardboard with shorter lenses.' },
  { id: 'quest-like', name: 'Viewer Quest-like', fov: 78, distortion: 0.5, ipd: 63, distance: 6, note: 'Wide 3D-printed viewers with big lenses.' },
  { id: 'box-wide', name: 'Viewer wide (90°)', fov: 90, distortion: 0.56, ipd: 64, distance: 5.4, note: 'Plastic viewers with a very wide window.' },
  { id: 'custom', name: 'Réglage manuel', fov: 70, distortion: 0.441, ipd: 60, distance: 6, note: 'Use the sliders to match your own viewer.' },
];

export function viewerProfile(id: string | undefined): ViewerProfile {
  return VIEWER_PROFILES.find((profile) => profile.id === id) ?? VIEWER_PROFILES[0];
}

/**
 * Converts a lens field of view into the renderer's vertical FOV for the eye aspect ratio.
 * A horizontal FOV is what the viewer physically shows; three.js takes a vertical one.
 */
export function verticalFovForHorizontal(horizontalDegrees: number, aspect: number): number {
  const horizontal = Math.min(150, Math.max(40, Number.isFinite(horizontalDegrees) ? horizontalDegrees : 70));
  const ratio = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const halfHorizontal = horizontal * Math.PI / 360;
  const halfVertical = Math.atan(Math.tan(halfHorizontal) / ratio);
  return Math.min(150, Math.max(30, (halfVertical * 360) / Math.PI));
}

/**
 * Overlap of the two eye images. Cardboard lenses are usually spaced a little wider than the
 * rendered eye buffers; this returns the fraction (0..0.5) of each eye that must be cropped on
 * the inner side so the images fuse comfortably.
 */
export function eyeOverlap(ipdMillimeters: number, lensSeparationMillimeters = 62): number {
  const ipd = Number.isFinite(ipdMillimeters) ? ipdMillimeters : 60;
  const lenses = Number.isFinite(lensSeparationMillimeters) ? lensSeparationMillimeters : 62;
  // A 100 mm mismatch would be a 10 % overlap; normalise so any real viewer stays under the cap.
  return Math.min(0.25, Math.max(0, Math.abs(lenses - ipd) / 200));
}

/**
 * Virtual screen distance for a viewer: closer viewers need a closer virtual screen to keep
 * text legible, wider FOV viewers can push it back.
 */
export function recommendedDistance(profile: ViewerProfile): number {
  const fovScale = profile.fov / 70;
  return Math.min(10, Math.max(3.5, profile.distance * fovScale));
}

/** Bounded, safe numbers from a user-edited profile. */
export function sanitizeViewerProfile(value: unknown): ViewerProfile {
  if (!value || typeof value !== 'object') return { ...VIEWER_PROFILES[0] };
  const candidate = value as Partial<ViewerProfile>;
  const known = VIEWER_PROFILES.find((profile) => profile.id === candidate.id) ?? VIEWER_PROFILES[0];
  const clamp = (input: unknown, fallback: number, min: number, max: number): number =>
    typeof input === 'number' && Number.isFinite(input) ? Math.min(max, Math.max(min, input)) : fallback;
  return {
    ...known,
    fov: clamp(candidate.fov, known.fov, 50, 110),
    distortion: clamp(candidate.distortion, known.distortion, 0, 0.7),
    ipd: clamp(candidate.ipd, known.ipd, 50, 80),
    distance: clamp(candidate.distance, known.distance, 3, 12),
  };
}
