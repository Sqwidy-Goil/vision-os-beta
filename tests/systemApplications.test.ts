import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createEnvironmentsApp,
  createFilesApp,
  createSettingsApp,
  createWindowManagerApp,
  environmentCardMetrics,
  environmentHeaderLayout,
  environmentPageSize,
  filesLayout,
  settingsFooterLayout,
  settingsPageSize,
  windowManagerLayout,
  type SystemLayoutRect,
} from '../src/applications/system';
import { storage } from '../src/core/storage';
import { uiSound } from '../src/core/uiSound';
import {
  DEFAULT_SETTINGS,
  type ApplicationContext,
  type ApplicationInstance,
  type ScanRecord,
  type StoredFile,
  type WindowState,
} from '../src/types';

const environmentMocks = vi.hoisted(() => ({
  deleteEnvironmentFile: vi.fn(),
  deletePanorama: vi.fn(),
  getPanoramaUrl: vi.fn(),
  importPanorama: vi.fn(),
  listCustomEnvironments: vi.fn(() => []),
}));

vi.mock('../src/core/environments', () => environmentMocks);

const WIDTHS = [320, 360, 400, 480, 530, 560, 660, 800] as const;
const HEIGHTS = [320, 360] as const;
const SIZE_CASES = WIDTHS.flatMap((width) => HEIGHTS.map((height) => [width, height] as const));

function canvasContext(): CanvasRenderingContext2D {
  const gradient = { addColorStop: vi.fn() };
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
    rect: vi.fn(),
    clip: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    arcTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillRect: vi.fn(),
    clearRect: vi.fn(),
    fillText: vi.fn(),
    drawImage: vi.fn(),
    createLinearGradient: vi.fn(() => gradient),
    measureText: vi.fn((text: string) => ({ width: text.length * 7 })),
  } as unknown as CanvasRenderingContext2D;
}

class FakeImage {
  complete = true;
  naturalWidth = 2048;
  naturalHeight = 1024;
  onload: (() => void) | null = null;
  src = '';
}

function spatialWindow(): WindowState {
  return {
    id: 'window-1',
    appId: 'browser',
    title: 'Focused browser window',
    position: { x: 0, y: 0, z: -6 },
    quaternion: { x: 0, y: 0, z: 0, w: 1 },
    size: { width: 4, height: 2 },
    rotation: { x: 0, y: 0, z: 0 },
    mode: 'world',
    minimized: false,
    maximized: false,
    z: 1,
  };
}

function appHarness(width: number, height: number, vr = false) {
  const ctx = canvasContext();
  const canvas = { width, height, context: ctx } as unknown as HTMLCanvasElement;
  const requestRender = vi.fn();
  const pickFiles = vi.fn(async () => [] as File[]);
  const requestText = vi.fn(async () => null);
  const requestConfirm = vi.fn(async () => false);
  const notify = vi.fn();
  const updateSettings = vi.fn();
  const recalibrate = vi.fn();
  const setEnvironment = vi.fn();
  const arrangeWindows = vi.fn();
  const toggleWindowAnchor = vi.fn(() => true);
  const moveWindowDepth = vi.fn(() => true);
  const focusWindow = vi.fn();
  const closeWindow = vi.fn();
  const window = spatialWindow();
  const context = {
    window: { id: 'system-layout-test', canvas, context: ctx, requestRender },
    pickFiles,
    requestText,
    requestConfirm,
    notify,
    updateSettings,
    recalibrate,
    setEnvironment,
    arrangeWindows,
    toggleWindowAnchor,
    moveWindowDepth,
    focusWindow,
    closeWindow,
    listWindows: () => [window],
    getSettings: () => ({ ...DEFAULT_SETTINGS }),
    isVrActive: () => vr,
  } as unknown as ApplicationContext;
  return {
    context,
    ctx,
    requestRender,
    pickFiles,
    requestText,
    updateSettings,
    recalibrate,
    arrangeWindows,
    toggleWindowAnchor,
    moveWindowDepth,
    focusWindow,
    closeWindow,
  };
}

function click(app: ApplicationInstance, rect: SystemLayoutRect): boolean {
  return app.pointer?.(rect.x + rect.width / 2, rect.y + rect.height / 2, { type: 'pointerup' } as PointerEvent) ?? false;
}

