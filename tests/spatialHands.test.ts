import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { Bone, DoubleSide, MeshStandardMaterial, Quaternion, SkinnedMesh, Vector3 } from 'three';
import { SpatialHands } from '../src/spatial/spatialHands';
import { mapCameraLandmarkToViewport } from '../src/tracking/handMapping';
import type { HandVisualPoint } from '../src/types';

const model = readFileSync(new URL('../public/models/hand-cc0.glb', import.meta.url));
const modelUrl = `data:model/gltf-binary;base64,${model.toString('base64')}`;

vi.stubGlobal('ProgressEvent', class {
  readonly type: string;
  readonly lengthComputable: boolean;
  readonly loaded: number;
  readonly total: number;
  constructor(type: string, init: { lengthComputable?: boolean; loaded?: number; total?: number } = {}) {
    this.type = type;
    this.lengthComputable = init.lengthComputable ?? false;
    this.loaded = init.loaded ?? 0;
    this.total = init.total ?? 0;
  }
});

function hand(offsetX = 0): HandVisualPoint[] {
  const points: Array<[number, number, number]> = [
    [0.50, 0.75, 0], [0.43, 0.68, -0.01], [0.38, 0.60, -0.02], [0.34, 0.52, -0.03], [0.32, 0.45, -0.04],
    [0.43, 0.55, -0.02], [0.42, 0.43, -0.03], [0.41, 0.34, -0.04], [0.40, 0.25, -0.05],
    [0.50, 0.52, -0.02], [0.50, 0.39, -0.03], [0.50, 0.29, -0.04], [0.50, 0.20, -0.05],
    [0.57, 0.54, -0.02], [0.58, 0.42, -0.03], [0.59, 0.33, -0.04], [0.60, 0.25, -0.05],
    [0.63, 0.58, -0.01], [0.66, 0.48, -0.02], [0.68, 0.40, -0.03], [0.69, 0.33, -0.04],
  ];
  return points.map(([x, y, z]) => ({ x: x + offsetX, y, z, visibility: 1 }));
}

function scaledHand(factor: number): HandVisualPoint[] {
  const points = hand();
  const wrist = points[0];
  return points.map((point) => ({
    ...point,
    x: wrist.x + (point.x - wrist.x) * factor,
    y: wrist.y + (point.y - wrist.y) * factor,
  }));
}

async function loadedHands(): Promise<SpatialHands> {
  const hands = new SpatialHands(modelUrl);
  await hands.ready;
  return hands;
}

