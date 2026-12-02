import { describe, expect, it } from 'vitest';
import { boundaryArcPoints, coneUsage, DEFAULT_GUARDIAN, Guardian, guardianLevel, halfConeDegrees, wrapDegrees } from '../src/spatial/guardian';

describe('guardian angles', () => {
  it('wraps angles into -180..180', () => {
    expect(wrapDegrees(0)).toBe(0);
    expect(wrapDegrees(190)).toBe(-170);
    expect(wrapDegrees(-190)).toBe(170);
    expect(wrapDegrees(540)).toBe(180);
    expect(wrapDegrees(Number.NaN)).toBe(0);
  });

  it('computes a clamped half cone', () => {
    expect(halfConeDegrees(220)).toBe(110);
    expect(halfConeDegrees(10)).toBe(30);
    expect(halfConeDegrees(900)).toBe(180);
    expect(halfConeDegrees(Number.NaN)).toBe(DEFAULT_GUARDIAN.coneDegrees / 2);
  });

  it('reports cone usage and levels', () => {
    expect(coneUsage(0, 220)).toBe(0);
    expect(coneUsage(55, 220)).toBeCloseTo(0.5, 6);
    expect(coneUsage(-110, 220)).toBeCloseTo(1, 6);
    expect(guardianLevel(0, 220)).toBe('safe');
    expect(guardianLevel(95, 220)).toBe('near');
    expect(guardianLevel(120, 220)).toBe('breach');
  });

  it('draws a symmetric boundary arc at the requested radius', () => {
    const points = boundaryArcPoints(180, 3, 12);
    expect(points).toHaveLength(13);
    expect(points[0]).toEqual({ x: expect.closeTo(-3, 6), z: expect.closeTo(0, 6) });
    expect(points[points.length - 1]).toEqual({ x: expect.closeTo(3, 6), z: expect.closeTo(0, 6) });
    expect(points[6]).toEqual({ x: expect.closeTo(0, 6), z: expect.closeTo(-3, 6) });
  });
});

describe('Guardian state machine', () => {
  it('stays idle until started', () => {
    const guardian = new Guardian();
    const snapshot = guardian.update({ yawDegrees: 170, deltaSeconds: 1 });
    expect(snapshot.state).toBe('idle');
    expect(guardian.drainEvents()).toEqual([]);
  });

  it('raises a warning when the boundary is crossed, then cools down', () => {
    const guardian = new Guardian({ coneDegrees: 200, warningCooldownSeconds: 10, calmSeconds: 0.4 });
    guardian.start();
    guardian.update({ yawDegrees: 40, deltaSeconds: 0.1 });
    guardian.update({ yawDegrees: 130, deltaSeconds: 0.1 });
    const events = guardian.drainEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatch(/Boundary reached/);
    expect(guardian.snapshot().state).toBe('warning');
    expect(guardian.snapshot().breachCount).toBe(1);
    // Inside the cooldown no second warning is emitted.
    guardian.update({ yawDegrees: 140, deltaSeconds: 0.1 });
    expect(guardian.drainEvents()).toEqual([]);
    // Calm frames clear the warning.
    guardian.update({ yawDegrees: 0, deltaSeconds: 0.6 });
    guardian.update({ yawDegrees: 0, deltaSeconds: 0.6 });
    expect(guardian.snapshot().state).toBe('monitoring');
    expect(guardian.snapshot().level).toBe('safe');
  });

  it('spends the motion budget on sustained fast turning', () => {
    // A slow scan (60°/s) must still fill the budget, so the threshold sits well below it.
    const guardian = new Guardian({ coneDegrees: 340, motionThresholdDegPerSecond: 20, motionBudgetSeconds: 2, warningCooldownSeconds: 30 });
    guardian.start();
    let yaw = 0;
    let events: string[] = [];
    for (let frame = 0; frame < 60; frame += 1) {
      // A steady left-right scan: 60° per second, always inside the cone.
      yaw = frame % 2 === 0 ? 0 : 6;
      guardian.update({ yawDegrees: yaw, deltaSeconds: 0.1 });
      events = events.concat(guardian.drainEvents());
    }
    expect(events.some((message) => /moved a lot/.test(message))).toBe(true);
    expect(guardian.snapshot().motionLoad).toBeGreaterThan(0);
  });

  it('ignores movement while paused and resets cleanly', () => {
    const guardian = new Guardian({ coneDegrees: 200 });
    guardian.start();
    guardian.pause(true);
    guardian.update({ yawDegrees: 150, deltaSeconds: 0.5 });
    expect(guardian.drainEvents()).toEqual([]);
    guardian.pause(false);
    guardian.reset();
    expect(guardian.snapshot().motionLoad).toBe(0);
    expect(guardian.snapshot().breachCount).toBe(0);
    guardian.stop();
    expect(guardian.snapshot().state).toBe('idle');
  });
});
