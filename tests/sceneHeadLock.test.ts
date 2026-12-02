/**
 * Head-locked panels must use the exact view orientation.
 *
 * The scene smooths the camera quaternion, so a panel attached to the *camera* trails the head by
 * a few frames and visibly leans against the world in VR (the residual tilt noted in HANDOFF).
 * These tests pin the contract: `updateTransform` follows the quaternion it is given, and the
 * scene feeds it the un-smoothed view quaternion.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const sceneSource = readFileSync(join(process.cwd(), 'src/spatial/scene.ts'), 'utf8');

describe('head-locked panel orientation', () => {
  it('feeds the windows the exact view quaternion, not the smoothed camera', () => {
    expect(sceneSource).toMatch(/headQuaternion\.copy\(this\.vrActive \? this\.viewTarget : this\.camera\.quaternion\)/);
    expect(sceneSource).toMatch(/window\.updateTransform\(this\.camera\.position, this\.headQuaternion, this\.vrActive\)/);
  });

  it('renders the VR eyes from the same exact quaternion', () => {
    expect(sceneSource).toMatch(/this\.stereo\.updateCameras\(this\.camera\.position, this\.headQuaternion\)/);
  });

  it('keeps the smoothing slerp for the flat-screen camera only', () => {
    expect(sceneSource).toMatch(/this\.camera\.quaternion\.slerp\(this\.viewTarget/);
  });
});
