import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import { RotatedVideoFrame } from '../core/cameraFrame';
import { normalizeSourceAngle } from '../core/cameraPresentation';
import { applyPinchHysteresis } from './handMapping';

export type Handedness = 'Left' | 'Right' | 'Unknown';

export interface HandObservation {
  id: number;
  handedness: Handedness;
  landmarks: NormalizedLandmark[];
  pinchDistance: number | null;
  pinching: boolean;
}

export interface HandTrackingResult {
  hands: HandObservation[];
  landmarks: NormalizedLandmark[][];
  pinchDistances: Array<number | null>;
  pinchDistance: number | null;
  pinching: boolean;
  sequence: number;
  updatedAt: number;
}

interface TrackedHand {
  id: number;
  handedness: Handedness;
  wrist: NormalizedLandmark;
  pinching: boolean;
}

const MODEL_URL = `${import.meta.env.BASE_URL}models/hand_landmarker.task`;
const WASM_PATH = `${import.meta.env.BASE_URL}mediapipe/wasm`;
const PINCH_ENTER_DISTANCE = 0.05;
const PINCH_RELEASE_DISTANCE = 0.09;

function emptyResult(sequence = 0, updatedAt = 0): HandTrackingResult {
  return { hands: [], landmarks: [], pinchDistances: [], pinchDistance: null, pinching: false, sequence, updatedAt };
}

function handednessOf(value: string | undefined): Handedness {
  return value === 'Left' || value === 'Right' ? value : 'Unknown';
}

export function measurePinchDistance(hand: NormalizedLandmark[], sourceWidth: number, sourceHeight: number): number | null {
  const thumb = hand[4];
  const index = hand[8];
  if (!thumb || !index || sourceWidth <= 0 || sourceHeight <= 0) return null;
  const distance = Math.hypot(
    (thumb.x - index.x) * sourceWidth,
    (thumb.y - index.y) * sourceHeight,
    (thumb.z - index.z) * sourceWidth * 0.35,
  );
  return Number.isFinite(distance) ? distance / sourceWidth : null;
}

export class HandObservationTracker {
  private tracked: TrackedHand[] = [];
  private nextId = 1;

  update(
    landmarks: NormalizedLandmark[][],
    handednesses: Array<Array<{ categoryName?: string }>>,
    sourceWidth: number,
    sourceHeight: number,
  ): HandObservation[] {
    const candidates: Array<{ current: number; previous: number; score: number }> = [];
    const aspect = sourceWidth / Math.max(1, sourceHeight);
    landmarks.forEach((hand, current) => {
      const wrist = hand[0];
      if (!wrist) return;
      this.tracked.forEach((previous, index) => {
        const distance = Math.hypot((wrist.x - previous.wrist.x) * aspect, wrist.y - previous.wrist.y);
        const handedness = handednessOf(handednesses[current]?.[0]?.categoryName);
        const handednessPenalty = handedness === previous.handedness ? 0 : 0.65;
        candidates.push({ current, previous: index, score: distance + handednessPenalty });
      });
    });
    candidates.sort((a, b) => a.score - b.score);
    const matchedCurrent = new Set<number>();
    const matchedPrevious = new Set<number>();
    const matches = new Map<number, TrackedHand>();
    for (const candidate of candidates) {
      if (candidate.score > 0.45 || matchedCurrent.has(candidate.current) || matchedPrevious.has(candidate.previous)) continue;
      const previous = this.tracked[candidate.previous];
      matches.set(candidate.current, previous);
      matchedCurrent.add(candidate.current);
      matchedPrevious.add(candidate.previous);
    }

    const next: TrackedHand[] = [];
    const observations: HandObservation[] = [];
    landmarks.forEach((hand, index) => {
      const wrist = hand[0];
      if (!wrist) return;
      const handedness = handednessOf(handednesses[index]?.[0]?.categoryName);
      const tracked = matches.get(index) ?? { id: this.nextId++, handedness, wrist, pinching: false };
      const pinchDistance = measurePinchDistance(hand, sourceWidth, sourceHeight);
      const pinching = applyPinchHysteresis(pinchDistance, tracked.pinching, PINCH_ENTER_DISTANCE, PINCH_RELEASE_DISTANCE);
      tracked.handedness = handedness;
      tracked.wrist = { ...wrist };
      tracked.pinching = pinching;
      next.push(tracked);
      observations.push({ id: tracked.id, handedness, landmarks: hand, pinchDistance, pinching });
    });
    this.tracked = next;
    return observations;
  }

  reset(): void {
    this.tracked = [];
    this.nextId = 1;
  }
}

export class HandTracker {
  private landmarker: HandLandmarker | null = null;
  private loading: Promise<void> | null = null;
  private loadingGeneration = 0;
  private lastVideoTime = -1;
  private lastDetectionTime = -Infinity;
  private lastInferenceTimestamp = -Infinity;
  private minDetectionInterval = 80;
  private resultSequence = 0;
  private generation = 0;
  private disposed = false;
  private readonly observations = new HandObservationTracker();
  private readonly rotatedFrame = new RotatedVideoFrame();
  private lastSourceAngle = 0;
  active = false;
  lastResult: HandTrackingResult = emptyResult();

