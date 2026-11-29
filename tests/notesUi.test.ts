import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NOTES_STORAGE_KEY,
  createNote,
  createNotesApp,
  noteAsText,
  notesLayout,
  parseNotesDocument,
  type NotesStorage,
  type NotesToolbarAction,
} from '../src/applications/notes';
import type { ApplicationContext, ApplicationInstance } from '../src/types';

function memoryStorage(initial: unknown = undefined) {
  const values = new Map<string, unknown>();
  if (initial !== undefined) values.set(NOTES_STORAGE_KEY, structuredClone(initial));
  return {
    values,
    get: async <T>(key: string): Promise<T | undefined> => structuredClone(values.get(key)) as T | undefined,
    set: vi.fn(async (key: string, value: unknown): Promise<void> => { values.set(key, structuredClone(value)); }),
  };
}

function fakeCanvasContext(): CanvasRenderingContext2D {
  return {
    fillStyle: '',
    strokeStyle: '',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    lineWidth: 1,
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    arcTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    translate: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 7 })),
  } as unknown as CanvasRenderingContext2D;
}

function appContext(width = 1024, height = 548, vr = false) {
  const ctx = fakeCanvasContext();
  const canvas = { width, height, context: ctx } as unknown as HTMLCanvasElement;
  const requestRender = vi.fn();
  const requestText = vi.fn(async (): Promise<string | null> => null);
  const requestConfirm = vi.fn(async (): Promise<boolean> => false);
  const context = {
    window: { id: 'notes-ui-test', canvas, context: ctx, requestRender },
    requestText,
    requestConfirm,
    isVrActive: () => vr,
  } as unknown as ApplicationContext;
  return { context, ctx, canvas, requestRender, requestText, requestConfirm };
}

function click(app: ApplicationInstance, x: number, y: number): boolean {
  return app.pointer?.(x, y, { type: 'pointerup' } as PointerEvent) ?? false;
}

