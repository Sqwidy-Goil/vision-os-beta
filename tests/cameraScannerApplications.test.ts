import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  beginScanSave,
  cameraControlLayout,
  captureCameraJpeg,
  createCameraApp,
  createScannerApp,
  orderScanHistory,
  resetScanSaveState,
  savedScanHistory,
  scannerControlLayout,
  settleScanSave,
  type ScanSaveState,
} from '../src/applications/cameraScanner';
import { storage } from '../src/core/storage';
import { uiSound } from '../src/core/uiSound';
import { DEFAULT_SETTINGS, type ApplicationContext, type ApplicationInstance, type CameraRotation, type ScanRecord, type StoredFile } from '../src/types';

const scannerHarness = vi.hoisted(() => ({
  scanning: false,
  pointCount: 0,
  start: vi.fn(),
  stop: vi.fn(),
  resume: vi.fn(),
  reset: vi.fn(),
  capture: vi.fn(),
  finish: vi.fn(),
}));

vi.mock('../src/services/scanner', () => ({
  SpatialScanner: class {
    get scanning(): boolean { return scannerHarness.scanning; }
    get pointCount(): number { return scannerHarness.pointCount; }
    start = (): void => scannerHarness.start();
    stop = (): void => scannerHarness.stop();
    resume = (): void => scannerHarness.resume();
    reset = (): void => scannerHarness.reset();
    capture = scannerHarness.capture;
    finish = scannerHarness.finish;
  },
}));

function fakeCanvasContext(): CanvasRenderingContext2D {
  return {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    scale: vi.fn(),
    fillRect: vi.fn(),
    clearRect: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arc: vi.fn(),
    arcTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
    drawImage: vi.fn(),
    setLineDash: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 6 })),
  } as unknown as CanvasRenderingContext2D;
}

function fakeCaptureCanvas() {
  const context = fakeCanvasContext();
  const canvas = {
    width: 0,
    height: 0,
    getContext: vi.fn(() => context),
    toBlob: vi.fn((callback: BlobCallback) => callback(new Blob(['frame'], { type: 'image/jpeg' }))),
  };
  vi.stubGlobal('document', { createElement: vi.fn(() => canvas) });
  return { canvas, context };
}

function fakeVideo(): HTMLVideoElement {
  return { readyState: 4, videoWidth: 640, videoHeight: 480 } as HTMLVideoElement;
}

function makeScan(id: string, createdAt: number, pointCount = 1): ScanRecord {
  return {
    id,
    name: `Scan ${id}`,
    createdAt,
    pointCount,
    points: Array.from({ length: pointCount }, (_, index) => ({ x: index, y: -index, z: -2, intensity: 0.5 })),
    method: 'feature-tracked-rgb-estimate',
  };
}

function storedFile(file: File): StoredFile {
  return { id: file.name, name: file.name, type: file.type, size: file.size, createdAt: Date.now(), blob: file };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function appHarness() {
  const requestRender = vi.fn();
  const notify = vi.fn();
  const openApp = vi.fn();
  const closeWindow = vi.fn();
  const showScan = vi.fn();
  const toggleHandControls = vi.fn().mockResolvedValue(undefined);
  const requestConfirm = vi.fn().mockResolvedValue(true);
  const lease = { stream: {} as MediaStream, release: vi.fn() };
  const rearCamera = {
    active: true,
    ready: true,
    facingMode: 'environment',
    video: fakeVideo(),
    acquire: vi.fn().mockResolvedValue(lease),
    release: vi.fn(),
    recordFrameCost: vi.fn(),
  };
  const handTracker = { active: false, lastResult: { landmarks: [], pinching: false } };
  const context = {
    window: { id: 'camera-test', requestRender },
    rearCamera,
    handTracker,
    notify,
    openApp,
    closeWindow,
    showScan,
    toggleHandControls,
    requestConfirm,
    getSettings: () => ({ ...DEFAULT_SETTINGS, cameraRotation: 90 as CameraRotation }),
  } as unknown as ApplicationContext;
  return { context, rearCamera, lease, handTracker, requestRender, notify, openApp, closeWindow, showScan, toggleHandControls, requestConfirm };
}

function click(app: ApplicationInstance, rect: { x: number; y: number; width: number; height: number }): boolean {
  return app.pointer?.(rect.x + rect.width / 2, rect.y + rect.height / 2, { type: 'pointerup' } as PointerEvent) ?? false;
}

function expectNoOverlap(rects: Array<{ x: number; y: number; width: number; height: number }>): void {
  rects.forEach((rect, index) => {
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.y).toBeGreaterThanOrEqual(0);
    expect(rect.width).toBeGreaterThan(0);
    expect(rect.height).toBeGreaterThan(0);
    rects.slice(index + 1).forEach((other) => {
      const overlaps = rect.x < other.x + other.width && rect.x + rect.width > other.x
        && rect.y < other.y + other.height && rect.y + rect.height > other.y;
      expect(overlaps).toBe(false);
    });
  });
}

