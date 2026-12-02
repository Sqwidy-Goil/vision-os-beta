/**
 * QuestRuntime — unit tests.
 *
 * The runtime is the single place that turns live frame signals into viewer geometry, a comfort
 * vignette, a guardian state and a performance tier. These tests pin that wiring down so a change
 * in one of the pure modules cannot silently break the renderer.
 */

import { describe, expect, it } from 'vitest';
import { QuestRuntime, applyMotionGain, comfortIpd } from '../src/spatial/questRuntime';

const baseInput = {
  yawDegrees: 0,
  rotationDegPerSecond: 0,
  frameTimeMs: 16.7,
  vrActive: true,
};

describe('quest runtime', () => {
  it('derives eye geometry from the selected viewer profile', () => {
    const runtime = new QuestRuntime();
    runtime.configure({ viewerProfile: 'cardboard-v2' });
    const eye = runtime.eyeGeometry(1.6);
    expect(eye.ipd).toBe(60);
    expect(eye.distortion).toBeCloseTo(0.441, 3);
    expect(eye.fov).toBeGreaterThan(40);
    expect(eye.fov).toBeLessThan(110);
  });

  it('switches geometry when the viewer changes', () => {
    const runtime = new QuestRuntime();
    runtime.configure({ viewerProfile: 'box-wide' });
    const wide = runtime.eyeGeometry(1.6);
    runtime.configure({ viewerProfile: 'cardboard-v1' });
    const narrow = runtime.eyeGeometry(1.6);
    expect(wide.fov).toBeGreaterThan(narrow.fov);
    expect(wide.ipd).toBe(64);
    expect(narrow.ipd).toBe(60);
  });

  it('applies stereo comfort to the eye separation', () => {
    expect(comfortIpd(60, false)).toBe(60);
    expect(comfortIpd(60, true)).toBeLessThan(60);
    expect(comfortIpd(60, true)).toBeGreaterThanOrEqual(50);
  });

  it('scales motion by the gain and clamps it', () => {
    expect(applyMotionGain(100, 1)).toBe(100);
    expect(applyMotionGain(100, 0.5)).toBe(50);
    expect(applyMotionGain(100, 99)).toBe(150);
    expect(applyMotionGain(100, 0)).toBe(30);
  });

  it('shows no vignette outside VR', () => {
    const runtime = new QuestRuntime();
    runtime.configure({ vignetteComfort: 'strong' });
    const result = runtime.step({ ...baseInput, vrActive: false, rotationDegPerSecond: 400 });
    expect(result.vignette).toBe(0);
    expect(result.guardian).toBeNull();
  });

  it('ramps the vignette with the rotation rate in VR', () => {
    const runtime = new QuestRuntime();
    runtime.configure({ vignetteComfort: 'strong' });
    const slow = runtime.step({ ...baseInput, rotationDegPerSecond: 10 });
    const fast = runtime.step({ ...baseInput, rotationDegPerSecond: 400 });
    expect(slow.vignette).toBe(0);
    expect(fast.vignette).toBeGreaterThan(0.5);
  });

  it('runs the guardian only while VR is active', () => {
    const runtime = new QuestRuntime();
    runtime.configure({ guardianEnabled: true, guardianConeDegrees: 120 });
    const vr = runtime.step({ ...baseInput, yawDegrees: 170 });
    expect(vr.guardian).not.toBeNull();
    expect(vr.guardian?.state).toBe('warning');
    expect(vr.guardianWarning).toContain('Boundary');
    const flat = runtime.step({ ...baseInput, vrActive: false, yawDegrees: 170 });
    expect(flat.guardian).toBeNull();
    expect(runtime.guardianSnapshot.state).toBe('idle');
  });

  it('does not raise the guardian when it is disabled', () => {
    const runtime = new QuestRuntime();
    runtime.configure({ guardianEnabled: false, guardianConeDegrees: 120 });
    const result = runtime.step({ ...baseInput, yawDegrees: 175 });
    expect(result.guardian).toBeNull();
    expect(result.guardianWarning).toBeNull();
  });

  it('reports a performance tier for the frame time', () => {
    const runtime = new QuestRuntime();
    const slow = runtime.step({ ...baseInput, frameTimeMs: 60 });
    expect(['low', 'survival']).toContain(slow.performance.tier);
    for (let frame = 0; frame < 80; frame += 1) runtime.step({ ...baseInput, frameTimeMs: 12 });
    expect(runtime.currentTier).toBe('high');
    expect(runtime.step({ ...baseInput, frameTimeMs: 12 }).performance.pixelRatio).toBeGreaterThan(0.9);
  });

  it('resets every subsystem', () => {
    const runtime = new QuestRuntime();
    runtime.configure({ guardianEnabled: true, guardianConeDegrees: 120 });
    runtime.step({ ...baseInput, yawDegrees: 175 });
    expect(runtime.guardianSnapshot.state).toBe('warning');
    runtime.reset();
    expect(runtime.guardianSnapshot.state).toBe('idle');
    expect(runtime.currentTier).toBe('balanced');
  });
});
