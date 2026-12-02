import { describe, expect, it } from 'vitest';
import { environmentLight, immersiveEnvironment, IMMERSIVE_ENVIRONMENTS, offlineEnvironments, overlayContrast } from '../src/spatial/environments';

describe('immersive environments', () => {
  it('catalogues the home spaces with a passthrough entry', () => {
    expect(IMMERSIVE_ENVIRONMENTS.length).toBeGreaterThanOrEqual(5);
    expect(immersiveEnvironment('aurora').name).toBe('Aurora');
    expect(immersiveEnvironment('nope').id).toBe('loft');
    expect(offlineEnvironments().some((environment) => environment.passthrough)).toBe(false);
  });

  it('scales light with exposure and keeps passthrough exposure intact', () => {
    const loft = immersiveEnvironment('loft');
    const camera = immersiveEnvironment('camera');
    expect(environmentLight(loft, 1)).toBeCloseTo(loft.ambient);
    expect(environmentLight(loft, 9)).toBeCloseTo(loft.ambient * 1.6);
    expect(environmentLight(camera, 1.2)).toBeCloseTo(1.2);
  });

  it('darkens the scrim as the room gets brighter', () => {
    expect(overlayContrast(0)).toBeCloseTo(0.18);
    expect(overlayContrast(255)).toBeCloseTo(0.62);
    expect(overlayContrast(Number.NaN)).toBeCloseTo(0.4007, 3);
  });
});