function expectControls(rects: SystemLayoutRect[], width: number, height = Number.POSITIVE_INFINITY): void {
  rects.forEach((rect, index) => {
    expect(Number.isFinite(rect.x)).toBe(true);
    expect(Number.isFinite(rect.y)).toBe(true);
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.y).toBeGreaterThanOrEqual(0);
    expect(rect.width).toBeGreaterThan(0);
    expect(rect.height).toBeGreaterThan(0);
    expect(rect.x + rect.width).toBeLessThanOrEqual(width + 1e-9);
    expect(rect.y + rect.height).toBeLessThanOrEqual(height + 1e-9);
    rects.slice(index + 1).forEach((other) => {
      const overlaps = rect.x < other.x + other.width && rect.x + rect.width > other.x
        && rect.y < other.y + other.height && rect.y + rect.height > other.y;
      expect(overlaps).toBe(false);
    });
  });
}

function expectNoIntersection(first: SystemLayoutRect, second: SystemLayoutRect): void {
  const overlaps = first.x < second.x + second.width && first.x + first.width > second.x
    && first.y < second.y + second.height && first.y + first.height > second.y;
  expect(overlaps).toBe(false);
}

function offset(rect: SystemLayoutRect, y: number): SystemLayoutRect {
  return { ...rect, y: rect.y + y };
}

const instances: ApplicationInstance[] = [];

function track(app: ApplicationInstance): ApplicationInstance {
  instances.push(app);
  return app;
}

async function loadedFilesApp(width: number, height: number) {
  const harness = appHarness(width, height);
  const app = track(createFilesApp(harness.context));
  await vi.waitFor(() => expect(harness.requestRender).toHaveBeenCalledTimes(3));
  return { ...harness, app };
}

beforeEach(() => {
  vi.clearAllMocks();
  environmentMocks.listCustomEnvironments.mockReturnValue([]);
  const file: StoredFile = {
    id: 'file-1',
    name: 'Reference photo.jpg',
    type: 'image/jpeg',
    size: 2048,
    createdAt: 100,
    blob: new File(['photo'], 'Reference photo.jpg', { type: 'image/jpeg' }),
  };
  const scan: ScanRecord = {
    id: 'scan-1',
    name: 'Scan matrix',
    createdAt: 200,
    pointCount: 12,
    points: [],
    method: 'feature-tracked-rgb-estimate',
  };
  vi.spyOn(storage, 'listFileMetadata').mockResolvedValue([{ id: file.id, name: file.name, type: file.type, size: file.size, createdAt: file.createdAt }]);
  vi.spyOn(storage, 'list').mockResolvedValue([{ key: 'scan:scan-1', value: scan }]);
  vi.spyOn(storage, 'putFile').mockImplementation(async (value) => ({ ...file, id: value.name, name: value.name, blob: value }));
  vi.spyOn(storage, 'remove').mockResolvedValue(undefined);
  vi.spyOn(uiSound, 'play').mockReturnValue(false);
  vi.stubGlobal('Image', FakeImage);
});

afterEach(() => {
  instances.splice(0).forEach((app) => app.destroy?.());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Files responsive layout', () => {
  it.each(SIZE_CASES)('keeps toolbar, row text and controls separated at %ix%i', async (width, height) => {
    const { app, ctx } = await loadedFilesApp(width, height);
    const layout = filesLayout(width);
    const rowY = layout.contentTop + 4;
    const controls = layout.controls.map((rect) => offset(rect, rowY));
    expectControls(layout.toolbar, width, height);
    expectControls(controls, width, height);
    expect(layout.textWidth).toBeGreaterThan(0);

    const text = { x: 58, y: rowY + 8, width: layout.textWidth, height: 34 };
    controls.forEach((control) => expectNoIntersection(text, control));
    app.render(ctx, width, height, 0);
    const name = vi.mocked(ctx.fillText).mock.calls.find(([value]) => String(value).startsWith('Scan matrix'));
    expect(name?.[3]).toBe(layout.textWidth);
    expect(String(name?.[0]).length).toBeGreaterThan(0);
  });

  it.each(WIDTHS)('dispatches every wrapped toolbar button from its center at width %i', async (width) => {
    const { app, ctx, pickFiles, requestText } = await loadedFilesApp(width, 360);
    app.render(ctx, width, 360, 0);
    const toolbar = filesLayout(width).toolbar;
    const refreshCount = vi.mocked(storage.listFileMetadata).mock.calls.length;

    expect(click(app, toolbar[0])).toBe(true);
    expect(storage.listFileMetadata).toHaveBeenCalledTimes(refreshCount + 1);
    expect(click(app, toolbar[1])).toBe(true);
    expect(storage.listFileMetadata).toHaveBeenCalledTimes(refreshCount + 2);
    expect(click(app, toolbar[2])).toBe(true);
    expect(requestText).toHaveBeenCalledOnce();
    expect(click(app, toolbar[3])).toBe(true);
    expect(pickFiles).toHaveBeenCalledWith('*/*', true);
    expect(click(app, toolbar[4])).toBe(true);
    expect(storage.listFileMetadata).toHaveBeenCalledTimes(refreshCount + 3);
  });
});

