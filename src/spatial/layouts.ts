/**
 * Multitasking layouts — the Horizon OS window manager, for a 3DoF viewer.
 *
 * Horizon OS lets several panels live in space at once, resizes them, snaps them together and
 * keeps the active one in front. The math for doing the same on a phone in a viewer is here:
 * named arrangements (Focus, Side by side, Grid, Surround), nearest-neighbour snapping of
 * window positions, and the fade that dims everything but the focused window.
 */

export type LayoutId = 'focus' | 'side-by-side' | 'grid' | 'surround';

export interface LayoutSlot {
  /** Offset from the workspace centre, metres. */
  x: number;
  y: number;
  z: number;
  /** Yaw of the panel in degrees (positive = turned to the right). */
  yaw: number;
  scale: number;
}

export interface LayoutDefinition {
  id: LayoutId;
  name: string;
  description: string;
  /** Maximum number of panels this layout places. */
  capacity: number;
}

export const LAYOUTS: LayoutDefinition[] = [
  { id: 'focus', name: 'Focus', description: 'One large panel in front of you.', capacity: 1 },
  { id: 'side-by-side', name: 'Side by side', description: 'Two panels next to each other.', capacity: 2 },
  { id: 'grid', name: 'Grid', description: 'Up to four panels in a 2×2 grid.', capacity: 4 },
  { id: 'surround', name: 'Surround', description: 'Up to six panels around you.', capacity: 6 },
];

export function layoutDefinition(id: LayoutId): LayoutDefinition {
  return LAYOUTS.find((layout) => layout.id === id) ?? LAYOUTS[0];
}

/** Slots for a layout, scaled by the viewer's virtual distance. */
export function layoutSlots(id: LayoutId, distance = 6): LayoutSlot[] {
  const z = -Math.min(12, Math.max(3, Number.isFinite(distance) ? distance : 6));
  const yawFor = (x: number): number => {
    const degrees = (Math.atan2(x, -z) * 180) / Math.PI;
    return Math.min(55, Math.max(-55, degrees));
  };
  switch (id) {
    case 'side-by-side':
      return [
        { x: -0.62, y: 0, z, yaw: yawFor(-0.62), scale: 0.92 },
        { x: 0.62, y: 0, z, yaw: yawFor(0.62), scale: 0.92 },
      ];
    case 'grid':
      return [
        { x: -0.52, y: 0.34, z, yaw: yawFor(-0.52), scale: 0.78 },
        { x: 0.52, y: 0.34, z, yaw: yawFor(0.52), scale: 0.78 },
        { x: -0.52, y: -0.34, z, yaw: yawFor(-0.52), scale: 0.78 },
        { x: 0.52, y: -0.34, z, yaw: yawFor(0.52), scale: 0.78 },
      ];
    case 'surround': {
      const slots: LayoutSlot[] = [];
      const count = 6;
      for (let index = 0; index < count; index += 1) {
        const angle = ((index - (count - 1) / 2) * 26) * Math.PI / 180;
        const radius = Math.abs(z) * 1.02;
        slots.push({
          x: Math.sin(angle) * radius,
          y: index % 2 === 0 ? 0.18 : -0.18,
          z: -Math.cos(angle) * radius,
          yaw: Math.min(55, Math.max(-55, (angle * 180) / Math.PI)),
          scale: 0.62,
        });
      }
      return slots;
    }
    case 'focus':
    default:
      return [{ x: 0, y: 0, z, yaw: 0, scale: 1 }];
  }
}

/**
 * Assigns slots to windows. The focused window always gets the centre-most slot so the user
 * keeps looking at what they were doing (Horizon OS brings the active panel forward).
 */
export function assignSlots(slots: LayoutSlot[], focusedIndex: number): Array<{ slot: LayoutSlot; focused: boolean }> {
  if (!slots.length) return [];
  const centreFirst = [...slots].sort((a, b) => Math.abs(a.x) + Math.abs(a.y) - (Math.abs(b.x) + Math.abs(b.y)));
  const order = centreFirst;
  return order.map((slot, index) => ({ slot, focused: index === focusedIndex }));
}

/**
 * Nearest snap target for a position, or null when nothing is close enough.
 * `threshold` is in metres; Horizon OS snaps when a panel is dropped near a neighbour edge.
 */
export function snapTarget(
  position: { x: number; y: number; z: number },
  candidates: Array<{ x: number; y: number; z: number }>,
  threshold = 0.28,
): { x: number; y: number; z: number } | null {
  let best: { x: number; y: number; z: number } | null = null;
  let bestDistance = Infinity;
  for (const candidate of candidates) {
    if (!Number.isFinite(candidate.x) || !Number.isFinite(candidate.y) || !Number.isFinite(candidate.z)) continue;
    const distance = Math.hypot(candidate.x - position.x, candidate.y - position.y, candidate.z - position.z);
    if (distance <= threshold && distance < bestDistance) {
      best = { ...candidate };
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * Opacity for a panel given the focus state. The focused panel is fully opaque; the others are
 * dimmed but still readable, which is how Horizon OS keeps context without stealing attention.
 */
export function focusOpacity(focused: boolean, dimming = 0.28): number {
  const amount = Number.isFinite(dimming) ? Math.min(0.6, Math.max(0, dimming)) : 0.28;
  return focused ? 1 : 1 - amount;
}

/** A layout id is valid only when it is one of the catalogue entries. */
export function isLayoutId(value: unknown): value is LayoutId {
  return typeof value === 'string' && LAYOUTS.some((layout) => layout.id === value);
}

/** Next layout in the catalogue, wrapping around. */
export function nextLayout(current: LayoutId, direction: 1 | -1 = 1): LayoutId {
  const index = LAYOUTS.findIndex((layout) => layout.id === current);
  const size = LAYOUTS.length;
  return LAYOUTS[((index < 0 ? 0 : index) + direction + size) % size].id;
}
