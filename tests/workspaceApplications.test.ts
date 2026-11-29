import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  aiControlLayout,
  aiControlStates,
  aiScrollBounds,
  clampScroll,
  createAiApp,
  createLibraryApp,
  filterLibraryFiles,
  libraryControlLayout,
  libraryRowLayout,
  libraryScrollBounds,
  wrapText,
} from '../src/applications/workspace';
import { ai, AIError, type ChatMessage } from '../src/core/ai';
import type { ApplicationContext, ApplicationInstance, StoredFile, StoredFileMetadata } from '../src/types';

const backend = vi.hoisted(() => ({
  listFileMetadata: vi.fn(),
  getFile: vi.fn(),
  putFile: vi.fn(),
  deleteEnvironmentFile: vi.fn(),
  downloadStoredFile: vi.fn(),
}));

vi.mock('../src/core/storage', () => ({
  storage: {
    listFileMetadata: backend.listFileMetadata,
    getFile: backend.getFile,
    putFile: backend.putFile,
  },
}));
vi.mock('../src/core/environments', () => ({ deleteEnvironmentFile: backend.deleteEnvironmentFile }));
vi.mock('../src/core/files', () => ({ downloadStoredFile: backend.downloadStoredFile }));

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
    translate: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    moveTo: vi.fn(),
    arcTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    clip: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 7 })),
  } as unknown as CanvasRenderingContext2D;
}

function storedFile(id: string, type = 'image/png'): StoredFile {
  return {
    id,
    name: `${id}.${type.startsWith('video/') ? 'mp4' : 'png'}`,
    type,
    size: 2048,
    createdAt: 1,
    blob: new Blob(['media'], { type }),
  };
}

