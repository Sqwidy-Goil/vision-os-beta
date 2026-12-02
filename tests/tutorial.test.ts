import { describe, expect, it } from 'vitest';
import { TUTORIAL_STEPS, tutorialStepsFor } from '../src/core/tutorial';

describe('first-run tutorial', () => {
  it('has a step for every gesture the app ships', () => {
    const ids = TUTORIAL_STEPS.map((step) => step.id);
    for (const id of ['point', 'pinch', 'flick', 'fist', 'two-hands', 'palm']) expect(ids).toContain(id);
  });

  it('gives every step a title, an explanation and the exact action', () => {
    for (const step of TUTORIAL_STEPS) {
      expect(step.title.length).toBeGreaterThan(3);
      expect(step.body.length).toBeGreaterThan(20);
      expect(step.action.length).toBeGreaterThan(3);
      expect(['touch', 'hands', 'vr', 'any']).toContain(step.where);
    }
  });

  it('has no duplicate step ids', () => {
    expect(new Set(TUTORIAL_STEPS.map((step) => step.id)).size).toBe(TUTORIAL_STEPS.length);
  });

  it('drops the hand steps on a device without hand tracking', () => {
    const steps = tutorialStepsFor({ handTracking: false, vr: true });
    expect(steps.some((step) => step.where === 'hands')).toBe(false);
    expect(steps.length).toBeGreaterThan(2);
  });

  it('keeps the hand steps when tracking is available', () => {
    const steps = tutorialStepsFor({ handTracking: true, vr: true });
    expect(steps.length).toBe(TUTORIAL_STEPS.length);
  });
});
