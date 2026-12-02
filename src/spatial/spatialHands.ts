import {
  Bone,
  Color,
  DirectionalLight,
  DoubleSide,
  Group,
  HemisphereLight,
  Matrix4,
  MeshStandardMaterial,
  Object3D,
  Quaternion,
  SkinnedMesh,
  Vector3,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { getHandColor } from '../core/theme';
import type { HandColorId, HandVisualPoint } from '../types';
import { mapCameraLandmarkToViewport, type CameraDimensions, type CameraFit } from '../tracking/handMapping';

export interface SpatialHandObservation {
  id: number;
  handedness?: string;
  landmarks: HandVisualPoint[];
  pinching?: boolean;
}

export interface SpatialHandFrame {
  hands: SpatialHandObservation[];
}

interface RestBone {
  position: Vector3;
  quaternion: Quaternion;
  worldPosition: Vector3;
  worldQuaternion: Quaternion;
}

interface FingerRig {
  bones: Bone[];
  rest: RestBone[];
  landmarks: [number, number, number, number];
  distalLength: number;
}

interface HandRig {
  id: number | null;
  lastSeen: number;
  anchor: Group;
  model: Group;
  hand: Bone;
  handQuaternion: Quaternion;
  fingers: FingerRig[];
  material: MeshStandardMaterial;
}

const FINGERS: ReadonlyArray<{ name: string; landmarks: [number, number, number, number] }> = [
  { name: 'thumb', landmarks: [1, 2, 3, 4] },
  { name: 'index', landmarks: [5, 6, 7, 8] },
  { name: 'middle', landmarks: [9, 10, 11, 12] },
  { name: 'ring', landmarks: [13, 14, 15, 16] },
  { name: 'pinky', landmarks: [17, 18, 19, 20] },
];

const HAND_DISTANCE = 1.8;
const UP = new Vector3(0, 1, 0);

function palmBasis(points: ReadonlyArray<Vector3 | null | undefined>): Quaternion | null {
  const wrist = points[0];
  const index = points[5];
  const pinky = points[17];
  const middle = points[9];
  if (!wrist || !index || !pinky || !middle) return null;
  const y = middle.clone().sub(wrist);
  const x = pinky.clone().sub(index);
  if (y.lengthSq() < 1e-10 || x.lengthSq() < 1e-10) return null;
  y.normalize();
  x.addScaledVector(y, -x.dot(y)).normalize();
  const z = new Vector3().crossVectors(x, y);
  if (z.lengthSq() < 1e-10) return null;
  z.normalize();
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, z));
}

function restBone(bone: Bone): RestBone {
  const position = bone.getWorldPosition(new Vector3());
  const worldQuaternion = bone.getWorldQuaternion(new Quaternion());
  return {
    position: bone.position.clone(),
    quaternion: bone.quaternion.clone(),
    worldPosition: position,
    worldQuaternion,
  };
}

export class SpatialHands {
  readonly group = new Group();
  private modelsVisible = true;
  readonly ready: Promise<void>;
  private readonly loader = new GLTFLoader();
  private readonly handRigs: HandRig[] = [];
  private readonly lighting = new Group();
  private source: Group | null = null;
  private restWrist = new Vector3();
  private restBasis = new Quaternion();
  private restPalmWidth = 1;
  private restPalmLength = 1;
  private color: HandColorId = 'beige';
  private disposed = false;

  constructor(modelUrl = `${import.meta.env.BASE_URL}models/hand-cc0.glb`, onError?: (message: string) => void) {
    const hemisphere = new HemisphereLight(0xffffff, 0x6d4b3c, 1.8);
    const key = new DirectionalLight(0xfff1e6, 2.2);
    key.position.set(-2, 3, 4);
    const target = new Object3D();
    key.target = target;
    this.lighting.add(hemisphere, key, target);
    this.group.add(this.lighting);
    this.group.visible = false;
    this.ready = this.loader.loadAsync(modelUrl).then((gltf) => {
      if (this.disposed) return;
      this.source = gltf.scene;
      this.prepareTemplate(gltf.scene);
      for (let index = 0; index < 2; index += 1) this.handRigs.push(this.createHandRig(index));
      this.setColor(this.color);
    }).catch((error: unknown) => {
      this.group.visible = false;
      onError?.(`The detailed hand model could not load: ${error instanceof Error ? error.message : 'unknown model error'}.`);
    });
  }

  hide(): void {
    this.group.visible = false;
  }

  /**
   * Draw or hide the 3D hand models. Hand navigation keeps working either way: the cursor dot
   * and every gesture come from the landmarks, not from the mesh.
   */
  setVisible(visible: boolean): void {
    this.modelsVisible = visible;
    if (!visible) this.group.visible = false;
  }

  get visible(): boolean {
    return this.modelsVisible;
  }

  setColor(id: HandColorId): void {
    this.color = id;
    const definition = getHandColor(id);
    for (const rig of this.handRigs) {
      rig.material.color.set(definition.color);
      rig.material.emissive.set(definition.color).multiplyScalar(0.07);
    }
  }