function clickAction(app: ApplicationInstance, id: NotesToolbarAction, width = 1024, hasSearchQuery = false): boolean {
  const bounds = notesLayout(width, hasSearchQuery).actions[id];
  return click(app, bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
}

function renderedText(ctx: CanvasRenderingContext2D): string[] {
  return vi.mocked(ctx.fillText).mock.calls.map(([text]) => String(text));
}

function render(app: ApplicationInstance, harness: ReturnType<typeof appContext>, width = 1024, height = 548): void {
  harness.canvas.width = width;
  harness.canvas.height = height;
  app.render(harness.ctx, width, height, 0);
}

async function waitForText(app: ApplicationInstance, harness: ReturnType<typeof appContext>, text: string): Promise<void> {
  await vi.waitFor(() => {
    render(app, harness);
    expect(renderedText(harness.ctx).join(' ')).toContain(text);
  });
}

const instances: ApplicationInstance[] = [];

function notesApp(context: ApplicationContext, storage: NotesStorage, debounceMs = 60_000): ApplicationInstance {
  const app = createNotesApp(context, { storage, debounceMs, now: () => 50, createId: () => 'created' });
  instances.push(app);
  return app;
}

beforeEach(() => {
  vi.useRealTimers();
});

afterEach(() => {
  instances.splice(0).forEach((app) => app.destroy?.());
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Notes responsive Canvas UI', () => {
  it('wraps every toolbar action without overlap and keeps the sidebar compact', () => {
    for (const width of [1024, 490, 420, 360, 320]) {
      for (const hasSearchQuery of [false, true]) {
        const layout = notesLayout(width, hasSearchQuery);
        const bounds = Object.values(layout.actions);
        for (const bound of bounds) {
          expect(bound.x).toBeGreaterThanOrEqual(16);
          expect(bound.x + bound.width).toBeLessThanOrEqual(width - 16);
          expect(bound.y + bound.height).toBeLessThan(layout.statusY);
        }
        for (let left = 0; left < bounds.length; left += 1) {
          for (let right = left + 1; right < bounds.length; right += 1) {
            const a = bounds[left];
            const b = bounds[right];
            const overlaps = a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
            expect(overlaps).toBe(false);
          }
        }
        if (width < 560) expect(layout.sidebar).toBeLessThanOrEqual(width * 0.36);
        expect(Boolean(layout.actions.clearSearch)).toBe(hasSearchQuery);
      }
    }
    expect(notesLayout(360, true).toolbarHeight).toBeGreaterThan(notesLayout(1024, true).toolbarHeight);
  });

  it('disables loading and clean-state actions, and Edit never creates without a selection', async () => {
    let finishLoad!: (value: unknown) => void;
    const storage: NotesStorage = {
      get: <T>(): Promise<T | undefined> => new Promise<T | undefined>((resolve) => {
        finishLoad = (value) => resolve(value as T | undefined);
      }),
      set: vi.fn(async () => undefined),
    };
    const harness = appContext();
    const app = notesApp(harness.context, storage);
    render(app, harness);

    for (const action of ['newNote', 'edit', 'delete', 'saveNow', 'exportNote'] as const) {
      expect(clickAction(app, action)).toBe(true);
    }
    app.openKeyboard?.();
    expect(harness.requestText).not.toHaveBeenCalled();
    expect(harness.requestConfirm).not.toHaveBeenCalled();
    expect(storage.set).not.toHaveBeenCalled();

    finishLoad(undefined);
    await waitForText(app, harness, 'No local notes');
    render(app, harness);
    expect(clickAction(app, 'saveNow')).toBe(true);
    expect(clickAction(app, 'edit')).toBe(true);
    expect(clickAction(app, 'delete')).toBe(true);
    expect(clickAction(app, 'exportNote')).toBe(true);
    expect(storage.set).not.toHaveBeenCalled();
    expect(harness.requestText).not.toHaveBeenCalled();

    expect(clickAction(app, 'newNote')).toBe(true);
    expect(harness.requestText).toHaveBeenCalledOnce();
  });

  it('keeps Save disabled when loading fails without any note mutation', async () => {
    const storage: NotesStorage = {
      get: async <T>(): Promise<T | undefined> => { throw new Error('IndexedDB blocked'); },
      set: vi.fn(async () => undefined),
    };
    const harness = appContext();
    const app = notesApp(harness.context, storage);
    await waitForText(app, harness, 'Could not read IndexedDB: IndexedDB blocked');
    render(app, harness);

    expect(clickAction(app, 'saveNow')).toBe(true);
    expect(storage.set).not.toHaveBeenCalled();
    expect(clickAction(app, 'newNote')).toBe(true);
    expect(harness.requestText).toHaveBeenCalledOnce();
  });

  it('enables Save only for unsaved changes and consumes presses while a save is running', async () => {
    let finishSave!: () => void;
    const storage = memoryStorage({ schemaVersion: 1, notes: [createNote('Before', 10, 'one')] });
    storage.set.mockImplementation(() => new Promise<void>((resolve) => { finishSave = resolve; }));
    const harness = appContext();
    harness.requestText.mockResolvedValueOnce('Changed').mockResolvedValueOnce('Changed');
    const app = notesApp(harness.context, storage);
    await waitForText(app, harness, 'Before');
    render(app, harness);

    clickAction(app, 'saveNow');
    expect(storage.set).not.toHaveBeenCalled();
    clickAction(app, 'edit');
    await waitForText(app, harness, 'Changed');
    render(app, harness);
    clickAction(app, 'saveNow');
    await vi.waitFor(() => expect(storage.set).toHaveBeenCalledOnce());
    render(app, harness);
    clickAction(app, 'saveNow');
    expect(storage.set).toHaveBeenCalledOnce();

    finishSave();
    await waitForText(app, harness, 'All changes saved locally.');
    render(app, harness);
    clickAction(app, 'saveNow');
    expect(storage.set).toHaveBeenCalledOnce();

    clickAction(app, 'edit');
    await Promise.resolve();
    render(app, harness);
    clickAction(app, 'saveNow');
    expect(storage.set).toHaveBeenCalledOnce();
  });

  it('filters titles and bodies, reconciles selection, clears search, and shows no matches', async () => {
    const storage = memoryStorage({
      schemaVersion: 1,
      notes: [
        createNote('Needle title\nOther body', 10, 'gamma'),
        createNote('Beta heading\nContains Needle in body', 20, 'beta'),
        createNote('Alpha selection\nOther body', 30, 'alpha'),
      ],
    });
    const harness = appContext();
    harness.requestText.mockResolvedValueOnce('needle');
    const app = notesApp(harness.context, storage);
    await waitForText(app, harness, 'Alpha selection');
    render(app, harness);

    clickAction(app, 'search');
    await waitForText(app, harness, 'RESULTS  2 / 3');
    vi.mocked(harness.ctx.fillText).mockClear();
    render(app, harness, 1024, 548);
    expect(renderedText(harness.ctx)).not.toContain('Alpha selection');
    clickAction(app, 'edit', 1024, true);
    expect(harness.requestText).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Beta heading' }));

    clickAction(app, 'clearSearch', 1024, true);
    await waitForText(app, harness, 'NOTES  3');
    render(app, harness);
    expect(renderedText(harness.ctx)).toContain('Alpha selection');

    harness.requestText.mockResolvedValueOnce('missing');
    clickAction(app, 'search');
    await waitForText(app, harness, 'NO MATCHING NOTES');
    render(app, harness, 1024, 548);
    expect(renderedText(harness.ctx)).toContain('No matching notes');
    const requestCount = harness.requestText.mock.calls.length;
    clickAction(app, 'edit', 1024, true);
    clickAction(app, 'delete', 1024, true);
    clickAction(app, 'exportNote', 1024, true);
    app.openKeyboard?.();
    expect(harness.requestText).toHaveBeenCalledTimes(requestCount);
    expect(harness.requestConfirm).not.toHaveBeenCalled();
  });

  it('scrolls filtered results and resets list scrolling when search is cleared', async () => {
    const storage = memoryStorage({
      schemaVersion: 1,
      notes: [
        createNote('Other note', 100, 'other'),
        ...Array.from({ length: 12 }, (_, index) => createNote(`Match ${index}`, 90 - index, `match-${index}`)),
      ],
    });
    const harness = appContext();
    harness.requestText.mockResolvedValueOnce('match');
    const app = notesApp(harness.context, storage);
    await waitForText(app, harness, 'Match 0');
    render(app, harness);
    clickAction(app, 'search');
    await waitForText(app, harness, 'RESULTS  12 / 13');

    render(app, harness);
    vi.mocked(harness.ctx.translate).mockClear();
    app.pointer?.(100, 200, { type: 'pointermove' } as PointerEvent);
    app.scroll?.(10_000);
    render(app, harness, 1024, 548);
    expect(vi.mocked(harness.ctx.translate).mock.calls[0][1]).toBeLessThan(0);

    clickAction(app, 'clearSearch', 1024, true);
    vi.mocked(harness.ctx.translate).mockClear();
    render(app, harness);
    expect(vi.mocked(harness.ctx.translate).mock.calls[0][1]).toBeCloseTo(0);
  });

  it('downloads the selected note as text and all notes as a JSON backup, including failures', async () => {
    const savedNotes = [createNote('Selected\nBody text', 20, 'selected'), createNote('Older', 10, 'older')];
    const storage = memoryStorage({ schemaVersion: 1, notes: savedNotes });
    const harness = appContext();
    const blobs: Blob[] = [];
    const names: string[] = [];
    const anchor = { href: '', download: '', style: { display: '' }, click: vi.fn(), remove: vi.fn() };
    const append = vi.fn();
    vi.stubGlobal('document', { createElement: vi.fn(() => anchor), body: { append } });
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn((blob: Blob) => { blobs.push(blob); return `blob:notes-${blobs.length}`; }),
      revokeObjectURL: vi.fn(),
    });
    vi.spyOn(globalThis, 'setTimeout').mockReturnValue(0 as unknown as ReturnType<typeof setTimeout>);
    const app = notesApp(harness.context, storage);
    await waitForText(app, harness, 'Selected');
    render(app, harness);

    expect(clickAction(app, 'exportNote')).toBe(true);
    names.push(anchor.download);
    expect(names).toEqual(['Selected.txt']);
    expect(await blobs[0].text()).toBe(noteAsText(savedNotes[0]));
    expect(anchor.click).toHaveBeenCalledOnce();

    expect(clickAction(app, 'exportAll')).toBe(true);
    names.push(anchor.download);
    expect(names).toEqual(['Selected.txt', 'notes-backup.json']);
    expect(parseNotesDocument(JSON.parse(await blobs[1].text()))).toEqual(savedNotes);
    await waitForText(app, harness, 'Exported all 2 notes as a JSON backup.');

    vi.mocked(URL.createObjectURL).mockImplementation(() => { throw new Error('Download blocked'); });
    clickAction(app, 'exportNote');
    await waitForText(app, harness, 'Note export failed: Download blocked');
    render(app, harness);
    clickAction(app, 'exportAll');
    await waitForText(app, harness, 'Notes backup failed: Download blocked');
  });

  it('keeps multiline editing outside VR and discloses single-line VR entry', async () => {
    const storage = memoryStorage({ schemaVersion: 1, notes: [createNote('Outside VR', 10, 'one')] });
    const outside = appContext();
    const outsideApp = notesApp(outside.context, storage);
    await waitForText(outsideApp, outside, 'Outside VR');
    render(outsideApp, outside);
    clickAction(outsideApp, 'edit');
    expect(outside.requestText).toHaveBeenLastCalledWith(expect.objectContaining({ multiline: true }));

    const vr = appContext(360, 500, true);
    const vrApp = notesApp(vr.context, storage);
    await waitForText(vrApp, vr, 'Outside VR');
    vi.mocked(vr.ctx.fillText).mockClear();
    render(vrApp, vr, 360, 500);
    expect(clickAction(vrApp, 'edit', 360)).toBe(true);
    expect(vr.requestText).toHaveBeenLastCalledWith(expect.objectContaining({
      multiline: false,
      placeholder: expect.stringContaining('single-line'),
    }));
    expect(renderedText(vr.ctx).join(' ')).toContain('VR text entry is single-line');
  });
});
