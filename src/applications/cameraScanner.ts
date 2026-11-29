import type { ApplicationContext, ApplicationInstance, CameraRotation, ScanRecord } from '../types';
import type { CameraLease } from '../core/camera';
import { storage } from '../core/storage';
import { SpatialScanner, type ScanStats } from '../services/scanner';
import { drawEmptyState, ellipsis, fillRoundedRect, roundedRect } from '../spatial/canvasUi';
import { actionAt, drawButton, drawVideoContain, isTapEvent, type CanvasAction } from './ui';
import { mapCameraLandmarkToViewport } from '../tracking/handMapping';
import { drawCameraFrame } from '../core/cameraFrame';
import { normalizeSourceAngle, orientCameraDimensions } from '../core/cameraPresentation';

const HAND_CONNECTIONS: Array<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

const SCAN_METHOD = 'feature-tracked-rgb-estimate';
const MIN_SCAN_POINTS = 10;
const SCAN_DISCLOSURE = 'Measured: image features. Estimated: depth and geometry. No LiDAR or ARKit metric reconstruction.';

interface ControlRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface ControlLayout {
  previewHeight: number;
  controls: ControlRect[];
}

function emptyStats(): ScanStats {
  return { features: 0, tracked: 0, points: 0, motionX: 0, motionY: 0, lastCapture: 0 };
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function layoutControlRows(width: number, height: number, rowCounts: number[], bottomInset: number): ControlRect[] {
  const controls: ControlRect[] = [];
  const margin = 16;
  const gap = 8;
  const buttonHeight = 38;
  const rows = rowCounts.length;
  rowCounts.forEach((count, row) => {
    const buttonWidth = (width - margin * 2 - gap * (count - 1)) / count;
    const y = height - bottomInset - (rows - row) * buttonHeight - (rows - row - 1) * gap;
    for (let column = 0; column < count; column += 1) {
      controls.push({ x: margin + column * (buttonWidth + gap), y, width: buttonWidth, height: buttonHeight });
    }
  });
  return controls;
}

export function cameraControlLayout(width: number, height: number): ControlLayout {
  const controls = layoutControlRows(width, height, width < 640 ? [3, 2] : [5], 30);
  return { previewHeight: Math.max(0, controls[0].y - 24), controls };
}

interface ScannerLayout {
  previewHeight: number;
  primary: ControlRect[];
  history: {
    y: number;
    height: number;
    previous: ControlRect;
    refresh: ControlRect;
    next: ControlRect;
  };
}

export function scannerControlLayout(width: number, height: number): ScannerLayout {
  const primary = layoutControlRows(width, height, width < 440 ? [2, 1] : [3], 38);
  const y = primary[0].y - 52;
  const button = { y: y + 6, width: 34, height: 30 };
  return {
    previewHeight: Math.max(0, y - 24),
    primary,
    history: {
      y,
      height: 42,
      previous: { ...button, x: 22 },
      refresh: { ...button, x: width - 96 },
      next: { ...button, x: width - 56 },
    },
  };
}

export async function captureCameraJpeg(video: HTMLVideoElement, cameraRotation: CameraRotation, quality = 0.9): Promise<Blob> {
  if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
    throw new Error('The camera frame is not ready yet.');
  }
  const angle = normalizeSourceAngle(cameraRotation);
  const dimensions = orientCameraDimensions({ width: video.videoWidth, height: video.videoHeight }, angle);
  const canvas = document.createElement('canvas');
  canvas.width = dimensions.width;
  canvas.height = dimensions.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Photo capture canvas is unavailable.');
  if (typeof canvas.toBlob !== 'function') throw new Error('JPEG capture is not supported by this browser.');
  context.fillStyle = '#000000';
  context.fillRect(0, 0, canvas.width, canvas.height);
  drawCameraFrame(context, video, video.videoWidth, video.videoHeight, 0, 0, canvas.width, canvas.height, 'contain', angle);
  return new Promise<Blob>((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('The camera could not encode a JPEG photo.'));
      }, 'image/jpeg', Math.min(1, Math.max(0, quality)));
    } catch (error) {
      reject(error);
    }
  });
}