  update(
    frame: SpatialHandFrame | null,
    cameraQuaternion: Quaternion,
    cameraPosition: Vector3,
    viewport: { width: number; height: number },
    camera: CameraDimensions,
    fov: number,
    fit: CameraFit = 'cover',
    sourceAngle = 0,
    mirror = true,
  ): void {
    if (!frame?.hands.length || !this.handRigs.length) {
      this.hide();
      return;
    }
    const planeHeight = 2 * Math.tan(fov * Math.PI / 360) * HAND_DISTANCE;
    const planeWidth = planeHeight * viewport.width / Math.max(1, viewport.height);
    const now = performance.now();
    const usedRigs = new Set<HandRig>();
    let visibleRigs = 0;
    this.handRigs.forEach((rig) => { rig.anchor.visible = false; });
    for (const observation of frame.hands.slice(0, 2)) {
      let rig = this.handRigs.find((candidate) => candidate.id === observation.id);
      if (!rig) {
        rig = this.handRigs
          .filter((candidate) => !usedRigs.has(candidate))
          .sort((a, b) => a.lastSeen - b.lastSeen)[0];
      }
      if (!rig || observation.landmarks.length < 21) continue;
      rig.id = observation.id;
      rig.lastSeen = now;
      usedRigs.add(rig);
      const points = observation.landmarks.map((point) => {
        const mapped = mapCameraLandmarkToViewport(point, camera, viewport, fit, sourceAngle, mirror);
        if (!mapped) return null;
        const depth = Math.max(-0.14, Math.min(0.14, (point.z ?? 0) * 0.35));
        return new Vector3(
          (mapped.x / Math.max(1, viewport.width) - 0.5) * planeWidth,
          (0.5 - mapped.y / Math.max(1, viewport.height)) * planeHeight,
          -HAND_DISTANCE + depth,
        );
      });
      const targetBasis = palmBasis(points);
      const wrist = points[0];
      if (!targetBasis || !wrist) continue;
      const index = points[5];
      const pinky = points[17];
      const middle = points[9];
      if (!index || !pinky || !middle) continue;
      const widthScale = index.distanceTo(pinky) / this.restPalmWidth;
      const lengthScale = wrist.distanceTo(middle) / this.restPalmLength;
      const scale = Math.max(0.08, Math.min(2.2, (widthScale + lengthScale) * 0.5));
      const palmOrientation = targetBasis.clone().multiply(this.restBasis.clone().invert());
      rig.anchor.visible = true;
      rig.anchor.position.copy(wrist).applyQuaternion(cameraQuaternion).add(cameraPosition);
      rig.anchor.quaternion.copy(cameraQuaternion).multiply(palmOrientation);
      rig.anchor.scale.setScalar(scale);
      const inverseOrientation = palmOrientation.clone().invert();
      const modelPoints = points.map((point) => point
        ? point.clone()
          .sub(wrist)
          .applyQuaternion(inverseOrientation)
          .applyQuaternion(rig.handQuaternion.clone().invert())
          .divideScalar(scale)
        : null);
      this.poseFingers(rig, modelPoints);
      rig.model.updateMatrixWorld(true);
      visibleRigs += 1;
    }
    this.group.visible = this.modelsVisible && visibleRigs > 0;
    this.lighting.position.copy(cameraPosition);
    this.lighting.quaternion.copy(cameraQuaternion);
  }

  destroy(): void {
    this.disposed = true;
    const geometries = new Set<SkinnedMesh['geometry']>();
    for (const rig of this.handRigs) {
      rig.model.traverse((object) => {
        if (object instanceof SkinnedMesh) geometries.add(object.geometry);
      });
      rig.material.dispose();
      rig.anchor.removeFromParent();
    }
    if (this.source) this.source.traverse((object) => {
      if (object instanceof SkinnedMesh) geometries.add(object.geometry);
    });
    geometries.forEach((geometry) => geometry.dispose());
    this.group.removeFromParent();
  }

  private prepareTemplate(source: Group): void {
    source.updateMatrixWorld(true);
    const hand = source.getObjectByName('hand');
    const forearm = source.getObjectByName('forearm');
    if (!(hand instanceof Bone) || !(forearm instanceof Bone)) throw new Error('The hand model has no compatible wrist rig.');
    const positions = new Map<number, Vector3>();
    for (const [index, name] of [[0, 'hand'], [5, 'index_01'], [9, 'middle_01'], [17, 'pinky_01']] as const) {
      const bone = source.getObjectByName(name);
      if (!(bone instanceof Bone)) throw new Error(`The hand model is missing ${name}.`);
      positions.set(index, bone.getWorldPosition(new Vector3()));
    }
    const palmPoints: Vector3[] = [];
    palmPoints[0] = positions.get(0)!;
    palmPoints[5] = positions.get(5)!;
    palmPoints[9] = positions.get(9)!;
    palmPoints[17] = positions.get(17)!;
    this.restWrist.copy(palmPoints[0]);
    this.restPalmWidth = palmPoints[5].distanceTo(palmPoints[17]);
    this.restPalmLength = palmPoints[0].distanceTo(palmPoints[9]);
    const basis = palmBasis(palmPoints);
    if (!basis || this.restPalmWidth < 0.001 || this.restPalmLength < 0.001) throw new Error('The hand model has an invalid palm rig.');
    this.restBasis.copy(basis);
  }