describe('Settings responsive layout', () => {
  it.each(SIZE_CASES)('constrains labels and separates footer controls at %ix%i', (width, height) => {
    const harness = appHarness(width, height);
    const app = track(createSettingsApp(harness.context));
    const footer = settingsFooterLayout(width, height);
    const adjust = { x: width - 142, y: 55, width: 112, height: 34 };
    const pageSize = settingsPageSize(height, width);
    expectControls([adjust, ...footer], width, height);
    expect(44 + (pageSize - 1) * 64 + 56).toBeLessThanOrEqual(footer[0].y);

    app.render(harness.ctx, width, height, 0);
    const label = vi.mocked(harness.ctx.fillText).mock.calls.find(([value]) => value === 'Interface palette');
    expect(label?.[3]).toBe(width - 184);
    expect(30 + (label?.[3] ?? 0)).toBeLessThanOrEqual(adjust.x);
    expect(click(app, adjust)).toBe(true);
    expect(harness.updateSettings).toHaveBeenCalledWith({ palette: 'lagoon' });
    expect(click(app, footer[0])).toBe(true);
    expect(harness.recalibrate).toHaveBeenCalledOnce();

    expect(click(app, footer[2])).toBe(true);
    app.render(harness.ctx, width, height, 0);
    expect(click(app, footer[1])).toBe(true);
    app.render(harness.ctx, width, height, 0);
    expect(vi.mocked(harness.ctx.fillText).mock.calls.some(([value]) => String(value).startsWith('Next 1/'))).toBe(true);
  });
});

describe('Environments responsive layout', () => {
  it.each(SIZE_CASES)('wraps navigation and preserves readable cards at %ix%i', (width, height) => {
    const harness = appHarness(width, height);
    const app = track(createEnvironmentsApp(harness.context));
    const pageSize = environmentPageSize(width, height);
    const pages = Math.ceil(4 / pageSize);
    const header = environmentHeaderLayout(width, pages);
    const status = { x: header.statusX, y: 24, width: header.statusWidth, height: 14 };
    const metrics = environmentCardMetrics(width, height, pageSize);
    expectControls(header.actions, width, height);
    expect(status.width).toBeGreaterThan(0);
    header.actions.forEach((action) => expectNoIntersection(status, action));
    expect(metrics.cardHeight).toBeGreaterThanOrEqual(112);

    for (let index = 0; index < pageSize; index += 1) {
      const column = index % metrics.columns;
      const row = Math.floor(index / metrics.columns);
      const x = 16 + column * (metrics.cardWidth + 14);
      const y = header.contentTop + row * (metrics.cardHeight + 12);
      const button = { x: x + 16, y: y + metrics.cardHeight - 46, width: metrics.cardWidth - 32, height: 32 };
      const text = { x: x + 18, y: y + 18, width: metrics.cardWidth - 36, height: 36 };
      expectControls([button], width, height);
      expectNoIntersection(text, button);
      expect(y + metrics.cardHeight).toBeLessThanOrEqual(height - 12 + 1e-9);
    }

    app.render(harness.ctx, width, height, 0);
    const gallery = vi.mocked(harness.ctx.fillText).mock.calls.find(([value]) => value === 'Gallery 360');
    expect(gallery?.[3]).toBe(metrics.cardWidth - 36);
    expect(click(app, header.actions[0])).toBe(true);
    expect(harness.pickFiles).toHaveBeenCalledWith('image/jpeg,image/png,image/webp', false);
    if (header.actions[2]) {
      expect(click(app, header.actions[2])).toBe(true);
      app.render(harness.ctx, width, height, 0);
      expect(click(app, header.actions[1])).toBe(true);
      app.render(harness.ctx, width, height, 0);
      expect(vi.mocked(harness.ctx.fillText).mock.calls.some(([value]) => String(value).startsWith('Next 1/'))).toBe(true);
    }
  });

  it('disables both gallery import controls in VR', () => {
    const harness = appHarness(320, 320, true);
    const app = track(createEnvironmentsApp(harness.context));
    const header = environmentHeaderLayout(320, 4);
    const metrics = environmentCardMetrics(320, 320, 1);
    const galleryButton = { x: 32, y: header.contentTop + metrics.cardHeight - 30, width: metrics.cardWidth - 32, height: 32 };
    app.render(harness.ctx, 320, 320, 0);

    expect(click(app, header.actions[0])).toBe(true);
    expect(click(app, galleryButton)).toBe(true);
    expect(harness.pickFiles).not.toHaveBeenCalled();
  });

  it('keeps the gallery card actionable outside VR', () => {
    const harness = appHarness(320, 320);
    const app = track(createEnvironmentsApp(harness.context));
    const header = environmentHeaderLayout(320, 4);
    const metrics = environmentCardMetrics(320, 320, 1);
    const galleryButton = { x: 32, y: header.contentTop + metrics.cardHeight - 30, width: metrics.cardWidth - 32, height: 32 };
    app.render(harness.ctx, 320, 320, 0);

    expect(click(app, galleryButton)).toBe(true);
    expect(harness.pickFiles).toHaveBeenCalledWith('image/jpeg,image/png,image/webp', false);
  });
});

