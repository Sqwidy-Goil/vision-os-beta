import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createYouTubeApp, releaseYouTubePlayer, youtubePlayerState } from '../src/applications/youtube';
import { forgetYouTubeKey, getYouTubeKey, rememberYouTubeKey, searchYouTube, testYouTubeKey, type YouTubeVideo } from '../src/core/youtube';
import { WINDOW_CHROME_HEIGHT } from '../src/spatial/canvasUi';
import type { ApplicationContext, ApplicationInstance } from '../src/types';

interface DrawnButton {
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  enabled: boolean;
}

const drawnButtons = vi.hoisted(() => [] as DrawnButton[]);

vi.mock('../src/applications/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/applications/ui')>();
  return {
    ...actual,
    drawButton: (...args: Parameters<typeof actual.drawButton>) => {
      const action = actual.drawButton(...args);
      drawnButtons.push({ label: args[5], x: action.x, y: action.y, width: action.width, height: action.height, enabled: action.enabled });
      return action;
    },
  };
});

function createLocalStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => { values.delete(key); },
    setItem: (key, value) => { values.set(key, value); },
  };
}

describe('YouTube Data API client', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createLocalStorage());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('keeps an explicitly saved key in memory only and can forget it', () => {
    rememberYouTubeKey('  restricted-key  ');
    expect(getYouTubeKey()).toBe('restricted-key');
    expect(localStorage.getItem('vision.youtube.apiKey.v1')).toBeNull();
    forgetYouTubeKey();
    expect(getYouTubeKey()).toBeNull();
    expect(() => rememberYouTubeKey('   ')).toThrow(/Enter a YouTube/);
  });

  it('migrates a legacy saved key into memory and removes the persisted copy', async () => {
    vi.resetModules();
    localStorage.setItem('vision.youtube.apiKey.v1', '  legacy-key  ');
    const client = await import('../src/core/youtube');
    expect(client.getYouTubeKey()).toBe('legacy-key');
    expect(localStorage.getItem('vision.youtube.apiKey.v1')).toBeNull();
    client.forgetYouTubeKey();
  });

  it('searches real video metadata with pagination', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      items: [{
        id: { videoId: 'video-1' },
        snippet: {
          title: 'Spatial demo',
          channelTitle: 'Demo channel',
          publishedAt: '2026-11-01T00:00:00Z',
          thumbnails: { medium: { url: 'https://images.example/thumb.jpg' } },
        },
      }],
      nextPageToken: 'next-page',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await searchYouTube('restricted-key', 'spatial demo', 'previous-page');
    const requestUrl = new URL(String(fetchMock.mock.calls[0][0]));
    expect(requestUrl.searchParams.get('key')).toBe('restricted-key');
    expect(requestUrl.searchParams.get('q')).toBe('spatial demo');
    expect(requestUrl.searchParams.get('pageToken')).toBe('previous-page');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ cache: 'no-store', referrerPolicy: 'no-referrer' });
    expect(result).toEqual({
      videos: [{
        id: 'video-1',
        title: 'Spatial demo',
        channelTitle: 'Demo channel',
        publishedAt: '2026-11-01T00:00:00Z',
        thumbnailUrl: 'https://images.example/thumb.jpg',
      }],
      nextPageToken: 'next-page',
    });
  });

  it('explains API denial without echoing the key', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error: { message: 'The request is missing a valid API key.' },
    }), { status: 403, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(testYouTubeKey('private-key')).rejects.toThrow(/API enablement, restrictions, quota/);
    await expect(testYouTubeKey('private-key')).rejects.not.toThrow(/private-key/);
  });
});

interface YouTubeState {
  schemaVersion: number;
  query: string;
  videos: YouTubeVideo[];
  nextPageToken: string;
  activeTab: 'results' | 'settings';
  scroll: number;
  selectedId: string;
  playing: boolean;
  currentTime: number;
}

