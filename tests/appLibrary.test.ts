import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppLibrary } from '../src/applications/appLibrary';
import { APPLICATIONS, getApplication } from '../src/applications/registry';
import { beginCanvasActionCapture, capturedCanvasActions, type CanvasAction } from '../src/applications/ui';
import { uiSound } from '../src/core/uiSound';
import { drawInterfaceIcon } from '../src/spatial/interfaceIcons';
import type { ApplicationContext, ApplicationDefinition, ApplicationInstance } from '../src/types';

// The icon renderer has its own tests; Node does not provide browser Path2D.
vi.mock('../src/spatial/interfaceIcons', () => ({ drawInterfaceIcon: vi.fn() }));

type Rect = Pick<CanvasAction, 'x' | 'y' | 'width' | 'height'>;
interface PaintedText extends Rect { text: string; size: number }

function canvasHarness() {
  const text: PaintedText[] = [];
  const points: Array<{ x: number; y: number }> = [];
  const rects: Rect[] = [];
  const states: Array<{ font: string; textAlign: CanvasTextAlign; textBaseline: CanvasTextBaseline }> = [];
  const fontSize = (): number => Number(/([\d.]+)px/.exec(canvas.font)?.[1] ?? 10);
  const canvas = {
    fillStyle: '', strokeStyle: '', lineWidth: 1,
    font: '10px sans-serif', textAlign: 'left', textBaseline: 'alphabetic',
    beginPath: vi.fn(), closePath: vi.fn(), fill: vi.fn(), stroke: vi.fn(), clip: vi.fn(),
    moveTo: vi.fn((x: number, y: number) => points.push({ x, y })),
    lineTo: vi.fn((x: number, y: number) => points.push({ x, y })),
    arcTo: vi.fn((x1: number, y1: number, x2: number, y2: number) => points.push({ x: x1, y: y1 }, { x: x2, y: y2 })),
    rect: vi.fn((x: number, y: number, width: number, height: number) => rects.push({ x, y, width, height })),
    fillRect: vi.fn((x: number, y: number, width: number, height: number) => rects.push({ x, y, width, height })),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    save: vi.fn(() => states.push({ font: canvas.font, textAlign: canvas.textAlign, textBaseline: canvas.textBaseline })),
    restore: vi.fn(() => Object.assign(canvas, states.pop())),
    measureText: vi.fn((value: string) => ({ width: value.length * fontSize() * 0.52 })),
    fillText: vi.fn((value: string, x: number, y: number, maxWidth?: number) => {
      const size = fontSize();
      const width = Math.min(canvas.measureText(value).width, maxWidth ?? Number.POSITIVE_INFINITY);
      const left = canvas.textAlign === 'center' ? x - width / 2 : canvas.textAlign === 'right' ? x - width : x;
      const top = canvas.textBaseline === 'middle' ? y - size / 2 : y - size;
      text.push({ text: value, x: left, y: top, width, height: size, size });
    }),
  } as unknown as CanvasRenderingContext2D;
  return { canvas, text, points, rects };
}

function harness(getApplications: () => ApplicationDefinition[] = () => APPLICATIONS) {
  const requestRender = vi.fn();
  const openApp = vi.fn();
  const close = vi.fn();
  const isVrActive = vi.fn(() => false);
  const context = { window: { requestRender, close }, openApp, isVrActive } as unknown as ApplicationContext;
  const app = createAppLibrary(context, getApplications);
  const drawing = canvasHarness();
  const render = (width = 1024, height = 548): CanvasAction[] => {
    drawing.text.length = 0;
    drawing.points.length = 0;
    drawing.rects.length = 0;
    vi.mocked(drawInterfaceIcon).mockClear();
    beginCanvasActionCapture(drawing.canvas);
    app.render(drawing.canvas, width, height, 0);
    return capturedCanvasActions(drawing.canvas);
  };
  return { app, context, requestRender, openApp, close, isVrActive, render, ...drawing };
}

function control(actions: CanvasAction[], name: string): CanvasAction {
  const result = actions.find((action) => action.label === name || action.label?.startsWith(`${name},`));
  if (!result) throw new Error(`Missing canvas action: ${name}`);
  return result;
}

function tiles(actions: CanvasAction[]): CanvasAction[] {
  return actions.filter((action) => action.label?.startsWith('Open '));
}

function tap(app: ApplicationInstance, action: Rect, type = 'pointerup'): boolean {
  return app.pointer?.(action.x + action.width / 2, action.y + action.height / 2, { type } as PointerEvent) ?? false;
}

