import { calculateCameraPresentation, normalizeSourceAngle } from '../core/cameraPresentation';

interface AnalyzeMessage {
  type: 'analyze';
  id: number;
  bitmap: ImageBitmap;
  sourceAngle: number;
  width: number;
  height: number;
}

interface VisionWorkerScope {
  onmessage: ((event: { data: AnalyzeMessage }) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

const workerScope = self as unknown as VisionWorkerScope;

workerScope.onmessage = (event) => {
  const message = event.data;
  try {
    const canvas = new OffscreenCanvas(message.width, message.height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Offscreen canvas is unavailable.');
    const presentation = calculateCameraPresentation(
      { width: message.bitmap.width, height: message.bitmap.height },
      { width: message.width, height: message.height },
      'contain',
      normalizeSourceAngle(message.sourceAngle),
    );
    if (presentation) {
      const drawWidth = message.bitmap.width * presentation.scale;
      const drawHeight = message.bitmap.height * presentation.scale;
      context.translate(message.width / 2, message.height / 2);
      context.rotate(-presentation.angle);
      context.drawImage(message.bitmap, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);
    }
    message.bitmap.close();
    const image = context.getImageData(0, 0, message.width, message.height);
    workerScope.postMessage({ type: 'result', id: message.id, image }, [image.data.buffer]);
  } catch (error) {
    message.bitmap.close();
    workerScope.postMessage({
      type: 'error',
      id: message.id,
      message: error instanceof Error ? error.message : 'Camera analysis failed',
    });
  }
};