class FakeYouTubeIframe {
  static instances: FakeYouTubeIframe[] = [];
  readonly contentWindow = { postMessage: vi.fn() };
  readonly style: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  src = '';
  title = '';
  allow = '';
  allowFullscreen = false;
  referrerPolicy = '';
  private readonly listeners = new Map<string, Array<(event: MessageEvent) => void>>();
  remove = vi.fn();
  setAttribute = vi.fn((name: string, value: string) => { this.attributes.set(name, value); });
  getAttribute = (name: string): string | null => this.attributes.get(name) ?? null;
  addEventListener = vi.fn((type: string, listener: (event: MessageEvent) => void) => {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  });
  removeEventListener = vi.fn((type: string, listener: (event: MessageEvent) => void) => {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((candidate) => candidate !== listener));
  });

  constructor() {
    FakeYouTubeIframe.instances.push(this);
  }

  emit(payload: unknown, origin = 'https://www.youtube-nocookie.com', source: unknown = this.contentWindow): void {
    const event = { source, origin, data: JSON.stringify(payload) } as MessageEvent;
    for (const listener of windowMessageListeners) listener(event);
  }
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
    rect: vi.fn(),
    clip: vi.fn(),
    translate: vi.fn(),
    drawImage: vi.fn(),
    moveTo: vi.fn(),
    arcTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 7 })),
  } as unknown as CanvasRenderingContext2D;
}

function youtubeContext(width = 1024, height = 400, vrActive = false, canvasHeight = height) {
  const ctx = fakeCanvasContext();
  const canvas = { width, height: canvasHeight, context: ctx } as unknown as HTMLCanvasElement;
  const requestRender = vi.fn();
  const setOverlay = vi.fn();
  const context = {
    window: { id: 'youtube-test', canvas, context: ctx, requestRender, setOverlay },
    isVrActive: () => vrActive,
    requestText: vi.fn(async (): Promise<string | null> => null),
  } as unknown as ApplicationContext;
  return { context, requestRender, setOverlay };
}

function snapshot(app: ApplicationInstance): YouTubeState {
  return app.serialize?.() as YouTubeState;
}

function video(id: string): YouTubeVideo {
  return { id, title: `Video ${id}`, channelTitle: 'Demo channel', publishedAt: '2026-11-01T00:00:00Z', thumbnailUrl: `https://i.ytimg.com/vi/${id}/hq.jpg` };
}

function layoutVideo(id: string): YouTubeVideo {
  return { id, title: `Video ${id}`, channelTitle: 'Demo channel', publishedAt: '2026-11-01T00:00:00Z' };
}

function renderYouTube(app: ApplicationInstance, harness: ReturnType<typeof youtubeContext>, width: number, height: number): DrawnButton[] {
  drawnButtons.length = 0;
  app.render(harness.context.window.context, width, height, 0);
  return [...drawnButtons];
}

function expectButtonsInBounds(buttons: DrawnButton[], width: number, height: number): void {
  for (const button of buttons) {
    expect(button.x, `${button.label} x`).toBeGreaterThanOrEqual(0);
    expect(button.y, `${button.label} y`).toBeGreaterThanOrEqual(0);
    expect(button.x + button.width, `${button.label} right`).toBeLessThanOrEqual(width);
    expect(button.y + button.height, `${button.label} bottom`).toBeLessThanOrEqual(height);
  }
}

function expectButtonsDoNotOverlap(buttons: DrawnButton[]): void {
  buttons.forEach((button, index) => {
    buttons.slice(index + 1).forEach((other) => {
      const overlapWidth = Math.min(button.x + button.width, other.x + other.width) - Math.max(button.x, other.x);
      const overlapHeight = Math.min(button.y + button.height, other.y + other.height) - Math.max(button.y, other.y);
      expect(overlapWidth <= 0 || overlapHeight <= 0, `${button.label} overlaps ${other.label}`).toBe(true);
    });
  });
}

function buttonCenter(button: DrawnButton): { x: number; y: number } {
  return { x: button.x + button.width / 2, y: button.y + button.height / 2 };
}