function photoFileName(): string {
  return `VISI0N-${new Date().toISOString().replace(/[:.]/g, '-')}.jpg`;
}

export function createCameraApp(context: ApplicationContext): ApplicationInstance {
  const actions: CanvasAction[] = [];
  let showLandmarks = true;
  let capturing = false;
  let starting = false;
  let handsPending = false;
  let status = '';
  let destroyed = false;
  let active = true;
  let cameraOperation = 0;
  let handOperation = 0;
  let captureOperation = 0;
  const cameraOwner = `camera-app:${context.window.id}`;
  let cameraLease: CameraLease | null = null;

  const requestRender = (): void => {
    if (!destroyed) context.window.requestRender();
  };

  const report = (message: string): void => {
    if (destroyed) return;
    status = message;
    context.notify(message);
    requestRender();
  };

  const startCamera = async (): Promise<void> => {
    if (destroyed || starting || cameraLease) return;
    const operation = ++cameraOperation;
    starting = true;
    status = 'Starting rear camera…';
    requestRender();
    try {
      const lease = await context.rearCamera.acquire(cameraOwner);
      if (destroyed || operation !== cameraOperation) {
        lease.release();
        return;
      }
      cameraLease = lease;
      status = 'Rear camera ready';
    } catch (error) {
      if (!destroyed && operation === cameraOperation) report(`Could not start rear camera: ${errorMessage(error, 'unknown camera error')}`);
    } finally {
      if (!destroyed && operation === cameraOperation) {
        starting = false;
        requestRender();
      }
    }
  };

  const releaseCamera = (): void => {
    const wasStarting = starting;
    cameraOperation += 1;
    starting = false;
    const lease = cameraLease;
    cameraLease = null;
    if (lease) lease.release();
    else if (wasStarting) context.rearCamera.release(cameraOwner);
  };

  const stopCamera = (): void => {
    try {
      releaseCamera();
      report('Rear camera stopped');
    } catch (error) {
      report(`Could not stop rear camera: ${errorMessage(error, 'unknown camera error')}`);
    }
  };

  const deactivate = (): void => {
    if (destroyed || !active) return;
    active = false;
    releaseCamera();
    status = 'Rear camera stopped while this window is inactive';
    requestRender();
  };

  const toggleHands = async (): Promise<void> => {
    if (destroyed || handsPending) return;
    const operation = ++handOperation;
    handsPending = true;
    requestRender();
    try {
      await context.toggleHandControls();
      if (!destroyed && operation === handOperation) status = context.handTracker.active ? 'Hand controls enabled' : 'Hand controls disabled';
    } catch (error) {
      if (!destroyed && operation === handOperation) report(`Could not change hand controls: ${errorMessage(error, 'unknown hand-tracking error')}`);
    } finally {
      if (!destroyed && operation === handOperation) {
        handsPending = false;
        requestRender();
      }
    }
  };

  const capture = async (): Promise<void> => {
    if (destroyed || capturing || !context.rearCamera.ready) return;
    const operation = ++captureOperation;
    capturing = true;
    status = 'Saving photo…';
    requestRender();
    try {
      const blob = await captureCameraJpeg(context.rearCamera.video, context.getSettings().cameraRotation);
      const file = new File([blob], photoFileName(), { type: blob.type || 'image/jpeg', lastModified: Date.now() });
      await storage.putFile(file);
      if (!destroyed && operation === captureOperation) report('Photo saved to Photos and Files');
    } catch (error) {
      if (!destroyed && operation === captureOperation) report(`Could not save photo: ${errorMessage(error, 'capture failed')}`);
    } finally {
      if (!destroyed && operation === captureOperation) {
        capturing = false;
        requestRender();
      }
    }
  };

  return {
    update: () => {
      if (!destroyed && active) context.window.requestRender();
    },
    render: (ctx, width, height) => {
      actions.length = 0;
      if (destroyed) return;
      const layout = cameraControlLayout(width, height);
      const preview = { x: 16, y: 14, width: width - 32, height: layout.previewHeight };
      fillRoundedRect(ctx, preview.x, preview.y, preview.width, preview.height, 16, '#050c16');
      if (context.rearCamera.ready) {
        drawVideoContain(ctx, context.rearCamera.video, preview.x, preview.y, preview.width, preview.height, context.getSettings().cameraRotation);
        const result = context.handTracker.lastResult;
        if (showLandmarks && context.handTracker.active && result.landmarks[0]) {
          const landmarks = result.landmarks[0];
          const camera = orientCameraDimensions({ width: context.rearCamera.video.videoWidth || 1, height: context.rearCamera.video.videoHeight || 1 }, context.getSettings().cameraRotation);
          const viewport = { width: preview.width, height: preview.height };
          const project = (point: { x: number; y: number }): { x: number; y: number } => {
            const mapped = mapCameraLandmarkToViewport(point, camera, viewport, 'contain', 0, false);
            return { x: preview.x + (mapped?.x ?? point.x * preview.width), y: preview.y + (mapped?.y ?? point.y * preview.height) };
          };
          ctx.strokeStyle = result.pinching ? '#7cf5c8' : '#75e7ff';
          ctx.lineWidth = 2;
          for (const [from, to] of HAND_CONNECTIONS) {
            const a = landmarks[from];
            const b = landmarks[to];
            if (!a || !b) continue;
            const start = project(a);
            const end = project(b);
            ctx.beginPath();
            ctx.moveTo(start.x, start.y);
            ctx.lineTo(end.x, end.y);
            ctx.stroke();
          }
          ctx.fillStyle = '#ffffff';
          for (const point of landmarks) {
            const projected = project(point);
            ctx.beginPath();
            ctx.arc(projected.x, projected.y, 2.4, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        fillRoundedRect(ctx, preview.x + 12, preview.y + 12, 176, 28, 9, 'rgba(3,9,17,.66)');
        ctx.fillStyle = context.rearCamera.facingMode === 'environment' ? '#7cf5c8' : '#ffd28a';
        ctx.font = '600 10px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillText(context.rearCamera.facingMode === 'environment' ? 'REAR CAMERA • LIVE' : 'CAMERA • LIVE', preview.x + 24, preview.y + 30);
      } else {
        ctx.save();
        ctx.translate(preview.x, preview.y);
        drawEmptyState(ctx, preview.width, preview.height, 'Rear camera', 'Enable the camera to see a live private preview.');
        ctx.restore();
      }

      const [cameraButton, handsButton, skeletonButton, captureButton, scannerButton] = layout.controls;
      const cameraEnabled = starting || cameraLease !== null;
      actions.push(drawButton(ctx, cameraButton.x, cameraButton.y, cameraButton.width, cameraButton.height,
        starting ? 'Cancel start' : cameraEnabled ? 'Stop camera' : 'Enable camera',
        () => {
          if (cameraEnabled) stopCamera();
          else void startCamera();
        }, cameraEnabled));
      actions.push(drawButton(ctx, handsButton.x, handsButton.y, handsButton.width, handsButton.height,
        handsPending ? 'Changing…' : context.handTracker.active ? 'Hands: on' : 'Enable hands',
        () => void toggleHands(), context.handTracker.active, '#b694ff', !handsPending));
      actions.push(drawButton(ctx, skeletonButton.x, skeletonButton.y, skeletonButton.width, skeletonButton.height,
        showLandmarks ? 'Hide skeleton' : 'Show skeleton', () => { showLandmarks = !showLandmarks; }, showLandmarks));
      actions.push(drawButton(ctx, captureButton.x, captureButton.y, captureButton.width, captureButton.height,
        capturing ? 'Saving…' : 'Capture photo', () => void capture(), capturing, '#7cf5c8', context.rearCamera.ready && !capturing));
      actions.push(drawButton(ctx, scannerButton.x, scannerButton.y, scannerButton.width, scannerButton.height, 'Open scanner', () => {
        try {
          context.openApp('scanner');
          context.closeWindow(context.window.id);
        } catch (error) {
          report(`Could not open scanner: ${errorMessage(error, 'navigation failed')}`);
        }
      }));

      ctx.fillStyle = 'rgba(220,231,247,.62)';
      ctx.font = '10px -apple-system, BlinkMacSystemFont, sans-serif';
      const footer = status || (context.handTracker.active ? 'Pinch threshold: 5.5% of frame width' : 'Hand tracking downloads a model once and may be unavailable offline.');
      ctx.fillText(ellipsis(ctx, footer, width - 36), 18, height - 11);
    },
    pointer: (x, y, event) => !destroyed && active && isTapEvent(event) && actionAt(actions, x, y),
    activate: () => {
      if (destroyed) return;
      active = true;
      requestRender();
    },
    deactivate,
    suspend: deactivate,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      active = false;
      cameraOperation += 1;
      handOperation += 1;
      captureOperation += 1;
      releaseCamera();
      actions.length = 0;
    },
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isScanPoint(value: unknown): boolean {
  return isObject(value) && ['x', 'y', 'z', 'intensity'].every((key) => Number.isFinite(value[key]));
}

function isScanRecord(value: unknown): value is ScanRecord {
  if (!isObject(value) || value.method !== SCAN_METHOD) return false;
  if (typeof value.id !== 'string' || !value.id || typeof value.name !== 'string' || !value.name.trim()) return false;
  if (!Number.isFinite(value.createdAt) || !Number.isInteger(value.pointCount) || (value.pointCount as number) < 0) return false;
  return Array.isArray(value.points) && value.points.length === value.pointCount && value.points.every(isScanPoint);
}

export function orderScanHistory(records: readonly ScanRecord[]): ScanRecord[] {
  const byId = new Map<string, ScanRecord>();
  for (const record of records) {
    const existing = byId.get(record.id);
    if (!existing || record.createdAt >= existing.createdAt) byId.set(record.id, record);
  }
  return [...byId.values()].sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
}

export function savedScanHistory(entries: readonly { key: string; value: unknown }[]): ScanRecord[] {
  return orderScanHistory(entries.flatMap(({ key, value }) => key.startsWith('scan:') && isScanRecord(value) ? [value] : []));
}

export interface ScanSaveState {
  draft: ScanRecord | null;
  savedRecord: ScanRecord | null;
  version: number;
}

export function beginScanSave(state: ScanSaveState, record: ScanRecord): ScanSaveState {
  return { draft: record, savedRecord: null, version: state.version + 1 };
}

export function settleScanSave(state: ScanSaveState, record: ScanRecord, version: number, saved: boolean): ScanSaveState {
  if (state.version !== version || state.draft?.id !== record.id) return state;
  return saved ? { draft: null, savedRecord: record, version } : state;
}

export function resetScanSaveState(state: ScanSaveState): ScanSaveState {
  return { draft: null, savedRecord: null, version: state.version + 1 };
}

export function createScannerApp(context: ApplicationContext): ApplicationInstance {
  const scanner = new SpatialScanner();
  const actions: CanvasAction[] = [];
  let stats = emptyStats();
  let status = 'Ready to scan';
  let saveState: ScanSaveState = { draft: null, savedRecord: null, version: 0 };
  let saving = false;
  let starting = false;
  let resetting = false;
  let history: ScanRecord[] = [];
  let historyIndex: number | null = null;
  let selectedRecord: ScanRecord | null = null;
  let historyLoading = false;
  let historyError = false;
  let destroyed = false;
  let active = true;
  let paused = false;
  let generation = 0;
  let startOperation = 0;
  let historyOperation = 0;
  let resetOperation = 0;
  const cameraOwner = `scanner-app:${context.window.id}`;
  let cameraLease: CameraLease | null = null;

  const requestRender = (): void => {
    if (!destroyed) context.window.requestRender();
  };

  const selectHistoryIndex = (index: number | null): void => {
    historyIndex = index;
    selectedRecord = index === null ? null : history[index] ?? null;
  };

  const loadHistory = async (): Promise<void> => {
    if (destroyed || historyLoading) return;
    const operation = ++historyOperation;
    historyLoading = true;
    historyError = false;
    requestRender();
    try {
      const records = savedScanHistory(await storage.list<ScanRecord>());
      if (destroyed || operation !== historyOperation) return;
      history = records;
      const selectedIndex = selectedRecord ? history.findIndex((record) => record.id === selectedRecord?.id) : -1;
      if (selectedIndex >= 0) selectHistoryIndex(selectedIndex);
      else if (saveState.draft) {
        historyIndex = null;
        selectedRecord = saveState.draft;
      } else selectHistoryIndex(history.length ? 0 : null);
    } catch (error) {
      if (!destroyed && operation === historyOperation) {
        historyError = true;
        context.notify(`Could not load scan history: ${errorMessage(error, 'unknown storage error')}`);
      }
    } finally {
      if (!destroyed && operation === historyOperation) {
        historyLoading = false;
        requestRender();
      }
    }
  };
  void loadHistory();

  const saveRecord = async (record: ScanRecord): Promise<void> => {
    if (destroyed || saving) return;
    saveState = beginScanSave(saveState, record);
    const version = saveState.version;
    saving = true;
    historyIndex = null;
    selectedRecord = record;
    status = 'Saving scan…';
    requestRender();
    try {
      await storage.set(`scan:${record.id}`, record);
      if (destroyed || saveState.version !== version || saveState.draft?.id !== record.id) return;
      saveState = settleScanSave(saveState, record, version, true);
      saving = false;
      historyOperation += 1;
      historyLoading = false;
      historyError = false;
      history = orderScanHistory([record, ...history.filter((entry) => entry.id !== record.id)]);
      selectHistoryIndex(Math.max(0, history.findIndex((entry) => entry.id === record.id)));
      status = 'Scan saved locally';
      context.showScan(record);
      context.notify(`Saved ${record.pointCount} estimated points.`);
      requestRender();
    } catch (error) {
      if (destroyed || saveState.version !== version || saveState.draft?.id !== record.id) return;
      saveState = settleScanSave(saveState, record, version, false);
      saving = false;
      status = 'Save failed — draft retained';
      context.notify(errorMessage(error, 'Could not save scan. The draft is still available.'));
      requestRender();
    }
  };

  const releaseCamera = (): void => {
    const wasStarting = starting;
    startOperation += 1;
    starting = false;
    const lease = cameraLease;
    cameraLease = null;
    if (lease) lease.release();
    else if (wasStarting) context.rearCamera.release(cameraOwner);
  };

  const startScan = async (resume = false): Promise<void> => {
    if (destroyed || !active || starting || scanner.scanning || saveState.draft) return;
    if (!resume && paused) resume = true;
    const operation = ++startOperation;
    starting = true;
    status = resume ? 'Resuming rear camera…' : 'Starting rear camera…';
    requestRender();
    try {
      const lease = await context.rearCamera.acquire(cameraOwner);
      if (destroyed || !active || operation !== startOperation) {
        lease.release();
        return;
      }
      cameraLease = lease;
      if (resume) scanner.resume();
      else scanner.start();
      paused = false;
      stats = emptyStats();
      saveState = resetScanSaveState(saveState);
      status = 'Move slowly while tracking';
    } catch (error) {
      if (!destroyed && active && operation === startOperation) {
        status = resume ? 'Scan resume failed' : 'Camera start failed';
        context.notify(`Could not ${resume ? 'resume' : 'start'} rear camera: ${errorMessage(error, 'unknown camera error')}`);
      }
    } finally {
      if (!destroyed && active && operation === startOperation) {
        starting = false;
        requestRender();
      }
    }
  };

  const deactivate = (): void => {
    if (destroyed || !active) return;
    active = false;
    if (scanner.scanning) {
      scanner.stop();
      paused = true;
      status = 'Scan paused while this window is inactive';
    }
    releaseCamera();
    requestRender();
  };

  const resetScanner = (): void => {
    if (destroyed || saving || saveState.draft) return;
    starting = false;
    paused = false;
    scanner.reset();
    releaseCamera();
    stats = emptyStats();
    saveState = resetScanSaveState(saveState);
    status = 'Ready to scan';
    selectHistoryIndex(history.length ? 0 : null);
    requestRender();
  };

  const requestReset = (): void => {
    if (destroyed || starting || saving || saveState.draft || resetting) return;
    if ((!scanner.scanning && !paused) || scanner.pointCount === 0) {
      resetScanner();
      return;
    }
    const operation = ++resetOperation;
    const lifecycle = generation;
    resetting = true;
    requestRender();
    void context.requestConfirm('Discard this unsaved scan? This cannot be undone.')
      .then((confirmed) => {
        if (!destroyed && lifecycle === generation && operation === resetOperation && confirmed) resetScanner();
      })
      .catch((error: unknown) => {
        if (!destroyed && lifecycle === generation && operation === resetOperation) {
          context.notify(`Could not reset scan: ${errorMessage(error, 'confirmation failed')}`);
        }
      })
      .finally(() => {
        if (!destroyed && lifecycle === generation && operation === resetOperation) {
          resetting = false;
          requestRender();
        }
      });
  };

  const browseHistory = (direction: -1 | 1): void => {
    if (destroyed || !history.length) return;
    const current = historyIndex ?? (direction === 1 ? -1 : 0);
    const next = Math.max(0, Math.min(history.length - 1, current + direction));
    selectHistoryIndex(next);
    if (!scanner.scanning && !saving) status = 'Saved scan selected';
    requestRender();
  };

  const viewSelected = (): void => {
    const record = selectedRecord ?? saveState.draft ?? saveState.savedRecord;
    if (!destroyed && !starting && !saving && !scanner.scanning && record) context.showScan(record);
  };

  return {
    update: () => {
      if (destroyed || !active) return;
      if (scanner.scanning) {
        if (context.rearCamera.ready) {
          const start = performance.now();
          try {
            stats = scanner.capture(context.rearCamera.video, context.getSettings().cameraRotation);
            context.rearCamera.recordFrameCost(performance.now() - start);
            status = stats.points < MIN_SCAN_POINTS ? `Tracked ${stats.points}/${MIN_SCAN_POINTS} minimum points` : 'Tracking visual features';
          } catch (error) {
            scanner.stop();
            paused = false;
            releaseCamera();
            status = 'Tracking failed — reset to retry';
            context.notify(`Could not track camera features: ${errorMessage(error, 'unknown tracking error')}`);
          }
        } else {
          status = 'Waiting for rear camera…';
        }
      }
      context.window.requestRender();
    },
    render: (ctx, width, height) => {
      actions.length = 0;
      if (destroyed) return;
      const layout = scannerControlLayout(width, height);
      const preview = { x: 16, y: 14, width: width - 32, height: layout.previewHeight };
      fillRoundedRect(ctx, preview.x, preview.y, preview.width, preview.height, 16, '#050c16');
      if (context.rearCamera.ready) {
        drawVideoContain(ctx, context.rearCamera.video, preview.x, preview.y, preview.width, preview.height, context.getSettings().cameraRotation);
        ctx.strokeStyle = scanner.scanning ? '#75e7ff' : 'rgba(255,255,255,.28)';
        ctx.lineWidth = 1;
        ctx.setLineDash([6, 7]);
        roundedRect(ctx, preview.x + 18, preview.y + 18, preview.width - 36, preview.height - 36, 11);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.strokeStyle = '#75e7ff';
        ctx.beginPath();
        ctx.moveTo(preview.x + preview.width / 2 - 14, preview.y + preview.height / 2);
        ctx.lineTo(preview.x + preview.width / 2 + 14, preview.y + preview.height / 2);
        ctx.moveTo(preview.x + preview.width / 2, preview.y + preview.height / 2 - 14);
        ctx.lineTo(preview.x + preview.width / 2, preview.y + preview.height / 2 + 14);
        ctx.stroke();
      } else {
        ctx.save();
        ctx.translate(preview.x, preview.y);
        drawEmptyState(ctx, preview.width, preview.height, 'RGB feature scanner', 'Enable the rear camera, then move slowly to capture features.');
        ctx.restore();
      }

      fillRoundedRect(ctx, preview.x + 12, preview.y + preview.height - 48, preview.width - 24, 36, 10, 'rgba(3,9,17,.74)');
      ctx.fillStyle = '#dce7f7';
      ctx.font = '600 11px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText(ellipsis(ctx, `${status}  •  ${stats.points.toLocaleString()} points  •  ${stats.features} features`, preview.width - 48), preview.x + 24, preview.y + preview.height - 26);

      const historyBar = layout.history;
      fillRoundedRect(ctx, 16, historyBar.y, width - 32, historyBar.height, 11, 'rgba(255,255,255,.04)');
      actions.push(drawButton(ctx, historyBar.previous.x, historyBar.previous.y, historyBar.previous.width, historyBar.previous.height, '‹', () => browseHistory(-1), false, '#75e7ff', history.length > 0 && historyIndex !== 0));
      actions.push(drawButton(ctx, historyBar.refresh.x, historyBar.refresh.y, historyBar.refresh.width, historyBar.refresh.height, '↻', () => void loadHistory(), historyLoading, '#75e7ff', !historyLoading));
      actions.push(drawButton(ctx, historyBar.next.x, historyBar.next.y, historyBar.next.width, historyBar.next.height, '›', () => browseHistory(1), false, '#75e7ff', history.length > 0 && (historyIndex === null || historyIndex < history.length - 1)));
      const historyName = historyLoading ? 'Loading saved scans…' : historyError ? 'History unavailable — retry' : selectedRecord?.name ?? 'No saved scans yet';
      const historyDetail = selectedRecord
        ? `${selectedRecord.pointCount.toLocaleString()} estimated points • ${new Date(selectedRecord.createdAt).toLocaleString()}`
        : 'Saved scans stay on this device.';
      ctx.fillStyle = '#dce7f7';
      ctx.font = '600 10px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText(ellipsis(ctx, historyName, width - 170), 64, historyBar.y + 17);
      ctx.fillStyle = '#9aacc4';
      ctx.font = '9px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText(ellipsis(ctx, historyDetail, width - 170), 64, historyBar.y + 32);

      const primaryLabel = starting ? 'Starting…' : saving ? 'Saving…' : scanner.scanning ? 'Stop & save' : paused ? 'Resume scan' : saveState.draft ? 'Retry save' : 'Start scan';
      const primaryEnabled = !starting && !saving && (!scanner.scanning || scanner.pointCount >= MIN_SCAN_POINTS);
      const [primaryButton, resetButton, viewButton] = layout.primary;
      actions.push(drawButton(ctx, primaryButton.x, primaryButton.y, primaryButton.width, primaryButton.height, primaryLabel, () => {
        if (scanner.scanning) {
          if (scanner.pointCount < MIN_SCAN_POINTS) return;
          const record = scanner.finish(`Scan ${new Date().toLocaleString()}`);
          paused = false;
          releaseCamera();
          stats = { ...stats, points: record.pointCount };
          void saveRecord(record);
        } else if (saveState.draft) {
          void saveRecord(saveState.draft);
        } else {
          void startScan(paused);
        }
      }, scanner.scanning || saving, '#75e7ff', primaryEnabled));
      actions.push(drawButton(ctx, resetButton.x, resetButton.y, resetButton.width, resetButton.height, resetting ? 'Confirming…' : 'Reset', requestReset, false, '#ff8f9d', !starting && !saving && !saveState.draft && !resetting));
      actions.push(drawButton(ctx, viewButton.x, viewButton.y, viewButton.width, viewButton.height, 'View 3D', viewSelected, selectedRecord !== null, '#b694ff', !starting && !saving && !scanner.scanning && selectedRecord !== null));

      ctx.fillStyle = 'rgba(220,231,247,.55)';
      ctx.font = '9px -apple-system, BlinkMacSystemFont, sans-serif';
      if (width < 560) {
        ctx.fillText('Measured: image features. Estimated: depth and geometry.', 18, height - 22, width - 36);
        ctx.fillText('RGB feature tracking only — no LiDAR or ARKit metric reconstruction.', 18, height - 10, width - 36);
      } else {
        ctx.fillText(ellipsis(ctx, SCAN_DISCLOSURE, width - 36), 18, height - 14);
      }
    },
    pointer: (x, y, event) => !destroyed && active && isTapEvent(event) && actionAt(actions, x, y),
    activate: () => {
      if (destroyed || active) return;
      active = true;
      if (paused && !saving && !saveState.draft) void startScan(true);
      else requestRender();
    },
    deactivate,
    suspend: deactivate,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      active = false;
      generation += 1;
      releaseCamera();
      saveState = resetScanSaveState(saveState);
      scanner.stop();
      actions.length = 0;
    },
  };
}