describe('Window Manager application responsive layout', () => {
  it.each(SIZE_CASES)('wraps header actions and keeps compact identity and controls visible at %ix%i', (width, height) => {
    const harness = appHarness(width, height);
    const app = track(createWindowManagerApp(harness.context));
    const layout = windowManagerLayout(width);
    const rowY = layout.listTop + 4;
    const controls = layout.controls.map((rect) => offset(rect, rowY));
    const status = { x: 18, y: 18, width: layout.statusWidth, height: 14 };
    const text = { x: 56, y: rowY + 8, width: layout.textWidth, height: 34 };
    expectControls(layout.headerActions, width, height);
    expectControls(controls, width, height);
    layout.headerActions.forEach((action) => expectNoIntersection(status, action));
    controls.forEach((control) => expectNoIntersection(text, control));
    expect(layout.textWidth).toBeGreaterThan(0);

    app.render(harness.ctx, width, height, 0);
    const title = vi.mocked(harness.ctx.fillText).mock.calls.find(([value]) => value === 'Focused browser window');
    expect(title?.[3]).toBe(layout.textWidth);
    expect(click(app, layout.headerActions[0])).toBe(true);
    expect(harness.arrangeWindows).toHaveBeenCalledOnce();
    expect(click(app, layout.headerActions[1])).toBe(true);
    expect(harness.toggleWindowAnchor).toHaveBeenCalledWith('window-1');
    layout.controls.forEach((control) => expect(click(app, offset(control, rowY))).toBe(true));
    expect(harness.toggleWindowAnchor).toHaveBeenCalledTimes(2);
    expect(harness.moveWindowDepth).toHaveBeenNthCalledWith(1, 'window-1', 0.5);
    expect(harness.moveWindowDepth).toHaveBeenNthCalledWith(2, 'window-1', -0.5);
    expect(harness.focusWindow).toHaveBeenCalledOnce();
    expect(harness.closeWindow).toHaveBeenCalledWith('window-1');
  });

  it('preserves desktop header and row coordinates', () => {
    expect(filesLayout(1024).toolbar).toEqual([
      { x: 16, y: 12, width: 92, height: 34 },
      { x: 120, y: 12, width: 92, height: 34 },
      { x: 224, y: 12, width: 94, height: 34 },
      { x: 806, y: 12, width: 96, height: 34 },
      { x: 912, y: 12, width: 96, height: 34 },
    ]);
    expect(filesLayout(1024, 2).controls).toEqual([
      { x: 792, y: 10, width: 66, height: 34 },
      { x: 940, y: 10, width: 68, height: 34 },
    ]);
    expect(settingsFooterLayout(1024, 640)).toEqual([
      { x: 16, y: 588, width: 190, height: 38 },
      { x: 806, y: 588, width: 94, height: 38 },
      { x: 912, y: 588, width: 96, height: 38 },
    ]);
    expect(windowManagerLayout(1024).headerActions).toEqual([
      { x: 820, y: 8, width: 188, height: 28 },
      { x: 616, y: 8, width: 188, height: 28 },
    ]);
    expect(windowManagerLayout(1024).controls.map(({ x, y, width, height }) => ({ x, y, width, height }))).toEqual([
      { x: 594, y: 14, width: 62, height: 34 },
      { x: 662, y: 14, width: 62, height: 34 },
      { x: 798, y: 14, width: 62, height: 34 },
      { x: 866, y: 14, width: 62, height: 34 },
      { x: 934, y: 14, width: 62, height: 34 },
    ]);
  });
});