function storedMetadata(id: string, type = 'image/png'): StoredFileMetadata {
  const file = storedFile(id, type);
  return { id: file.id, name: file.name, type: file.type, size: file.size, createdAt: file.createdAt };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function renderedText(ctx: CanvasRenderingContext2D): string[] {
  return vi.mocked(ctx.fillText).mock.calls.map(([text]) => String(text));
}

function click(app: ApplicationInstance, button: { x: number; y: number; width: number; height: number }): void {
  app.pointer?.(button.x + button.width / 2, button.y + button.height / 2, { type: 'pointerup' } as PointerEvent);
}

const instances: ApplicationInstance[] = [];

function appContext(width = 800, height = 456) {
  const ctx = fakeCanvasContext();
  const canvas = { width, height: height + 92, context: ctx } as unknown as HTMLCanvasElement;
  const requestRender = vi.fn();
  const requestText = vi.fn(async (): Promise<string | null> => null);
  const requestConfirm = vi.fn(async (): Promise<boolean> => true);
  const pickFiles = vi.fn(async (): Promise<File[]> => []);
  const notify = vi.fn();
  const openSharedFile = vi.fn();
  const setEnvironment = vi.fn();
  const context = {
    window: { id: 'workspace-test', canvas, context: ctx, requestRender, close: vi.fn() },
    requestText,
    requestConfirm,
    pickFiles,
    notify,
    openSharedFile,
    setEnvironment,
    isVrActive: vi.fn(() => false),
    getSettings: vi.fn(() => ({ environment: 'custom:panorama' })),
  } as unknown as ApplicationContext;
  return { context, ctx, requestRender, requestText, requestConfirm, pickFiles, notify, openSharedFile, setEnvironment };
}

function track(app: ApplicationInstance): ApplicationInstance {
  instances.push(app);
  return app;
}

beforeEach(() => {
  backend.listFileMetadata.mockReset().mockResolvedValue([]);
  backend.getFile.mockReset().mockResolvedValue(undefined);
  backend.putFile.mockReset().mockResolvedValue(undefined);
  backend.deleteEnvironmentFile.mockReset().mockResolvedValue(null);
  backend.downloadStoredFile.mockReset();
  ai.forgetApiKey();
});

afterEach(() => {
  instances.splice(0).forEach((app) => app.destroy?.());
  ai.forgetApiKey();
  vi.restoreAllMocks();
});

describe('workspace layout and content helpers', () => {
  it('wraps long unbroken words to the measured width without losing characters', () => {
    const ctx = fakeCanvasContext();
    const word = 'Supercalifragilisticexpialidocious'.repeat(4);
    const lines = wrapText(ctx, word, 70);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join('')).toBe(word);
    expect(lines.every((line) => ctx.measureText(line).width <= 70)).toBe(true);
    expect(wrapText(ctx, 'one two three', 70)).toEqual(['one two', 'three']);
    expect(wrapText(ctx, 'first\n\nlast', 70)).toEqual(['first', '', 'last']);
  });

  it('keeps AI controls below the disclosure and inside narrow viewports', () => {
    for (const width of [320, 400, 530, 679, 680, 1024]) {
      const layout = aiControlLayout(width);
      const controls = Object.values(layout.controls);
      for (const control of controls) {
        expect(control.x).toBeGreaterThanOrEqual(16);
        expect(control.x + control.width).toBeLessThanOrEqual(width - 15);
        expect(control.y + control.height + 8).toBeLessThanOrEqual(layout.contentTop);
      }
      if (layout.compact) expect(Math.max(...layout.disclosureYs)).toBeLessThan(layout.controls.key.y);
      else expect(Math.min(...layout.disclosureYs)).toBeGreaterThan(layout.controls.key.y + layout.controls.key.height + 8);
      if (!layout.compact) expect(30 + layout.statusWidth).toBeLessThan(layout.controls.key.x);
    }
  });

  it('sets accessible key, forget, and cancel states', () => {
    expect(aiControlStates(false, false)).toEqual({
      keyActive: false,
      keyEnabled: true,
      forgetEnabled: false,
      askActive: false,
      askEnabled: true,
    });
    expect(aiControlStates(true, false)).toMatchObject({ keyActive: true, keyEnabled: false, forgetEnabled: true });
    expect(aiControlStates(true, true)).toMatchObject({ askActive: true, askEnabled: true });
  });

  it('uses the real AI clip height to reach the newest message', () => {
    const ctx = fakeCanvasContext();
    const messages: ChatMessage[] = Array.from({ length: 12 }, (_, index) => ({
      role: index % 2 ? 'assistant' : 'user',
      content: `Message ${index} ${'wrapped content '.repeat(8)}`,
    }));
    const bounds = aiScrollBounds(ctx, messages, 530, 360);
    expect(bounds.contentHeight).toBeGreaterThan(360 - aiControlLayout(530).contentTop);
    expect(bounds.maximum).toBe(bounds.contentHeight - (360 - aiControlLayout(530).contentTop - 12));
    expect(clampScroll(bounds.maximum + 10_000, bounds.maximum) + 360 - aiControlLayout(530).contentTop - 12).toBe(bounds.contentHeight);
  });

  it('filters Library media and calculates scrolling from the final row bounds', () => {
    const image = storedFile('image');
    const video = storedFile('video', 'video/mp4');
    const audio = storedFile('audio', 'audio/mpeg');
    expect(filterLibraryFiles([audio, video, image])).toEqual([video, image]);
    const bounds = libraryScrollBounds([{ y: 8, height: 92 }, { y: 110, height: 128 }], 150);
    expect(bounds).toEqual({ contentHeight: 250, maximum: 100 });
    expect(clampScroll(-10, bounds.maximum)).toBe(0);
    expect(clampScroll(1_000, bounds.maximum)).toBe(100);
  });

  it('keeps Library header and row actions within compact widths', () => {
    for (const width of [320, 400, 530, 800]) {
      const header = libraryControlLayout(width);
      for (const button of [header.refresh, header.importButton]) {
        expect(button.x).toBeGreaterThanOrEqual(16);
        expect(button.x + button.width).toBeLessThanOrEqual(width - 15);
        expect(button.y + button.height + 8).toBeLessThanOrEqual(header.contentTop);
      }
      const row = libraryRowLayout(width);
      for (const button of Object.values(row.actions)) {
        expect(button.x).toBeGreaterThanOrEqual(32);
        expect(button.x + button.width).toBeLessThanOrEqual(width - 19);
        expect(button.y + button.height).toBeLessThanOrEqual(row.height);
      }
      expect(row.textWidth).toBeGreaterThan(0);
    }
  });
});

