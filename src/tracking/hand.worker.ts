import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { normalizeSourceAngle } from '../core/cameraPresentation';

interface InitMessage {
  type: 'init';
  modelUrl: string;
  wasmPath: string;
}

interface DetectMessage {
  type: 'detect';
  id: number;
  timestamp: number;
  bitmap: ImageBitmap;
  sourceAngle: number;
}

type WorkerRequest = InitMessage | DetectMessage;

let landmarker: HandLandmarker | null = null;
let loading: Promise<void> | null = null;
let lastVideoTimestamp = -Infinity;

async function getLandmarker(message: InitMessage): Promise<HandLandmarker> {
  if (landmarker) return landmarker;
  if (!loading) {
    loading = (async () => {
      const wasmPath = `${message.wasmPath.replace(/\/$/, '')}/`;
      const loader = await import(/* @vite-ignore */ `${wasmPath}vision_wasm_module_internal.js`) as { default: unknown };
      (self as unknown as { ModuleFactory: unknown }).ModuleFactory = loader.default;
      (self as unknown as { importScripts: (...urls: string[]) => void }).importScripts = () => undefined;
      const vision = await FilesetResolver.forVisionTasks(message.wasmPath, true);
      const options = {
        runningMode: 'VIDEO' as const,
        numHands: 2,
        minHandDetectionConfidence: 0.5,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      };
      try {
        landmarker = await HandLandmarker.createFromOptions(vision, {
          ...options,
          baseOptions: { modelAssetPath: message.modelUrl, delegate: 'GPU' },
        });
      } catch {
        landmarker = await HandLandmarker.createFromOptions(vision, {
          ...options,
          baseOptions: { modelAssetPath: message.modelUrl, delegate: 'CPU' },
        });
      }
    })().catch((error: unknown) => {
      loading = null;
      throw error;
    });
  }
  await loading;
  if (!landmarker) throw new Error('Hand model did not initialize.');
  return landmarker;
}

function rotatedInput(bitmap: ImageBitmap, sourceAngle: number): { input: ImageBitmap | OffscreenCanvas; width: number; height: number } {
  const angle = normalizeSourceAngle(sourceAngle);
  if (angle === 0) return { input: bitmap, width: bitmap.width, height: bitmap.height };
  const quarterTurn = angle === 90 || angle === 270;
  const canvas = new OffscreenCanvas(quarterTurn ? bitmap.height : bitmap.width, quarterTurn ? bitmap.width : bitmap.height);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Offscreen canvas is unavailable.');
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate(-angle * Math.PI / 180);
  context.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
  bitmap.close();
  return { input: canvas, width: canvas.width, height: canvas.height };
}

interface VisionWorkerScope {
  onmessage: ((event: { data: WorkerRequest }) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

const workerScope = self as unknown as VisionWorkerScope;

workerScope.onmessage = async (event: { data: WorkerRequest }) => {
  const message = event.data;
  if (message.type === 'init') {
    try {
      await getLandmarker(message);
      workerScope.postMessage({ type: 'ready' });
    } catch (error) {
      workerScope.postMessage({ type: 'error', message: error instanceof Error ? error.message : 'Hand model unavailable' });
    }
    return;
  }
  if (message.type !== 'detect') return;
  try {
    const model = landmarker;
    if (!model) throw new Error('Hand model is not initialized.');
    const prepared = rotatedInput(message.bitmap, message.sourceAngle);
    const started = performance.now();
    const timestamp = Math.max(message.timestamp, lastVideoTimestamp + 1);
    lastVideoTimestamp = timestamp;
    const result = model.detectForVideo(prepared.input, timestamp);
    if (prepared.input instanceof ImageBitmap) prepared.input.close();
    workerScope.postMessage({
      type: 'result',
      id: message.id,
      landmarks: result.landmarks,
      handednesses: result.handednesses,
      width: prepared.width,
      height: prepared.height,
      inferenceMs: performance.now() - started,
    });
  } catch (error) {
    message.bitmap.close();
    workerScope.postMessage({
      type: 'error',
      id: message.id,
      message: error instanceof Error ? error.message : 'Hand inference failed',
    });
  }
};
