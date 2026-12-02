import { describe, expect, it } from 'vitest';
import { assignSlots, focusOpacity, isLayoutId, LAYOUTS, layoutDefinition, layoutPoses, layoutSlots, nextLayout, snapTarget } from '../src/spatial/layouts';

describe('multitasking layouts', () => {
  it('exposes a catalogue with capacities', () => {
    expect(LAYOUTS.map((layout) => layout.id)).toEqual(['focus', 'side-by-side', 'grid', 'surround']);
    expect(layoutDefinition('grid').capacity).toBe(4);
    expect(layoutDefinition('unknown' as never).id).toBe('focus');
  });

  it('places panels inside the comfortable field for each layout', () => {
    expect(layoutSlots('focus', 6)).toEqual([{ x: 0, y: 0, z: -6, yaw: 0, scale: 1 }]);
    expect(layoutSlots('side-by-side', 6)).toHaveLength(2);
    expect(layoutSlots('grid', 6)).toHaveLength(4);
    const surround = layoutSlots('surround', 6);
    expect(surround).toHaveLength(6);
    surround.forEach((slot) => {
      expect(Math.abs(slot.yaw)).toBeLessThanOrEqual(55);
      expect(slot.z).toBeLessThan(0);
    });
    expect(layoutSlots('focus', Number.NaN)[0].z).toBe(-6);
    expect(layoutSlots('focus', 999)[0].z).toBe(-12);
  });

  it('gives the centre slot to the focused window', () => {
    const slots = layoutSlots('grid', 6);
    const assigned = assignSlots(slots, 0);
    expect(assigned[0].focused).toBe(true);
    expect(assignSlots([], 0)).toEqual([]);
  });

  it('snaps a dropped panel to a nearby slot only', () => {
    const candidates = [{ x: 0, y: 0, z: -6 }, { x: 1, y: 0, z: -6 }];
    expect(snapTarget({ x: 0.1, y: 0.05, z: -6.05 }, candidates, 0.3)).toEqual({ x: 0, y: 0, z: -6 });
    expect(snapTarget({ x: 5, y: 0, z: -6 }, candidates, 0.3)).toBeNull();
    expect(snapTarget({ x: 0, y: 0, z: -6 }, [{ x: Number.NaN, y: 0, z: 0 }])).toBeNull();
  });

  it('dims unfocused windows and cycles layouts', () => {
    expect(focusOpacity(true)).toBe(1);
    expect(focusOpacity(false, 0.3)).toBeCloseTo(0.7);
    expect(focusOpacity(false, 9)).toBeCloseTo(0.4);
    expect(nextLayout('focus')).toBe('side-by-side');
    expect(nextLayout('surround')).toBe('focus');
    expect(nextLayout('grid', -1)).toBe('side-by-side');
    expect(isLayoutId('grid')).toBe(true);
    expect(isLayoutId('mosaic')).toBe(false);
  });
});

describe('layoutPoses', () => {
  it('builds the row where the viewer is looking, not in world axes', () => {
    const straight = layoutPoses('side-by-side', { distance: 6, yaw: 0, center: { x: 0, y: 1.6, z: 0 } });
    expect(straight).toHaveLength(2);
    // Facing -Z: the row sits ahead of the viewer, panels left and right, all facing back at it.
    expect(straight[0].position.z).toBeGreaterThan(4);
    expect(straight[1].position.z).toBeGreaterThan(4);
    expect(Math.sign(straight[1].position.x - straight[0].position.x)).toBe(1);
    expect(straight[0].position.y).toBeCloseTo(1.6, 5);
    expect(Math.abs(straight[0].yaw)).toBeLessThan(Math.PI / 2);
  });

  it('follows the head: turning 90° to the right puts the row on the +X axis', () => {
    const turned = layoutPoses('side-by-side', { distance: 6, yaw: Math.PI / 2 });
    for (const pose of turned) {
      expect(pose.position.x).toBeGreaterThan(4);
      expect(Math.abs(pose.position.z)).toBeLessThan(1.2);
    }
    // Panels keep facing the viewer: their yaw follows the head.
    expect(turned[0].yaw).toBeGreaterThan(1.2);
    expect(turned[0].yaw).toBeLessThan(1.95);
  });

  it('keeps the grid centred on the viewer and the surround layout all around', () => {
    const grid = layoutPoses('grid', { distance: 6 });
    const meanX = grid.reduce((sum, pose) => sum + pose.position.x, 0) / grid.length;
    const meanY = grid.reduce((sum, pose) => sum + pose.position.y, 0) / grid.length;
    expect(Math.abs(meanX)).toBeLessThan(0.01);
    expect(Math.abs(meanY)).toBeLessThan(0.01);
    const surround = layoutPoses('surround', { distance: 6 });
    expect(surround.length).toBeGreaterThanOrEqual(4);
    const zs = surround.map((pose) => pose.position.z);
    expect(Math.max(...zs) - Math.min(...zs)).toBeGreaterThan(1);
  });

  it('orders slots centre-first so the focused window lands in the middle', () => {
    const poses = layoutPoses('grid', { distance: 6 });
    const ordered = assignSlots(poses, 0, (slot) => slot.position);
    expect(Math.abs(ordered[0].slot.position.x)).toBeLessThanOrEqual(Math.abs(ordered[1].slot.position.x));
  });
});