describe('Library application behavior', () => {
  it('does not activate header controls during pointer movement', async () => {
    const harness = appContext(400);
    const app = track(createLibraryApp(harness.context));
    await flush();
    app.render(harness.ctx, 400, 456, 0);
    const button = libraryControlLayout(400).importButton;
    expect(app.pointer?.(button.x + button.width / 2, button.y + button.height / 2, {
      type: 'pointermove', buttons: 1, movementY: 4,
    } as PointerEvent)).toBe(false);
    expect(harness.pickFiles).not.toHaveBeenCalled();
    expect(harness.notify).not.toHaveBeenCalled();
  });


  it('disables Import in VR without opening a picker or notifying', async () => {
    const harness = appContext(400);
    vi.mocked(harness.context.isVrActive).mockReturnValue(true);
    const app = track(createLibraryApp(harness.context));
    await flush();
    app.render(harness.ctx, 400, 456, 0);
    click(app, libraryControlLayout(400).importButton);
    expect(harness.pickFiles).not.toHaveBeenCalled();
    expect(harness.notify).not.toHaveBeenCalled();
    expect(renderedText(harness.ctx)).toContain('Import is unavailable in VR.');
  });

  it('ignores stale refresh results and surfaces current refresh errors', async () => {
    const first = deferred<StoredFileMetadata[]>();
    const second = deferred<StoredFileMetadata[]>();
    backend.listFileMetadata.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const harness = appContext();
    const app = track(createLibraryApp(harness.context));
    app.render(harness.ctx, 800, 456, 0);
    click(app, libraryControlLayout(800).refresh);
    expect(backend.listFileMetadata).toHaveBeenCalledTimes(2);
    second.resolve([storedMetadata('newer')]);
    await flush();
    vi.mocked(harness.ctx.fillText).mockClear();
    app.render(harness.ctx, 800, 456, 0);
    expect(renderedText(harness.ctx)).toContain('newer.png');
    first.resolve([storedMetadata('stale')]);
    await flush();
    vi.mocked(harness.ctx.fillText).mockClear();
    app.render(harness.ctx, 800, 456, 0);
    expect(renderedText(harness.ctx)).not.toContain('stale.png');

    backend.listFileMetadata.mockRejectedValueOnce(new Error('IndexedDB blocked'));
    click(app, libraryControlLayout(800).refresh);
    await flush();
    vi.mocked(harness.ctx.fillText).mockClear();
    app.render(harness.ctx, 800, 456, 0);
    expect(renderedText(harness.ctx)).toContain('LIBRARY UNAVAILABLE');
    expect(renderedText(harness.ctx)).toContain('IndexedDB blocked');
  });

  it('downloads, opens, and confirms deletion with panorama environment cleanup', async () => {
    backend.listFileMetadata.mockResolvedValue([storedMetadata('panorama')]);
    backend.getFile.mockResolvedValue(storedFile('panorama'));
    backend.deleteEnvironmentFile.mockResolvedValue('custom:panorama');
    const harness = appContext();
    const app = track(createLibraryApp(harness.context));
    await vi.waitFor(() => {
      app.render(harness.ctx, 800, 456, 0);
      expect(renderedText(harness.ctx)).toContain('panorama.png');
    });
    const row = libraryRowLayout(800);
    const rowY = 8;
    const action = (name: keyof typeof row.actions) => ({
      ...row.actions[name],
      y: row.actions[name].y + rowY + libraryControlLayout(800).contentTop,
    });
    click(app, action('download'));
    await vi.waitFor(() => expect(backend.downloadStoredFile).toHaveBeenCalledWith(expect.objectContaining({ id: 'panorama' })));
    click(app, action('open'));
    await vi.waitFor(() => expect(harness.openSharedFile).toHaveBeenCalledWith('photos', expect.objectContaining({ id: 'panorama' })));
    expect(harness.context.window.close).toHaveBeenCalled();

    click(app, action('delete'));
    await vi.waitFor(() => expect(backend.deleteEnvironmentFile).toHaveBeenCalledWith('panorama'));
    expect(harness.requestConfirm).toHaveBeenCalledWith(expect.stringContaining('panorama.png'));
    expect(harness.setEnvironment).toHaveBeenCalledWith('loft');
    vi.mocked(harness.ctx.fillText).mockClear();
    app.render(harness.ctx, 800, 456, 0);
    expect(renderedText(harness.ctx)).not.toContain('panorama.png');
  });

  it('reaches the first and last Library rows through wheel and pointer scrolling', async () => {
    backend.listFileMetadata.mockResolvedValue(Array.from({ length: 20 }, (_, index) => storedMetadata(`media-${index}`)));
    const harness = appContext(400, 300);
    const app = track(createLibraryApp(harness.context));
    await vi.waitFor(() => {
      app.render(harness.ctx, 400, 300, 0);
      expect(renderedText(harness.ctx)).toContain('media-0.png');
    });
    expect(app.scroll?.(1_000_000)).toBe(true);
    vi.mocked(harness.ctx.fillText).mockClear();
    app.render(harness.ctx, 400, 300, 0);
    expect(renderedText(harness.ctx)).toContain('media-19.png');
    expect(app.scroll?.(-1_000_000)).toBe(true);
    vi.mocked(harness.ctx.fillText).mockClear();
    app.render(harness.ctx, 400, 300, 0);
    expect(renderedText(harness.ctx)).toContain('media-0.png');
    expect(renderedText(harness.ctx)).not.toContain('media-19.png');
    app.pointer?.(200, 200, { type: 'pointermove', buttons: 1, movementY: -1_000_000 } as PointerEvent);
    vi.mocked(harness.ctx.fillText).mockClear();
    app.render(harness.ctx, 400, 300, 0);
    expect(renderedText(harness.ctx)).toContain('media-19.png');
  });

  it('does not delete when confirmation is cancelled', async () => {
    backend.listFileMetadata.mockResolvedValue([storedMetadata('keep')]);
    const harness = appContext();
    harness.requestConfirm.mockResolvedValue(false);
    const app = track(createLibraryApp(harness.context));
    await flush();
    app.render(harness.ctx, 800, 456, 0);
    const row = libraryRowLayout(800);
    click(app, { ...row.actions.delete, y: row.actions.delete.y + 8 + libraryControlLayout(800).contentTop });
    await flush();
    expect(backend.deleteEnvironmentFile).not.toHaveBeenCalled();
  });
});