const instances: ApplicationInstance[] = [];

function track(app: ApplicationInstance): ApplicationInstance {
  instances.push(app);
  return app;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('HTMLMediaElement', { HAVE_CURRENT_DATA: 4 });
  scannerHarness.scanning = false;
  scannerHarness.pointCount = 0;
  scannerHarness.start.mockImplementation(() => { scannerHarness.scanning = true; });
  scannerHarness.stop.mockImplementation(() => { scannerHarness.scanning = false; });
  scannerHarness.resume.mockImplementation(() => { scannerHarness.scanning = true; });
  scannerHarness.reset.mockImplementation(() => {
    scannerHarness.scanning = false;
    scannerHarness.pointCount = 0;
  });
  scannerHarness.capture.mockReturnValue({ features: 0, tracked: 0, points: 0, motionX: 0, motionY: 0, lastCapture: 0 });
  scannerHarness.finish.mockImplementation(() => {
    scannerHarness.scanning = false;
    return makeScan('current', Date.now(), scannerHarness.pointCount);
  });
  vi.spyOn(storage, 'list').mockResolvedValue([]);
  vi.spyOn(storage, 'set').mockResolvedValue(undefined);
  vi.spyOn(storage, 'putFile').mockImplementation(async (file) => storedFile(file));
  vi.spyOn(uiSound, 'play').mockReturnValue(false);
});