describe('rigged spatial hands', () => {
  it('anchors the detailed hand and forearm once at the tracked wrist', async () => {
    const hands = await loadedHands();
    hands.update(
      { hands: [{ id: 1, handedness: 'Right', landmarks: hand(), pinching: false }] },
      new Quaternion(),
      new Vector3(1, 2, 3),
      { width: 800, height: 600 },
      { width: 640, height: 480 },
      70,
      'cover',
      0,
      false,
    );
    const anchor = hands.group.getObjectByName('hand-slot-0');
    expect(hands.group.visible).toBe(true);
    expect(hands.group.position.toArray()).toEqual([0, 0, 0]);
    expect(anchor?.position.x).toBeCloseTo(1);
    expect(anchor?.position.y).toBeCloseTo(1.37);
    expect(anchor?.position.z).toBeCloseTo(1.2);
    let meshes = 0;
    let bones = 0;
    anchor?.traverse((object) => {
      if (object instanceof SkinnedMesh) meshes += 1;
      if (object instanceof Bone) bones += 1;
    });
    expect(meshes).toBe(1);
    expect(bones).toBe(17);
    expect(anchor?.getObjectByName('forearm')).toBeDefined();
    hands.destroy();
  });

  it('poses finger bones from moving landmarks and supports both hands', async () => {
    const hands = await loadedHands();
    const first = hand();
    hands.update(
      { hands: [{ id: 1, handedness: 'Right', landmarks: first, pinching: false }] },
      new Quaternion(),
      new Vector3(),
      { width: 800, height: 600 },
      { width: 640, height: 480 },
      70,
    );
    const anchor = hands.group.getObjectByName('hand-slot-0');
    const finger = anchor?.getObjectByName('index_03');
    expect(finger).toBeInstanceOf(Bone);
    const before = (finger as Bone).quaternion.clone();
    const curled = hand();
    curled[8] = { ...curled[8], x: 0.46, y: 0.57, z: -0.08 };
    curled[7] = { ...curled[7], x: 0.47, y: 0.48, z: -0.09 };
    hands.update(
      { hands: [
        { id: 1, handedness: 'Right', landmarks: curled, pinching: true },
        { id: 2, handedness: 'Left', landmarks: hand(0.25), pinching: false },
      ] },
      new Quaternion(),
      new Vector3(),
      { width: 800, height: 600 },
      { width: 640, height: 480 },
      70,
    );
    expect((finger as Bone).quaternion.angleTo(before)).toBeGreaterThan(0.01);
    expect(hands.group.getObjectByName('hand-slot-1')?.visible).toBe(true);
    hands.destroy();
  });

  it('keeps each visual rig attached to its stable hand id when detector order reverses', async () => {
    const hands = await loadedHands();
    const args = [
      new Quaternion(),
      new Vector3(),
      { width: 800, height: 600 },
      { width: 640, height: 480 },
      70,
      'cover',
      0,
      false,
    ] as const;
    hands.update({ hands: [
      { id: 11, handedness: 'Left', landmarks: hand() },
      { id: 22, handedness: 'Right', landmarks: hand(0.25) },
    ] }, ...args);
    const rigs = (hands as unknown as { handRigs: Array<{ id: number; anchor: { position: { x: number } } }> }).handRigs;
    const firstId = rigs.find((rig) => rig.id === 11)!;
    const secondId = rigs.find((rig) => rig.id === 22)!;
    const firstX = firstId.anchor.position.x;
    const secondX = secondId.anchor.position.x;

    hands.update({ hands: [
      { id: 22, handedness: 'Right', landmarks: hand(0.25) },
      { id: 11, handedness: 'Left', landmarks: hand() },
    ] }, ...args);
    expect(firstId.id).toBe(11);
    expect(secondId.id).toBe(22);
    expect(firstId.anchor.position.x).toBeCloseTo(firstX);
    expect(secondId.anchor.position.x).toBeCloseTo(secondX);
    hands.destroy();
  });

  it('places the model fingertip on the tracked index landmark', async () => {
    const hands = await loadedHands();
    const landmarks = hand();
    const cameraQuaternion = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.4);
    const cameraPosition = new Vector3(1, 2, 3);
    const viewport = { width: 800, height: 600 };
    const camera = { width: 640, height: 480 };
    const fov = 70;
    hands.update(
      { hands: [{ id: 1, handedness: 'Right', landmarks, pinching: false }] },
      cameraQuaternion,
      cameraPosition,
      viewport,
      camera,
      fov,
      'cover',
      0,
      false,
    );

    const rig = (hands as unknown as {
      handRigs: Array<{ fingers: Array<{ bones: Bone[]; distalLength: number }> }>;
    }).handRigs[0];
    const finger = rig.fingers.find((candidate) => candidate.bones[0].name === 'index_01');
    expect(finger).toBeDefined();
    const distal = finger!.bones[2];
    const anchor = hands.group.getObjectByName('hand-slot-0')!;
    anchor.updateWorldMatrix(true, true);
    const actual = distal.getWorldPosition(new Vector3());
    const direction = new Vector3(0, 1, 0).applyQuaternion(distal.getWorldQuaternion(new Quaternion()));
    actual.addScaledVector(direction, finger!.distalLength * distal.scale.y * anchor.scale.x);

    const mapped = mapCameraLandmarkToViewport(landmarks[8], camera, viewport, 'cover', 0, false)!;
    const planeHeight = 2 * Math.tan(fov * Math.PI / 360) * 1.8;
    const planeWidth = planeHeight * viewport.width / viewport.height;
    const depth = Math.max(-0.14, Math.min(0.14, (landmarks[8].z ?? 0) * 0.35));
    const expected = new Vector3(
      (mapped.x / viewport.width - 0.5) * planeWidth,
      (0.5 - mapped.y / viewport.height) * planeHeight,
      -1.8 + depth,
    ).applyQuaternion(cameraQuaternion).add(cameraPosition);
    expect(actual.distanceTo(expected)).toBeLessThan(0.0001);
    hands.destroy();
  });

  it('updates the rendered hand scale from the tracked palm size', async () => {
    const hands = await loadedHands();
    const args = [
      new Quaternion(),
      new Vector3(),
      { width: 800, height: 600 },
      { width: 640, height: 480 },
      70,
    ] as const;
    hands.update({ hands: [{ id: 1, handedness: 'Right', landmarks: scaledHand(0.35) }] }, ...args);
    const anchor = hands.group.getObjectByName('hand-slot-0')!;
    const smallerScale = anchor.scale.x;
    hands.update({ hands: [{ id: 1, handedness: 'Right', landmarks: scaledHand(0.55) }] }, ...args);
    expect(smallerScale).toBeGreaterThanOrEqual(0.08);
    expect(smallerScale).toBeLessThan(2.2);
    expect(anchor.scale.x).toBeGreaterThan(smallerScale * 1.4);
    expect(anchor.scale.x).toBeLessThan(2.2);
    hands.destroy();
  });

  it('renders MediaPipe hand landmarks when visibility is reported as zero', async () => {
    const hands = await loadedHands();
    const landmarks = hand().map((point) => ({ ...point, visibility: 0 }));
    hands.update(
      { hands: [{ id: 1, handedness: 'Right', landmarks, pinching: false }] },
      new Quaternion(),
      new Vector3(),
      { width: 800, height: 600 },
      { width: 640, height: 480 },
      70,
    );
    expect(hands.group.visible).toBe(true);
    expect(hands.group.getObjectByName('hand-slot-0')?.visible).toBe(true);
    hands.destroy();
  });

  it('applies the selected realistic skin material', async () => {
    const hands = await loadedHands();
    hands.setColor('brown');
    hands.update(
      { hands: [{ id: 1, handedness: 'Right', landmarks: hand(), pinching: false }] },
      new Quaternion(),
      new Vector3(),
      { width: 800, height: 600 },
      { width: 640, height: 480 },
      70,
    );
    const mesh = hands.group.getObjectByName('hand-slot-0')?.getObjectByProperty('isSkinnedMesh', true) as SkinnedMesh;
    expect(mesh.material).toBeInstanceOf(MeshStandardMaterial);
    expect((mesh.material as MeshStandardMaterial).side).toBe(DoubleSide);
    expect((mesh.material as MeshStandardMaterial).color.getHexString()).toBe('7d4b33');
    hands.destroy();
  });
});