describe('AI application behavior', () => {
  it('does not activate the API key control during pointer movement', () => {
    const harness = appContext(400);
    const app = track(createAiApp(harness.context));
    app.render(harness.ctx, 400, 456, 0);
    const button = aiControlLayout(400).controls.key;
    expect(app.pointer?.(button.x + button.width / 2, button.y + button.height / 2, {
      type: 'pointermove', buttons: 1, movementY: 4,
    } as PointerEvent)).toBe(false);
    expect(harness.requestText).not.toHaveBeenCalled();
  });


  it('keeps conversations in memory and discloses cloud network use', () => {
    const harness = appContext(400);
    const app = track(createAiApp(harness.context));
    expect(app.serialize).toBeUndefined();
    expect(app.restore).toBeUndefined();
    app.render(harness.ctx, 400, 456, 0);
    const text = renderedText(harness.ctx).join(' ');
    expect(text).toContain('OpenAI over the network');
    expect(text).toContain('memory-only');
    expect(text).toContain('Camera, files, and scans are never sent');
  });

  it('does not execute disabled Key active or Forget without a key actions', async () => {
    const harness = appContext(400);
    const app = track(createAiApp(harness.context));
    app.render(harness.ctx, 400, 456, 0);
    const layout = aiControlLayout(400);
    const rendersBeforeForget = harness.requestRender.mock.calls.length;
    click(app, layout.controls.forget);
    expect(harness.requestRender).toHaveBeenCalledTimes(rendersBeforeForget);
    ai.setApiKey('sk-memory-only');
    vi.mocked(harness.ctx.fillText).mockClear();
    app.render(harness.ctx, 400, 456, 0);
    click(app, layout.controls.key);
    expect(harness.requestText).not.toHaveBeenCalled();
    expect(renderedText(harness.ctx)).toContain('Key active');
  });

  it('uses the selected model and sends only typed conversation messages', async () => {
    const send = vi.spyOn(ai, 'send').mockResolvedValue('Model answer');
    const harness = appContext();
    ai.setApiKey('sk-memory-only');
    const app = track(createAiApp(harness.context));
    app.render(harness.ctx, 800, 456, 0);
    harness.requestText.mockResolvedValueOnce('  gpt-custom  ');
    click(app, aiControlLayout(800).controls.model);
    await flush();
    harness.requestText.mockResolvedValueOnce('Typed question');
    app.openKeyboard?.();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    const [messages, options] = send.mock.calls[0];
    expect(options?.model).toBe('gpt-custom');
    expect(messages.at(-1)).toEqual({ role: 'user', content: 'Typed question' });
    expect(JSON.stringify(messages.slice(1))).not.toMatch(/blob:|data:image|scan record/i);
  });

  it('cancels an active request and permits another message afterwards', async () => {
    const send = vi.spyOn(ai, 'send').mockImplementationOnce((_messages, options) => new Promise<string>((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => reject(new AIError('The OpenAI request was aborted.', 'aborted')), { once: true });
    })).mockResolvedValueOnce('After cancel');
    const harness = appContext();
    ai.setApiKey('sk-memory-only');
    const app = track(createAiApp(harness.context));
    harness.requestText.mockResolvedValueOnce('First');
    app.openKeyboard?.();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    app.render(harness.ctx, 800, 456, 0);
    click(app, aiControlLayout(800).controls.ask);
    await flush();
    vi.mocked(harness.ctx.fillText).mockClear();
    app.render(harness.ctx, 800, 456, 0);
    expect(renderedText(harness.ctx)).toContain('Request cancelled.');
    harness.requestText.mockResolvedValueOnce('Second');
    app.openKeyboard?.();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  });

  it('forgets immediately and ignores a late response from the previous request', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const send = vi.spyOn(ai, 'send')
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const harness = appContext();
    ai.setApiKey('sk-memory-only');
    const app = track(createAiApp(harness.context));
    harness.requestText.mockResolvedValueOnce('Old question');
    app.openKeyboard?.();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    app.render(harness.ctx, 800, 456, 0);
    click(app, aiControlLayout(800).controls.forget);
    expect(ai.hasApiKey()).toBe(false);
    ai.setApiKey('sk-memory-only');
    harness.requestText.mockResolvedValueOnce('New question');
    app.openKeyboard?.();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    second.resolve('New answer');
    await flush();
    first.resolve('Stale answer');
    await flush();
    vi.mocked(harness.ctx.fillText).mockClear();
    app.render(harness.ctx, 800, 456, 0);
    expect(renderedText(harness.ctx)).toContain('New answer');
    expect(renderedText(harness.ctx)).not.toContain('Stale answer');
  });

  it('keeps the newest AI reply reachable with wheel and pointer scrolling', async () => {
    vi.spyOn(ai, 'send').mockResolvedValue('Newest reply');
    const harness = appContext(400, 300);
    ai.setApiKey('sk-memory-only');
    const app = track(createAiApp(harness.context));
    harness.requestText.mockResolvedValueOnce('Long typed prompt '.repeat(400));
    app.openKeyboard?.();
    await vi.waitFor(() => expect(ai.send).toHaveBeenCalledTimes(1));
    await flush();
    app.render(harness.ctx, 400, 300, 0);
    expect(renderedText(harness.ctx)).toContain('Newest reply');
    app.scroll?.(-1_000_000);
    vi.mocked(harness.ctx.fillText).mockClear();
    app.render(harness.ctx, 400, 300, 0);
    expect(renderedText(harness.ctx)).not.toContain('Newest reply');
    app.scroll?.(1_000_000);
    vi.mocked(harness.ctx.fillText).mockClear();
    app.render(harness.ctx, 400, 300, 0);
    expect(renderedText(harness.ctx)).toContain('Newest reply');
    app.scroll?.(-1_000_000);
    app.pointer?.(200, aiControlLayout(400).contentTop + 20, { type: 'pointermove', buttons: 1, movementY: -1_000_000 } as PointerEvent);
    vi.mocked(harness.ctx.fillText).mockClear();
    app.render(harness.ctx, 400, 300, 0);
    expect(renderedText(harness.ctx)).toContain('Newest reply');
  });

  it('does not render or mutate visible state after destruction when a request settles', async () => {
    const pending = deferred<string>();
    const send = vi.spyOn(ai, 'send').mockImplementationOnce(() => pending.promise);
    const harness = appContext();
    ai.setApiKey('sk-memory-only');
    const app = track(createAiApp(harness.context));
    harness.requestText.mockResolvedValueOnce('Question');
    app.openKeyboard?.();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    const rendersBeforeDestroy = harness.requestRender.mock.calls.length;
    app.destroy?.();
    pending.resolve('Late answer');
    await flush();
    expect(harness.requestRender).toHaveBeenCalledTimes(rendersBeforeDestroy);
    vi.mocked(harness.ctx.fillText).mockClear();
    app.render(harness.ctx, 800, 456, 0);
    expect(renderedText(harness.ctx)).not.toContain('Late answer');
  });
});