afterEach(() => {
  instances.splice(0).forEach((app) => app.destroy?.());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('camera capture helpers', () => {
  it.each<[CameraRotation, number, number, number]>([
    [0, 640, 480, 0],
    [90, 480, 640, 90],
    [180, 640, 480, 180],
    [270, 480, 640, 270],
  ])('encodes an oriented JPEG for rotation %i', async (rotation, width, height, angle) => {
    const { canvas, context } = fakeCaptureCanvas();

    const blob = await captureCameraJpeg(fakeVideo(), rotation, 0.82);

    expect(canvas.width).toBe(width);
    expect(canvas.height).toBe(height);
    expect(context.rotate).toHaveBeenCalledWith(-angle * Math.PI / 180);
    expect(context.drawImage).toHaveBeenCalledOnce();
    expect(canvas.toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', 0.82);
    expect(blob.type).toBe('image/jpeg');
  });

  it('rejects a frame that is not ready', async () => {
    const { canvas } = fakeCaptureCanvas();
    const video = { readyState: 1, videoWidth: 640, videoHeight: 480 } as HTMLVideoElement;

    await expect(captureCameraJpeg(video, 0)).rejects.toThrow('not ready');
    expect(canvas.toBlob).not.toHaveBeenCalled();
  });

  it('reports a null JPEG encoding result', async () => {
    const { canvas } = fakeCaptureCanvas();
    canvas.toBlob.mockImplementation((callback: BlobCallback) => callback(null));

    await expect(captureCameraJpeg(fakeVideo(), 0)).rejects.toThrow('encode a JPEG');
  });
});

describe('responsive camera and scanner controls', () => {
  it.each([320, 480, 632, 800])('keeps camera controls separated at width %i', (width) => {
    const height = 420;
    const layout = cameraControlLayout(width, height);
    expectNoOverlap(layout.controls);
    layout.controls.forEach((rect) => expect(rect.x + rect.width).toBeLessThanOrEqual(width));
    expect(14 + layout.previewHeight).toBeLessThan(layout.controls[0].y);
  });

  it.each([320, 480, 800])('keeps scanner history and primary controls separated at width %i', (width) => {
    const height = 420;
    const layout = scannerControlLayout(width, height);
    expectNoOverlap([...layout.primary, layout.history.previous, layout.history.refresh, layout.history.next]);
    expect(14 + layout.previewHeight).toBeLessThan(layout.history.y);
    expect(layout.history.y + layout.history.height).toBeLessThan(layout.primary[0].y);
  });
});

describe('saved scan history', () => {
  it('filters scan keys, methods, and malformed points, then orders newest first', () => {
    const newest = makeScan('newest', 300, 2);
    const older = makeScan('older', 100);
    const entries = [
      { key: 'scan:older', value: older },
      { key: 'settings', value: makeScan('setting', 999) },
      { key: 'scan:wrong-method', value: { ...makeScan('wrong', 999), method: 'lidar' } },
      { key: 'scan:broken', value: { ...makeScan('broken', 999), points: [{ x: Number.NaN, y: 0, z: 0, intensity: 0 }] } },
      { key: 'scan:newest', value: newest },
      { key: 'scan:newest', value: makeScan('newest', 200) },
    ];

    expect(savedScanHistory(entries)).toEqual([newest, older]);
  });

  it('deduplicates IDs and uses a deterministic order for equal timestamps', () => {
    const a = makeScan('a', 100);
    const b = makeScan('b', 100);
    const replacement = makeScan('a', 200);

    expect(orderScanHistory([b, a, replacement]).map((record) => record.id)).toEqual(['a', 'b']);
    expect(orderScanHistory([b, a]).map((record) => record.id)).toEqual(['a', 'b']);
  });
});

describe('scan draft and save generations', () => {
  it('retains a failed draft and ignores an older completion after retry', () => {
    const record = makeScan('draft', 100);
    const initial: ScanSaveState = { draft: null, savedRecord: null, version: 0 };
    const firstAttempt = beginScanSave(initial, record);
    expect(firstAttempt.draft).toBe(record);
    expect(settleScanSave(firstAttempt, record, 1, false)).toBe(firstAttempt);

    const retry = beginScanSave(firstAttempt, record);
    expect(retry.version).toBe(2);
    expect(settleScanSave(retry, record, 1, true)).toBe(retry);
    expect(settleScanSave(retry, record, 2, false)).toBe(retry);
    expect(settleScanSave(retry, record, 2, true)).toEqual({ draft: null, savedRecord: record, version: 2 });
  });

  it('invalidates pending completions when a session is reset', () => {
    const record = makeScan('draft', 100);
    const pending = beginScanSave({ draft: null, savedRecord: null, version: 4 }, record);
    const reset = resetScanSaveState(pending);

    expect(reset).toEqual({ draft: null, savedRecord: null, version: 6 });
    expect(settleScanSave(reset, record, 5, true)).toBe(reset);
  });
});

describe('Camera application workflows', () => {
  it('stores one JPEG photo and blocks concurrent capture until storage completes', async () => {
    const { canvas } = fakeCaptureCanvas();
    const harness = appHarness();
    const save = deferred<StoredFile>();
    const putFile = vi.mocked(storage.putFile).mockReturnValue(save.promise);
    const app = track(createCameraApp(harness.context));
    const captureButton = cameraControlLayout(360, 420).controls[3];
    app.render(fakeCanvasContext(), 360, 420, 0);

    expect(click(app, captureButton)).toBe(true);
    expect(click(app, captureButton)).toBe(true);
    expect(canvas.toBlob).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(putFile).toHaveBeenCalledOnce());
    const file = putFile.mock.calls[0][0];
    expect(file.type).toBe('image/jpeg');
    expect(file.name).toMatch(/^VISI0N-.*\.jpg$/);
    expect(canvas.width).toBe(480);
    expect(canvas.height).toBe(640);
    expect(harness.notify).not.toHaveBeenCalledWith('Photo saved to Photos and Files');

    save.resolve(storedFile(file));
    await vi.waitFor(() => expect(harness.notify).toHaveBeenCalledWith('Photo saved to Photos and Files'));
  });

  it('disables capture until the rear camera is ready', () => {
    const { canvas } = fakeCaptureCanvas();
    const harness = appHarness();
    harness.rearCamera.ready = false;
    const app = track(createCameraApp(harness.context));
    app.render(fakeCanvasContext(), 360, 420, 0);

    expect(click(app, cameraControlLayout(360, 420).controls[3])).toBe(true);
    expect(canvas.toBlob).not.toHaveBeenCalled();
    expect(storage.putFile).not.toHaveBeenCalled();
    expect(uiSound.play).not.toHaveBeenCalled();
  });

  it('reports photo storage failure and permits a retry', async () => {
    fakeCaptureCanvas();
    const harness = appHarness();
    vi.mocked(storage.putFile).mockRejectedValueOnce(new Error('disk full')).mockResolvedValueOnce(storedFile(new File(['ok'], 'retry.jpg', { type: 'image/jpeg' })));
    const app = track(createCameraApp(harness.context));
    const captureButton = cameraControlLayout(360, 420).controls[3];
    app.render(fakeCanvasContext(), 360, 420, 0);

    click(app, captureButton);
    await vi.waitFor(() => expect(harness.notify).toHaveBeenCalledWith('Could not save photo: disk full'));
    expect(harness.notify).not.toHaveBeenCalledWith('Photo saved to Photos and Files');

    app.render(fakeCanvasContext(), 360, 420, 0);
    click(app, captureButton);
    await vi.waitFor(() => expect(storage.putFile).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(harness.notify).toHaveBeenCalledWith('Photo saved to Photos and Files'));
  });

  it('surfaces camera start, camera stop, and hand toggle failures', async () => {
    const harness = appHarness();
    harness.rearCamera.active = false;
    harness.rearCamera.ready = false;
    harness.rearCamera.acquire.mockRejectedValueOnce(new Error('permission denied'));
    harness.toggleHandControls.mockRejectedValueOnce(new Error('model unavailable'));
    const app = track(createCameraApp(harness.context));
    const layout = cameraControlLayout(360, 420);
    app.render(fakeCanvasContext(), 360, 420, 0);

    click(app, layout.controls[0]);
    await vi.waitFor(() => expect(harness.notify).toHaveBeenCalledWith('Could not start rear camera: permission denied'));

    harness.rearCamera.active = true;
    harness.lease.release.mockImplementationOnce(() => { throw new Error('stop failed'); });
    app.render(fakeCanvasContext(), 360, 420, 0);
    click(app, layout.controls[0]);
    await vi.waitFor(() => expect(harness.rearCamera.acquire).toHaveBeenCalledTimes(2));
    app.render(fakeCanvasContext(), 360, 420, 0);
    click(app, layout.controls[0]);
    expect(harness.notify).toHaveBeenCalledWith('Could not stop rear camera: stop failed');

    app.render(fakeCanvasContext(), 360, 420, 0);
    click(app, layout.controls[1]);
    await vi.waitFor(() => expect(harness.notify).toHaveBeenCalledWith('Could not change hand controls: model unavailable'));
  });

  it('releases only its own camera lease when another camera window remains open', async () => {
    const harness = appHarness();
    const secondLease = { stream: {} as MediaStream, release: vi.fn() };
    harness.rearCamera.acquire.mockResolvedValueOnce(harness.lease).mockResolvedValueOnce(secondLease);
    const first = track(createCameraApp(harness.context));
    const secondContext = {
      ...harness.context,
      window: { id: 'camera-second', requestRender: harness.requestRender },
    } as unknown as ApplicationContext;
    const second = track(createCameraApp(secondContext));
    const control = cameraControlLayout(360, 420).controls[0];

    first.render(fakeCanvasContext(), 360, 420, 0);
    second.render(fakeCanvasContext(), 360, 420, 0);
    click(first, control);
    click(second, control);
    await vi.waitFor(() => expect(harness.rearCamera.acquire).toHaveBeenCalledTimes(2));

    first.destroy?.();

    expect(harness.rearCamera.acquire.mock.calls.map(([owner]) => owner)).toEqual(['camera-app:camera-test', 'camera-app:camera-second']);
    expect(harness.lease.release).toHaveBeenCalledOnce();
    expect(secondLease.release).not.toHaveBeenCalled();
    expect(harness.rearCamera.release).not.toHaveBeenCalled();
  });

  it('cancels a pending camera acquisition when deactivated', async () => {
    const harness = appHarness();
    const pending = deferred<typeof harness.lease>();
    harness.rearCamera.acquire.mockReturnValueOnce(pending.promise);
    const app = track(createCameraApp(harness.context));
    const control = cameraControlLayout(360, 420).controls[0];
    app.render(fakeCanvasContext(), 360, 420, 0);
    click(app, control);

    app.deactivate?.();
    pending.resolve(harness.lease);
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.rearCamera.release).toHaveBeenCalledWith('camera-app:camera-test');
    expect(harness.lease.release).toHaveBeenCalledOnce();
    expect(harness.notify).not.toHaveBeenCalledWith(expect.stringContaining('Could not start rear camera'));
  });

  it('opens the scanner through application navigation', () => {
    const harness = appHarness();
    const app = track(createCameraApp(harness.context));
    app.render(fakeCanvasContext(), 360, 420, 0);

    expect(click(app, cameraControlLayout(360, 420).controls[4])).toBe(true);
    expect(harness.openApp).toHaveBeenCalledWith('scanner');
    expect(harness.closeWindow).toHaveBeenCalledWith('camera-test');
  });
});

describe('Scanner application workflows', () => {
  it('loads, browses, and views persisted scans', async () => {
    const older = makeScan('older', 100, 2);
    const newer = makeScan('newer', 200, 3);
    vi.mocked(storage.list).mockResolvedValue([
      { key: 'scan:older', value: older },
      { key: 'scan:newer', value: newer },
      { key: 'settings', value: makeScan('ignored', 999) },
    ]);
    const harness = appHarness();
    const app = track(createScannerApp(harness.context));
    await vi.waitFor(() => expect(harness.requestRender).toHaveBeenCalledTimes(2));
    const layout = scannerControlLayout(360, 420);
    const renderContext = fakeCanvasContext();
    app.render(renderContext, 360, 420, 0);

    click(app, layout.primary[2]);
    expect(harness.showScan).toHaveBeenLastCalledWith(newer);
    expect(click(app, layout.history.next)).toBe(true);
    app.render(renderContext, 360, 420, 0);
    expect(vi.mocked(renderContext.fillText).mock.calls.some(([text]) => String(text).includes('Scan older'))).toBe(true);
    click(app, layout.primary[2]);
    expect(harness.showScan).toHaveBeenLastCalledWith(older);
  });

  it('retries failed saves and keeps Reset disabled while a draft is retained', async () => {
    const record = makeScan('retry', 100, 20);
    scannerHarness.scanning = true;
    scannerHarness.pointCount = 20;
    scannerHarness.finish.mockReturnValue(record);
    vi.mocked(storage.set).mockRejectedValueOnce(new Error('quota exceeded')).mockResolvedValueOnce(undefined);
    const harness = appHarness();
    const app = track(createScannerApp(harness.context));
    await vi.waitFor(() => expect(harness.requestRender).toHaveBeenCalledTimes(2));
    const primary = scannerControlLayout(360, 420).primary;
    app.render(fakeCanvasContext(), 360, 420, 0);

    click(app, primary[0]);
    await vi.waitFor(() => expect(harness.notify).toHaveBeenCalledWith('quota exceeded'));
    expect(scannerHarness.finish).toHaveBeenCalledOnce();
    app.render(fakeCanvasContext(), 360, 420, 0);
    click(app, primary[1]);
    expect(scannerHarness.reset).not.toHaveBeenCalled();

    click(app, primary[0]);
    await vi.waitFor(() => expect(storage.set).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(harness.showScan).toHaveBeenCalledWith(record));
    expect(harness.notify).toHaveBeenCalledWith('Saved 20 estimated points.');
  });

  it('requires the minimum point count before Stop & save and enables viewing only with a record', async () => {
    const harness = appHarness();
    const app = track(createScannerApp(harness.context));
    await vi.waitFor(() => expect(harness.requestRender).toHaveBeenCalledTimes(2));
    const primary = scannerControlLayout(360, 420).primary;
    scannerHarness.scanning = true;
    scannerHarness.pointCount = 9;
    app.render(fakeCanvasContext(), 360, 420, 0);

    click(app, primary[0]);
    expect(scannerHarness.finish).not.toHaveBeenCalled();
    click(app, primary[2]);
    expect(harness.showScan).not.toHaveBeenCalled();

    scannerHarness.pointCount = 10;
    app.render(fakeCanvasContext(), 360, 420, 0);
    click(app, primary[0]);
    await vi.waitFor(() => expect(scannerHarness.finish).toHaveBeenCalledOnce());
  });

  it('surfaces rear-camera start failures and leaves scanning retryable', async () => {
    const harness = appHarness();
    harness.rearCamera.acquire.mockRejectedValue(new Error('camera busy'));
    const app = track(createScannerApp(harness.context));
    await vi.waitFor(() => expect(harness.requestRender).toHaveBeenCalledTimes(2));
    const primary = scannerControlLayout(360, 420).primary[0];
    app.render(fakeCanvasContext(), 360, 420, 0);

    click(app, primary);
    await vi.waitFor(() => expect(harness.notify).toHaveBeenCalledWith('Could not start rear camera: camera busy'));
    expect(scannerHarness.start).not.toHaveBeenCalled();

    app.render(fakeCanvasContext(), 360, 420, 0);
    click(app, primary);
    await vi.waitFor(() => expect(harness.rearCamera.acquire).toHaveBeenCalledTimes(2));
  });

  it('pauses capture and releases its lease while inactive, then resumes the same scan', async () => {
    const harness = appHarness();
    const app = track(createScannerApp(harness.context));
    await vi.waitFor(() => expect(harness.requestRender).toHaveBeenCalledTimes(2));
    const primary = scannerControlLayout(360, 420).primary[0];
    app.render(fakeCanvasContext(), 360, 420, 0);
    click(app, primary);
    await vi.waitFor(() => expect(scannerHarness.start).toHaveBeenCalledOnce());
    scannerHarness.pointCount = 25;

    app.deactivate?.();
    app.update?.(16, 16);

    expect(scannerHarness.stop).toHaveBeenCalledOnce();
    expect(harness.lease.release).toHaveBeenCalledOnce();
    expect(scannerHarness.capture).not.toHaveBeenCalled();

    app.activate?.();
    await vi.waitFor(() => expect(scannerHarness.resume).toHaveBeenCalledOnce());

    expect(harness.rearCamera.acquire).toHaveBeenCalledTimes(2);
    expect(scannerHarness.pointCount).toBe(25);
    expect(scannerHarness.start).toHaveBeenCalledOnce();
  });

  it('releases the scanner camera lease after finishing a scan', async () => {
    const harness = appHarness();
    const record = makeScan('finished', Date.now(), 20);
    scannerHarness.finish.mockReturnValue(record);
    const app = track(createScannerApp(harness.context));
    await vi.waitFor(() => expect(harness.requestRender).toHaveBeenCalledTimes(2));
    const primary = scannerControlLayout(360, 420).primary[0];
    app.render(fakeCanvasContext(), 360, 420, 0);
    click(app, primary);
    await vi.waitFor(() => expect(scannerHarness.start).toHaveBeenCalledOnce());
    scannerHarness.pointCount = 20;
    app.render(fakeCanvasContext(), 360, 420, 0);

    click(app, primary);

    expect(harness.lease.release).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(storage.set).toHaveBeenCalledWith(`scan:${record.id}`, record));
  });

  it('asks before discarding tracked points and ignores completion after destruction', async () => {
    const save = deferred<void>();
    vi.mocked(storage.set).mockReturnValue(save.promise);
    const harness = appHarness();
    harness.requestConfirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const app = track(createScannerApp(harness.context));
    await vi.waitFor(() => expect(harness.requestRender).toHaveBeenCalledTimes(2));
    const primary = scannerControlLayout(360, 420).primary;
    scannerHarness.scanning = true;
    scannerHarness.pointCount = 12;
    app.render(fakeCanvasContext(), 360, 420, 0);

    click(app, primary[1]);
    await vi.waitFor(() => expect(harness.requestConfirm).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(harness.requestRender).toHaveBeenCalledTimes(4));
    expect(scannerHarness.reset).not.toHaveBeenCalled();
    app.render(fakeCanvasContext(), 360, 420, 0);
    click(app, primary[1]);
    await vi.waitFor(() => expect(scannerHarness.reset).toHaveBeenCalledOnce());

    scannerHarness.scanning = true;
    scannerHarness.pointCount = 12;
    app.render(fakeCanvasContext(), 360, 420, 0);
    click(app, primary[0]);
    await vi.waitFor(() => expect(storage.set).toHaveBeenCalledOnce());
    const notifications = harness.notify.mock.calls.length;
    app.destroy?.();
    save.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(harness.notify).toHaveBeenCalledTimes(notifications);
    expect(harness.showScan).not.toHaveBeenCalled();
  });
});