  private createHandRig(index: number): HandRig {
    if (!this.source) throw new Error('The hand model is not loaded.');
    const model = cloneSkeleton(this.source) as Group;
    const anchor = new Group();
    anchor.name = `hand-slot-${index}`;
    model.position.copy(this.restWrist).multiplyScalar(-1);
    anchor.add(model);
    this.group.add(anchor);
    const hand = model.getObjectByName('hand');
    const forearm = model.getObjectByName('forearm');
    if (!(hand instanceof Bone) || !(forearm instanceof Bone)) throw new Error('The cloned hand model has no compatible wrist rig.');
    const handQuaternion = hand.getWorldQuaternion(new Quaternion());
    const color = getHandColor(this.color).color;
    const material = new MeshStandardMaterial({
      color: new Color(color),
      roughness: 0.72,
      metalness: 0,
      emissive: new Color(color).multiplyScalar(0.07),
      emissiveIntensity: 0.7,
      side: DoubleSide,
    });
    model.traverse((object) => {
      if (object instanceof SkinnedMesh) {
        object.material = material;
        object.frustumCulled = false;
        object.renderOrder = 10;
      }
    });
    const fingers = FINGERS.map((finger): FingerRig => {
      const bones: Bone[] = [];
      const rest: RestBone[] = [];
      for (let segment = 1; segment <= 3; segment += 1) {
        const bone = model.getObjectByName(`${finger.name}_0${segment}`);
        if (!(bone instanceof Bone)) throw new Error(`The hand model is missing ${finger.name}_0${segment}.`);
        bones.push(bone);
        rest.push(restBone(bone));
      }
      return { bones, rest, landmarks: finger.landmarks, distalLength: this.measureDistalLength(model, bones[2]) };
    });
    anchor.visible = false;
    return { id: null, lastSeen: 0, anchor, model, hand, handQuaternion, fingers, material };
  }

  private measureDistalLength(model: Group, bone: Bone): number {
    model.updateMatrixWorld(true);
    const origin = bone.getWorldPosition(new Vector3());
    const direction = UP.clone().applyQuaternion(bone.getWorldQuaternion(new Quaternion())).normalize();
    let length = 0;
    model.traverse((object) => {
      if (!(object instanceof SkinnedMesh)) return;
      const boneIndex = object.skeleton.bones.indexOf(bone);
      if (boneIndex < 0) return;
      const position = object.geometry.getAttribute('position');
      const skinIndex = object.geometry.getAttribute('skinIndex');
      const skinWeight = object.geometry.getAttribute('skinWeight');
      const vertex = new Vector3();
      for (let index = 0; index < position.count; index += 1) {
        let influence = 0;
        for (let slot = 0; slot < 4; slot += 1) {
          if (skinIndex.getComponent(index, slot) === boneIndex) influence = Math.max(influence, skinWeight.getComponent(index, slot));
        }
        if (influence < 0.15) continue;
        vertex.fromBufferAttribute(position, index).applyMatrix4(object.matrixWorld);
        length = Math.max(length, vertex.sub(origin).dot(direction));
      }
    });
    return Math.max(length, 0.001);
  }

  private poseFingers(rig: HandRig, points: Array<Vector3 | null>): void {
    const handInverse = rig.handQuaternion.clone().invert();
    for (const finger of rig.fingers) {
      finger.bones.forEach((bone, index) => {
        bone.scale.set(1, 1, 1);
        if (index > 0) bone.position.copy(finger.rest[index].position);
      });
      const targets = finger.landmarks.map((index) => points[index]);
      if (targets.some((point) => !point)) continue;
      const typedTargets = targets as Vector3[];
      finger.bones[0].position.copy(typedTargets[0]);
      let parentWorld = new Quaternion();
      for (let segment = 0; segment < finger.bones.length; segment += 1) {
        const direction = typedTargets[segment + 1].clone().sub(typedTargets[segment]);
        const distance = direction.length();
        if (distance < 1e-6) continue;
        direction.normalize();
        const rest = finger.rest[segment];
        const restWorld = rest.worldQuaternion.clone().premultiply(handInverse);
        const restDirection = UP.clone().applyQuaternion(restWorld).normalize();
        const swing = new Quaternion().setFromUnitVectors(restDirection, direction);
        const desiredWorld = swing.multiply(restWorld);
        finger.bones[segment].quaternion.copy(parentWorld.clone().invert().multiply(desiredWorld));
        if (segment < finger.bones.length - 1) {
          finger.bones[segment + 1].position.copy(finger.rest[segment + 1].position).normalize().multiplyScalar(distance);
        } else {
          finger.bones[segment].scale.y = distance / finger.distalLength;
        }
        parentWorld = desiredWorld;
      }
    }
  }
}
