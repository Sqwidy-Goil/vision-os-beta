import { describe, expect, it } from 'vitest';
import { assignSlots, focusOpacity, isLayoutId, LAYOUTS, layoutDefinition, layoutSlots, nextLayout, snapTarget } from '../src/spatial/layouts';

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