function tap(): PointerEvent {
  return { type: 'pointerup' } as PointerEvent;
}

const instances: ApplicationInstance[] = [];
const windowMessageListeners = new Set<(event: MessageEvent) => void>();

function youtubeApp(context: ApplicationContext): ApplicationInstance {
  const app = createYouTubeApp(context);
  instances.push(app);
  return app;
}

describe('YouTube spatial window state', () => {
  beforeEach(() => {
    FakeYouTubeIframe.instances = [];
    windowMessageListeners.clear();
    drawnButtons.length = 0;
    vi.stubGlobal('addEventListener', vi.fn((type: string, listener: (event: MessageEvent) => void) => {
      if (type === 'message') windowMessageListeners.add(listener);
    }));
    vi.stubGlobal('removeEventListener', vi.fn((type: string, listener: (event: MessageEvent) => void) => {
      if (type === 'message') windowMessageListeners.delete(listener);
    }));
    vi.stubGlobal('open', vi.fn());
    vi.stubGlobal('localStorage', createLocalStorage());
    forgetYouTubeKey();
    rememberYouTubeKey('restricted-secret-key');
    vi.stubGlobal('location', { origin: 'https://app.example' });
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', {
      createElement: vi.fn((tag: string) => tag === 'iframe'
        ? new FakeYouTubeIframe() as unknown as HTMLIFrameElement
        : { id: '', style: {} }),
    });
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    instances.splice(0).forEach((app) => app.destroy?.());
    releaseYouTubePlayer();
    forgetYouTubeKey();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('restores query, results, UI state, and selected player position without searching again', async () => {
    const harness = youtubeContext();
    const app = youtubeApp(harness.context);
    const videos = Array.from({ length: 4 }, (_, index) => video(`video-${index}`));
    app.restore?.({
      schemaVersion: 1,
      query: 'spatial demo',
      videos,
      nextPageToken: 'next-page',
      activeTab: 'settings',
      scroll: 25,
      selectedId: 'video-1',
      playing: false,
      currentTime: 42,
    });
    await vi.waitFor(() => expect(youtubePlayerState.currentId).toBe('video-1'));
    const frame = FakeYouTubeIframe.instances[0];
    expect(frame.src).toContain('https://www.youtube-nocookie.com/embed/video-1');
    frame.emit({ event: 'onReady' });
    expect(frame.contentWindow.postMessage).toHaveBeenCalledWith(
      JSON.stringify({ event: 'command', func: 'seekTo', args: [42, true] }),
      'https://www.youtube-nocookie.com',
    );
    expect(frame.contentWindow.postMessage).toHaveBeenCalledWith(
      JSON.stringify({ event: 'command', func: 'pauseVideo', args: [] }),
      'https://www.youtube-nocookie.com',
    );
    expect(frame.contentWindow.postMessage).not.toHaveBeenCalledWith(
      JSON.stringify({ event: 'command', func: 'playVideo', args: [] }),
      'https://www.youtube-nocookie.com',
    );
    expect(snapshot(app)).toMatchObject({
      query: 'spatial demo',
      videos,
      nextPageToken: 'next-page',
      activeTab: 'settings',
      scroll: 25,
      selectedId: 'video-1',
      playing: false,
      currentTime: 42,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('uses an isolated cross-origin embed and ignores forged player messages', async () => {
    const harness = youtubeContext();
    const app = youtubeApp(harness.context);
    app.restore?.({
      schemaVersion: 1,
      videos: [video('video-1')],
      selectedId: 'video-1',
      playing: true,
      currentTime: 0,
    });
    await vi.waitFor(() => expect(youtubePlayerState.currentId).toBe('video-1'));
    const frame = FakeYouTubeIframe.instances[0];
    expect(frame.src).toMatch(/^https:\/\/www\.youtube-nocookie\.com\/embed\/video-1\?/);
    expect(frame.getAttribute('sandbox')).toContain('allow-scripts');
    expect(frame.getAttribute('sandbox')).not.toContain('allow-top-navigation');
    expect(document.createElement).not.toHaveBeenCalledWith('script');
    frame.emit({ event: 'onReady' }, 'https://attacker.example');
    frame.emit({ event: 'onReady' }, 'https://www.youtube-nocookie.com', { postMessage: vi.fn() });
    expect(youtubePlayerState.ready).toBe(false);
    frame.emit({ event: 'onReady' });
    expect(youtubePlayerState.ready).toBe(true);
    frame.emit({ event: 'infoDelivery', info: { currentTime: 42, duration: 120, playerState: 1 } });
    expect(youtubePlayerState.player?.getCurrentTime()).toBe(42);
    expect(youtubePlayerState.player?.getDuration()).toBe(120);
    expect(youtubePlayerState.player?.getPlayerState()).toBe(1);
  });

  it('never serializes API keys, tokens, key visibility, or untrusted secret fields', async () => {
    const harness = youtubeContext();
    const app = youtubeApp(harness.context);
    app.restore?.({
      schemaVersion: 1,
      query: 'safe query',
      videos: [{ ...video('video-1'), thumbnailUrl: 'https://i.ytimg.com/vi/video-1/hq.jpg?token=thumb-secret' }],
      selectedId: 'video-1',
      playing: false,
      currentTime: 0,
      apiKey: 'injected-api-secret',
      accessToken: 'injected-access-secret',
      status: 'injected-status-secret',
      showKey: true,
    });
    await vi.waitFor(() => expect(youtubePlayerState.currentId).toBe('video-1'));
    const serialized = JSON.stringify(snapshot(app));
    expect(serialized).not.toMatch(/restricted-secret-key|injected-api-secret|injected-access-secret|injected-status-secret|thumb-secret/);
    expect(serialized).not.toContain('showKey');
    expect(getYouTubeKey()).toBe('restricted-secret-key');
  });

  it('bounds restored collections and strings and validates media URLs and IDs', () => {
    const harness = youtubeContext();
    const app = youtubeApp(harness.context);
    const videos = Array.from({ length: 60 }, (_, index) => ({
      ...video(`video-${index}`),
      title: 't'.repeat(500),
      channelTitle: 'c'.repeat(500),
      thumbnailUrl: 'javascript:alert(1)',
    }));
    expect(() => app.restore?.({
      schemaVersion: 1,
      query: 'q'.repeat(500),
      videos,
      nextPageToken: 'n'.repeat(1_000),
      scroll: Number.MAX_SAFE_INTEGER,
      selectedId: 'not a valid id',
      currentTime: Number.POSITIVE_INFINITY,
    })).not.toThrow();
    const saved = snapshot(app);
    expect(saved.query).toHaveLength(256);
    expect(saved.videos).toHaveLength(48);
    expect(saved.videos.every((entry) => entry.title.length <= 200 && entry.channelTitle.length <= 200 && !entry.thumbnailUrl)).toBe(true);
    expect(saved.nextPageToken).toBe('');
    expect(saved.scroll).toBeLessThanOrEqual(1_000_000);
    expect(saved.selectedId).toBe('');
    expect(saved.currentTime).toBe(0);
  });

  it('does not contact YouTube on activation and validates only after an explicit Test action', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ items: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    const harness = youtubeContext();
    const app = youtubeApp(harness.context);
    app.activate?.();
    app.activate?.();
    await Promise.resolve();
    expect(fetch).not.toHaveBeenCalled();
    const buttons = renderYouTube(app, harness, 1024, 400);
    const testButton = buttons.find((button) => button.label === 'Test')!;
    const center = buttonCenter(testButton);
    expect(app.pointer?.(center.x, center.y, tap())).toBe(true);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    const requestUrl = new URL(String(vi.mocked(fetch).mock.calls[0][0]));
    expect(requestUrl.searchParams.get('key')).toBe('restricted-secret-key');
    expect(requestUrl.searchParams.get('q')).toBe('YouTube');
    await vi.waitFor(() => {
      app.render(harness.context.window.context, 1024, 400, 0);
      expect(harness.context.window.context.fillText).toHaveBeenCalledWith(
        'YouTube connection successful.', 24, 82, 976,
      );
    });
    expect(JSON.stringify(snapshot(app))).not.toContain('restricted-secret-key');
  });

  it('ignores malformed restore roots without throwing or changing valid state', () => {
    const harness = youtubeContext();
    const app = youtubeApp(harness.context);
    app.restore?.({ schemaVersion: 1, query: 'keep', videos: [video('video-1')] });
    const before = snapshot(app);
    for (const value of [null, [], 42, { schemaVersion: 2 }]) {
      expect(() => app.restore?.(value)).not.toThrow();
      expect(snapshot(app)).toEqual(before);
    }
  });

  it('keeps toolbar, query, result actions, and settings controls in bounds at responsive sizes', () => {
    const widths = [320, 360, 400, 480, 530, 660, 800];
    const heights = [320, 347, 348, 395, 396];
    const videos = Array.from({ length: 4 }, (_, index) => layoutVideo(`video-${index}`));
    for (const width of widths) {
      for (const height of heights) {
        for (const vrActive of [false, true]) {
          const harness = youtubeContext(width, height, vrActive, height + WINDOW_CHROME_HEIGHT);
          const app = youtubeApp(harness.context);
          app.restore?.({
            schemaVersion: 1,
            query: 'responsive query',
            videos,
            nextPageToken: 'next-page',
            activeTab: 'results',
            scroll: 0,
            selectedId: '',
            playing: false,
            currentTime: 0,
          });
          const buttons = renderYouTube(app, harness, width, height);
          expectButtonsInBounds(buttons, width, height);
          expectButtonsDoNotOverlap(buttons);
          for (const label of ['Search', 'Settings', 'Edit key', 'Test', 'Show', 'Forget']) {
            expect(buttons.filter((button) => button.label === label), `${width}x${height} VR=${vrActive} ${label}`).toHaveLength(1);
          }
          const visibleCards = width >= 660 ? 2 : 1;
          expect(buttons.filter((button) => button.label === 'Play')).toHaveLength(visibleCards);
          expect(buttons.filter((button) => button.label === 'Open')).toHaveLength(visibleCards);
          for (const button of buttons.filter((entry) => entry.label === 'Play' || entry.label === 'Open')) {
            expect(button.y + button.height).toBeLessThanOrEqual(height - 62);
          }
          const markers = vi.mocked(harness.context.window.context.fillText).mock.calls.filter(([text]) => text === '▶');
          expect(markers).toHaveLength(videos.length);
          for (const marker of markers) {
            expect(marker[1]).toBeGreaterThanOrEqual(0);
            expect(marker[1]).toBeLessThanOrEqual(width);
          }
          const queryCall = vi.mocked(harness.context.window.context.fillText).mock.calls.find((call) => call[1] === 32 && call[2] === 43);
          expect(queryCall?.[3]).toBeGreaterThan(0);
          expect(queryCall?.[3]).toBeLessThanOrEqual(width - 32);
          const requestCount = vi.mocked(harness.context.requestText).mock.calls.length;
          expect(app.pointer?.(32, 30, tap())).toBe(true);
          expect(harness.context.requestText).toHaveBeenCalledTimes(requestCount + 1);

          const settingsButton = buttons.find((button) => button.label === 'Settings')!;
          const settingsCenter = buttonCenter(settingsButton);
          expect(app.pointer?.(settingsCenter.x, settingsCenter.y, tap())).toBe(true);
          const settingsButtons = renderYouTube(app, harness, width, height);
          expectButtonsInBounds(settingsButtons, width, height);
          expectButtonsDoNotOverlap(settingsButtons);
          expect(settingsButtons.filter((button) => button.label === 'Edit key')).toHaveLength(2);
          expect(settingsButtons.filter((button) => button.label === 'Test connection')).toHaveLength(1);
          expect(settingsButtons.filter((button) => button.label === 'Forget key')).toHaveLength(1);
          const keyCall = vi.mocked(harness.context.window.context.fillText).mock.calls.find(([text]) => text === '••••••••••••••••••••••••');
          expect(keyCall).toBeDefined();
          expect(keyCall?.[2]).toBeGreaterThanOrEqual(0);
          expect(keyCall?.[2]).toBeLessThanOrEqual(height);
          const settingsRequestCount = vi.mocked(harness.context.requestText).mock.calls.length;
          expect(app.pointer?.(32, 30, tap())).toBe(true);
          expect(harness.context.requestText).toHaveBeenCalledTimes(settingsRequestCount + 1);
        }
      }
    }
  });

  it('reflows narrow results and keeps the final card actions reachable by vertical scrolling', () => {
    for (const width of [320, 360, 400, 480, 530, 660, 800]) {
      for (const height of [320, 396]) {
        for (const vrActive of [false, true]) {
          const harness = youtubeContext(width, height, vrActive, height + WINDOW_CHROME_HEIGHT);
          const app = youtubeApp(harness.context);
          app.restore?.({
            schemaVersion: 1,
            query: 'responsive query',
            videos: Array.from({ length: 4 }, (_, index) => layoutVideo(`video-${index}`)),
            nextPageToken: 'next-page',
            activeTab: 'results',
            scroll: 0,
            selectedId: '',
            playing: false,
            currentTime: 0,
          });
          renderYouTube(app, harness, width, height);
          expect(app.scroll?.(Number.MAX_SAFE_INTEGER)).toBe(true);
          expect(snapshot(app).scroll).toBeGreaterThan(0);
          const buttons = renderYouTube(app, harness, width, height);
          expectButtonsInBounds(buttons, width, height);
          expectButtonsDoNotOverlap(buttons);
          const openButtons = buttons.filter((button) => button.label === 'Open');
          expect(openButtons.length).toBeGreaterThan(0);
          const lastOpen = buttonCenter(openButtons[openButtons.length - 1]);
          vi.mocked(open).mockClear();
          expect(app.pointer?.(lastOpen.x, lastOpen.y, tap())).toBe(true);
          expect(open).toHaveBeenCalledWith('https://www.youtube.com/watch?v=video-3', '_blank', 'noopener,noreferrer');
        }
      }
    }
  });

  it('sizes the player overlay from the current canvas and refreshes it after resize', async () => {
    const sizes = [
      { width: 320, height: 320 },
      { width: 360, height: 347 },
      { width: 530, height: 395 },
      { width: 800, height: 396 },
    ];
    const first = sizes[0];
    const harness = youtubeContext(first.width, first.height - WINDOW_CHROME_HEIGHT, false, first.height);
    const app = youtubeApp(harness.context);
    app.restore?.({
      schemaVersion: 1,
      query: 'responsive query',
      videos: [layoutVideo('video-1')],
      activeTab: 'results',
      selectedId: 'video-1',
      playing: false,
      currentTime: 0,
    });
    await vi.waitFor(() => expect(youtubePlayerState.currentId).toBe('video-1'));
    for (const size of sizes) {
      harness.context.window.canvas.width = size.width;
      harness.context.window.canvas.height = size.height;
      renderYouTube(app, harness, size.width, size.height - WINDOW_CHROME_HEIGHT);
      const rect = harness.setOverlay.mock.calls.at(-1)?.[1];
      expect(rect).toEqual({ x: 18, y: WINDOW_CHROME_HEIGHT, width: size.width - 36, height: size.height - WINDOW_CHROME_HEIGHT });
      expect(rect!.x + rect!.width).toBeLessThanOrEqual(size.width);
      expect(rect!.y + rect!.height).toBeLessThanOrEqual(size.height);
    }
    expect(FakeYouTubeIframe.instances).toHaveLength(1);
  });
});