  constructor(private readonly onStatus: (message: string, error?: boolean) => void) {}

  get available(): boolean {
    return typeof WebAssembly !== 'undefined';
  }

  async enable(): Promise<boolean> {
    if (this.disposed) return false;
    if (!this.available) {
      this.onStatus('Hand tracking needs WebAssembly, which is unavailable.', true);
      return false;
    }
    if (this.active) return true;
    if (this.landmarker) {
      this.active = true;
      this.onStatus('Hand tracking active. Show one hand to the tracking camera.');
      return true;
    }
    const generation = this.generation;
    this.onStatus('Loading the local hand model…');
    if (!this.loading || this.loadingGeneration !== generation) {
      this.loadingGeneration = generation;
      this.loading = this.load(generation);
    }
    const loading = this.loading;
    try {
      await loading;
      if (generation !== this.generation || this.disposed) return false;
      this.active = true;
      if (this.loading === loading) this.loading = null;
      this.onStatus('Hand tracking active. Show one hand to the tracking camera.');
      return true;
    } catch (error) {
      if (this.loading === loading) this.loading = null;
      if (generation !== this.generation || this.disposed) return false;
      this.onStatus(`Hand tracking could not start: ${error instanceof Error ? error.message : 'model unavailable'}. Hand navigation is unavailable.`, true);
      return false;
    }
  }

  private async load(generation: number): Promise<void> {
    const vision = await FilesetResolver.forVisionTasks(WASM_PATH);
    const options = {
      runningMode: 'VIDEO' as const,
      numHands: 2,
      minHandDetectionConfidence: 0.5,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    };
    let landmarker: HandLandmarker;
    try {
      landmarker = await HandLandmarker.createFromOptions(vision, {
        ...options,
        baseOptions: { modelAssetPath: MODEL_URL, delegate: 'GPU' },
      });
    } catch {
      landmarker = await HandLandmarker.createFromOptions(vision, {
        ...options,
        baseOptions: { modelAssetPath: MODEL_URL, delegate: 'CPU' },
      });
    }
    if (generation !== this.generation || this.disposed) {
      landmarker.close();
      throw new Error('Hand tracking request cancelled.');
    }
    this.landmarker = landmarker;
  }

  disable(): void {
    this.generation += 1;
    this.active = false;
    this.lastVideoTime = -1;
    this.lastDetectionTime = -Infinity;
    this.lastInferenceTimestamp = -Infinity;
    this.minDetectionInterval = 80;
    this.observations.reset();
    this.lastResult = emptyResult(++this.resultSequence, performance.now());
    this.onStatus('Hand tracking off.');
  }

  detect(video: HTMLVideoElement, sourceAngle = 0): HandTrackingResult {
    if (!this.active || !this.landmarker || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return this.lastResult;
    sourceAngle = normalizeSourceAngle(sourceAngle);
    if (sourceAngle !== this.lastSourceAngle) {
      this.lastSourceAngle = sourceAngle;
      this.lastVideoTime = -1;
      this.observations.reset();
      this.lastResult = emptyResult(++this.resultSequence, performance.now());
    }
    if (video.currentTime < this.lastVideoTime) this.lastVideoTime = -1;
    if (video.currentTime === this.lastVideoTime) return this.lastResult;
    this.lastVideoTime = video.currentTime;
    const now = performance.now();
    if (now - this.lastDetectionTime < this.minDetectionInterval) return this.lastResult;
    this.lastDetectionTime = now;
    const timestamp = Math.max(now, this.lastInferenceTimestamp + 100);
    this.lastInferenceTimestamp = timestamp;
    const started = now;
    try {
      const rotated = sourceAngle === 0 ? null : this.rotatedFrame.get(video, sourceAngle);
      if (sourceAngle !== 0 && !rotated) return this.lastResult;
      const input = rotated?.canvas ?? video;
      const sourceWidth = rotated?.width ?? video.videoWidth ?? 1;
      const sourceHeight = rotated?.height ?? video.videoHeight ?? 1;
      const result = this.landmarker.detectForVideo(input, timestamp);
      this.minDetectionInterval = Math.min(250, Math.max(80, (performance.now() - started) * 1.5));
      const hands = this.observations.update(
        result.landmarks,
        result.handednesses,
        sourceWidth,
        sourceHeight,
      );
      const pinchDistances = hands.map((hand) => hand.pinchDistance);
      this.lastResult = {
        hands,
        landmarks: result.landmarks,
        pinchDistances,
        pinchDistance: pinchDistances[0] ?? null,
        pinching: hands[0]?.pinching ?? false,
        sequence: ++this.resultSequence,
        updatedAt: performance.now(),
      };
    } catch (error) {
      this.active = false;
      this.observations.reset();
      this.lastVideoTime = -1;
      this.lastResult = emptyResult(++this.resultSequence, performance.now());
      this.onStatus(`Hand tracking stopped: ${error instanceof Error ? error.message : 'inference failed'}.`, true);
    }
    return this.lastResult;
  }

  dispose(): void {
    this.generation += 1;
    this.disposed = true;
    this.active = false;
    this.observations.reset();
    this.landmarker?.close();
    this.landmarker = null;
  }
}