function expectBounds(rect: Rect, width: number, height: number): void {
  expect(rect.x).toBeGreaterThanOrEqual(0);
  expect(rect.y).toBeGreaterThanOrEqual(0);
  expect(rect.width).toBeGreaterThan(0);
  expect(rect.height).toBeGreaterThan(0);
  expect(rect.x + rect.width).toBeLessThanOrEqual(width + 0.001);
  expect(rect.y + rect.height).toBeLessThanOrEqual(height + 0.001);
}

function expectNoOverlap(rects: Rect[]): void {
  rects.forEach((rect, index) => {
    rects.slice(index + 1).forEach((other) => {
      expect(rect.x < other.x + other.width && rect.x + rect.width > other.x
        && rect.y < other.y + other.height && rect.y + rect.height > other.y).toBe(false);
    });
  });
}

const available = APPLICATIONS.filter((application) => application.id !== 'app-library');
const custom: ApplicationDefinition = {
  id: 'custom-workspace', name: 'Custom workspace', icon: '', color: '#c0b0ff', description: '',
  create: () => ({ render: () => undefined }),
};

beforeEach(() => {
  vi.spyOn(uiSound, 'play').mockReturnValue(false);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('application library registration and navigation', () => {
  it('registers the real stereo-safe spatial factory and excludes itself', () => {
    const definition = getApplication('app-library');
    expect(definition).toMatchObject({ name: 'App Library', color: '#9fc5ff', stereoSafe: true, spatialOnly: true });
    const h = harness();
    const app = definition!.create(h.context);
    beginCanvasActionCapture(h.canvas);
    app.render(h.canvas, 1024, 548, 0);
    expect(tiles(capturedCanvasActions(h.canvas))).toHaveLength(8);
    expect(capturedCanvasActions(h.canvas).some((action) => action.label === 'Open App Library')).toBe(false);
    expect(h.text.some(({ text }) => text === `${available.length} apps`)).toBe(true);
  });

  it.each([[1024, 548, 8], [320, 260, 4]])('opens every real and custom app through pagination at %i×%i', (width, height, pageSize) => {
    const applications = [...APPLICATIONS, custom];
    const h = harness(() => applications);
    const expected = applications.filter((application) => application.id !== 'app-library');
    const pageCount = Math.ceil(expected.length / pageSize);
    for (let page = 0; page < pageCount; page += 1) {
      const actions = h.render(width, height);
      expect(tiles(actions)).toHaveLength(Math.min(pageSize, expected.length - page * pageSize));
      expect(control(actions, 'Previous').enabled).toBe(page > 0);
      expect(control(actions, 'Next').enabled).toBe(page < pageCount - 1);
      expect(h.text.some(({ text }) => text === `Page ${page + 1} of ${pageCount}`)).toBe(true);
      tiles(actions).forEach((action) => expect(tap(h.app, action)).toBe(true));
      if (page < pageCount - 1) expect(tap(h.app, control(actions, 'Next'))).toBe(true);
    }
    expect(h.openApp.mock.calls.map(([id]) => id)).toEqual(expected.map((application) => application.id));
    expect(h.close).not.toHaveBeenCalled();
    expect(h.requestRender).toHaveBeenCalledTimes(expected.length + pageCount - 1);

    for (let page = pageCount - 1; page > 0; page -= 1) tap(h.app, control(h.render(width, height), 'Previous'));
    const first = h.render(width, height);
    expect(control(first, 'Previous').enabled).toBe(false);
    expect(tiles(first)[0].label).toBe(`Open ${expected[0].name}`);
  });

  it.each([0, 1, 8])('disables both pagination boundaries with %i apps', (count) => {
    const h = harness(() => available.slice(0, count));
    const actions = h.render();
    expect(tiles(actions)).toHaveLength(count);
    for (const name of ['Previous', 'Next']) {
      const button = control(actions, name);
      expect(button.enabled).toBe(false);
      expect(tap(h.app, button)).toBe(true);
    }
    expect(h.requestRender).not.toHaveBeenCalled();
    expect(h.openApp).not.toHaveBeenCalled();
    expect(h.text.some(({ text }) => text === 'Page 1 of 1')).toBe(true);
    if (count === 0) expect(h.text.some(({ text }) => text === 'No apps in this category')).toBe(true);
  });

  it('does not count or display the library when it is the only registered app', () => {
    const h = harness(() => [getApplication('app-library')!]);
    expect(tiles(h.render())).toEqual([]);
    expect(h.text.some(({ text }) => text === '0 apps')).toBe(true);
  });

  it('consumes the last-page disabled control without requesting a render', () => {
    const h = harness(() => available.slice(0, 9));
    tap(h.app, control(h.render(), 'Next'));
    const actions = h.render();
    expect(control(actions, 'Next').enabled).toBe(false);
    h.requestRender.mockClear();
    expect(tap(h.app, control(actions, 'Next'))).toBe(true);
    expect(h.requestRender).not.toHaveBeenCalled();
    expect(h.openApp).not.toHaveBeenCalled();
  });
});

describe('application library categories and live registry', () => {
  it.each([
    ['Essentials', ['notes', 'calculator', 'clock', 'browser', 'files']],
    ['Media', ['photos', 'video', 'music', 'spotify', 'youtube', 'camera']],
    ['Play', ['memory', 'echo', 'reflex']],
  ] as const)('filters %s by fixed application IDs and resets pagination', (category, ids) => {
    const h = harness();
    tap(h.app, control(h.render(), 'Next'));
    const before = h.render();
    expect(control(before, 'All').pressed).toBe(true);
    tap(h.app, control(before, category));
    const actions = h.render();
    const expected = available.filter((application) => (ids as readonly string[]).includes(application.id));
    expect(tiles(actions).map((action) => action.label)).toEqual(expected.map((application) => `Open ${application.name}`));
    expect(control(actions, category)).toMatchObject({ pressed: true, label: `${category}, ${expected.length} apps` });
    expect(control(actions, 'All').pressed).toBe(false);
    expect(control(actions, 'Previous').enabled).toBe(false);
    expect(control(actions, 'Next').enabled).toBe(false);
    expect(h.requestRender).toHaveBeenCalledTimes(2);
  });

  it('keeps custom apps in All rather than inferring categories from names', () => {
    const renamed = { ...custom, name: 'Camera Music Notes' };
    const h = harness(() => [renamed]);
    let actions = h.render();
    expect(tiles(actions)[0].label).toBe('Open Camera Music Notes');
    for (const category of ['Essentials', 'Media', 'Play']) {
      tap(h.app, control(actions, category));
      actions = h.render();
      expect(tiles(actions)).toEqual([]);
      expect(control(actions, category).label).toBe(`${category}, 0 apps`);
    }
    tap(h.app, control(actions, 'All'));
    expect(tiles(h.render())[0].label).toBe('Open Camera Music Notes');
  });

  it('re-reads registry contents, updates counts, and clamps pages after removal', () => {
    let applications = [...APPLICATIONS];
    const getApplications = vi.fn(() => applications);
    const h = harness(getApplications);
    for (let index = 1; index < Math.ceil(available.length / 8); index += 1) tap(h.app, control(h.render(), 'Next'));
    applications = [getApplication('app-library')!, custom];
    const actions = h.render();
    expect(tiles(actions).map((action) => action.label)).toEqual(['Open Custom workspace']);
    expect(control(actions, 'All').label).toBe('All, 1 app');
    expect(h.text.some(({ text }) => text === '1 app')).toBe(true);
    expect(h.text.some(({ text }) => text === 'Page 1 of 1')).toBe(true);
    expect(control(actions, 'Previous').enabled).toBe(false);
    applications.push(getApplication('notes')!);
    expect(tiles(h.render()).map((action) => action.label)).toEqual(['Open Custom workspace', 'Open Notes']);
    expect(getApplications).toHaveBeenCalledTimes(Math.ceil(available.length / 8) + 1);
  });

  it('clamps the page when a wider canvas increases page capacity', () => {
    const h = harness(() => available.slice(0, 9));
    tap(h.app, control(h.render(320, 260), 'Next'));
    tap(h.app, control(h.render(320, 260), 'Next'));
    const actions = h.render(1024, 548);
    expect(h.text.some(({ text }) => text === 'Page 2 of 2')).toBe(true);
    expect(tiles(actions).map((action) => action.label)).toEqual([`Open ${available[8].name}`]);
    expect(control(actions, 'Next').enabled).toBe(false);
  });
});

describe('application library hand and accessible actions', () => {
  it('activates the entire tile, keeps the library open, and exposes a real accessible action', () => {
    const h = harness(() => [custom]);
    const tile = control(h.render(), 'Open Custom workspace');
    expect(h.app.pointer?.(tile.x + 1, tile.y + 1, { type: 'pointerup' } as PointerEvent)).toBe(true);
    expect(h.app.pointer?.(tile.x + tile.width - 1, tile.y + tile.height - 1, { type: 'click' } as MouseEvent)).toBe(true);
    tile.action();
    expect(h.openApp.mock.calls).toEqual([[custom.id], [custom.id], [custom.id]]);
    expect(h.requestRender).toHaveBeenCalledTimes(3);
    expect(h.close).not.toHaveBeenCalled();
    expect(tiles(h.render())).toHaveLength(1);
  });

  it.each(['pointerdown', 'pointermove', 'pointercancel', 'mouseup'])('ignores %s instead of accidentally opening an app', (type) => {
    const h = harness();
    const actions = h.render();
    expect(tap(h.app, tiles(actions)[0], type)).toBe(false);
    expect(tap(h.app, control(actions, 'Media'), type)).toBe(false);
    expect(tap(h.app, control(actions, 'Next'), type)).toBe(false);
    expect(h.openApp).not.toHaveBeenCalled();
    expect(h.requestRender).not.toHaveBeenCalled();
  });

  it('ignores taps outside controls and replaces hit regions on every render', () => {
    let applications = [custom];
    const h = harness(() => applications);
    const oldTile = tiles(h.render())[0];
    expect(h.app.pointer?.(0, 0, { type: 'pointerup' } as PointerEvent)).toBe(false);
    applications = [];
    expect(tiles(h.render())).toEqual([]);
    expect(tap(h.app, oldTile)).toBe(false);
    expect(h.openApp).not.toHaveBeenCalled();
  });
});

describe('application library canvas presentation', () => {
  it.each([[320, 260, 2], [320, 548, 2], [600, 380, 2], [1024, 260, 4], [1024, 548, 4]])('keeps drawing and non-overlapping actions in bounds at %i×%i', (width, height, columns) => {
    const h = harness();
    const actions = h.render(width, height);
    actions.forEach((action) => expectBounds(action, width, height));
    expectNoOverlap(actions);
    expect(tiles(actions)).toHaveLength(columns * 2);
    expect(new Set(tiles(actions).map((tile) => tile.x)).size).toBe(columns);
    expect(new Set(tiles(actions).map((tile) => tile.y)).size).toBe(2);
    h.rects.forEach((rect) => expectBounds(rect, width, height));
    h.text.forEach((text) => expectBounds(text, width, height));
    expectNoOverlap(h.text);
    h.points.forEach(({ x, y }) => {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(width);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(height);
    });
    for (const [, , x, y, size] of vi.mocked(drawInterfaceIcon).mock.calls) expectBounds({ x, y, width: size, height: size }, width, height);
    if (width === 1024 && height === 548) {
      expect(h.text.find(({ text }) => text === 'App Library')?.size).toBe(28);
      expect(h.text.find(({ text }) => text === available[0].name)?.size).toBe(20);
    }
  });

  it('clips long names and descriptions while preserving complete accessible labels', () => {
    const name = 'A very long application name that cannot fit inside a compact tile';
    const h = harness(() => [{ ...custom, name, description: 'A detailed description '.repeat(12) }]);
    const action = tiles(h.render(320, 260))[0];
    expect(action.label).toBe(`Open ${name}`);
    expect(h.text.some(({ text }) => text.endsWith('…'))).toBe(true);
    h.text.filter(({ y }) => y >= action.y && y < action.y + action.height).forEach((text) => {
      expect(text.x).toBeGreaterThanOrEqual(action.x);
      expect(text.x + text.width).toBeLessThanOrEqual(action.x + action.width);
    });
  });

  it('shows honest application hints and switches instructions with actual VR state', () => {
    const h = harness(() => [getApplication('browser')!, getApplication('youtube')!, getApplication('companion')!, custom]);
    h.render();
    expect(h.text.filter(({ text }) => text === 'Web · VR limited')).toHaveLength(2);
    expect(h.text.some(({ text }) => text === 'External sensor')).toBe(true);
    expect(h.text.some(({ text }) => text === 'Local workspace')).toBe(true);
    expect(h.text.some(({ text }) => text === 'Select an app to open')).toBe(true);
    h.isVrActive.mockReturnValue(true);
    h.render();
    expect(h.text.some(({ text }) => text === 'Point and pinch to open')).toBe(true);
    expect(h.text.some(({ text }) => text === 'Select an app to open')).toBe(false);
  });
});
