import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildMusicPlaylist,
  clampPage,
  createMusicApp,
  createPhotosApp,
  createVideoApp,
  layoutButtonRows,
  nextPlaybackRate,
  seekMedia,
  wrapIndex,
} from '../src/applications/media';
import { deleteEnvironmentFile } from '../src/core/environments';
import { downloadStoredFile } from '../src/core/files';
import { storage } from '../src/core/storage';
import { DEFAULT_SETTINGS, type ApplicationContext, type ApplicationInstance, type StoredFile, type StoredFileMetadata } from '../src/types';

vi.mock('../src/core/environments', () => ({ deleteEnvironmentFile: vi.fn() }));
vi.mock('../src/core/files', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/core/files')>();
  return { ...actual, downloadStoredFile: vi.fn() };
});

class FakeImage {
  naturalWidth = 64;
  naturalHeight = 64;
  onload: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  private source = '';

  get src(): string {
    return this.source;
  }

  set src(value: string) {
    this.source = value;
    queueMicrotask(() => this.onload?.(new Event('load')));
  }
}

class FakeMedia {
  preload = '';
  src = '';
  paused = true;
  currentTime = 0;
  duration = 180;
  volume = 1;
  muted = false;
  playbackRate = 1;
  readyState = 0;
  videoWidth = 640;
  videoHeight = 360;
  playError: Error | null = null;
  private readonly listeners = new Map<string, Set<() => void>>();

  play = vi.fn(async () => {
    if (this.playError) throw this.playError;
    this.paused = false;
    this.emit('play');
  });

  pause = vi.fn(() => {
    if (this.paused) return;
    this.paused = true;
    this.emit('pause');
  });

  removeAttribute = vi.fn((name: string) => {
    if (name === 'src') this.src = '';
  });

  load = vi.fn(() => {
    this.readyState = 0;
  });

  addEventListener(type: string, listener: () => void): void {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  emit(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }

  listenerCount(): number {
    return [...this.listeners.values()].reduce((total, listeners) => total + listeners.size, 0);
  }
}

class FakeAudio extends FakeMedia {
  static instances: FakeAudio[] = [];

  constructor() {
    super();
    FakeAudio.instances.push(this);
  }
}

class FakeVideo extends FakeMedia {
  static instances: FakeVideo[] = [];

  constructor() {
    super();
    FakeVideo.instances.push(this);
  }
}

function canvasHarness() {
  const gradient = { addColorStop: vi.fn() };
  const fillText = vi.fn();
  const ctx = {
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
    moveTo: vi.fn(),
    arcTo: vi.fn(),
    arc: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillText,
    drawImage: vi.fn(),
    createLinearGradient: vi.fn(() => gradient),
    measureText: vi.fn((text: string) => ({ width: text.length * 7 })),
  } as unknown as CanvasRenderingContext2D;
  return { ctx, fillText };
}

interface AppHarness {
  context: ApplicationContext;
  ctx: CanvasRenderingContext2D;
  fillText: ReturnType<typeof vi.fn>;
  requestRender: ReturnType<typeof vi.fn>;
  pickFiles: ReturnType<typeof vi.fn>;
  requestConfirm: ReturnType<typeof vi.fn>;
  requestText: ReturnType<typeof vi.fn>;
  notify: ReturnType<typeof vi.fn>;
}

function appHarness(): AppHarness {
  const { ctx, fillText } = canvasHarness();
  const canvas = { width: 1024, height: 548, context: ctx } as unknown as HTMLCanvasElement;
  const requestRender = vi.fn();
  const pickFiles = vi.fn(async () => [] as File[]);
  const requestConfirm = vi.fn(async () => true);
  const requestText = vi.fn(async () => null);
  const notify = vi.fn();
  const context = {
    window: { id: 'media-test', canvas, context: ctx, requestRender },
    pickFiles,
    requestConfirm,
    requestText,
    notify,
    isVrActive: vi.fn(() => false),
    getSettings: () => DEFAULT_SETTINGS,
    setEnvironment: vi.fn(),
  } as unknown as ApplicationContext;
  return { context, ctx, fillText, requestRender, pickFiles, requestConfirm, requestText, notify };
}

function render(app: ApplicationInstance, harness: AppHarness, width = 1024, height = 548): void {
  app.render(harness.ctx, width, height, 0);
}

function hasLabel(harness: AppHarness, label: string): boolean {
  return harness.fillText.mock.calls.some((call) => call[0] === label);
}

function labelPoint(harness: AppHarness, label: string): { x: number; y: number } {
  const call = [...harness.fillText.mock.calls].reverse().find((candidate) => candidate[0] === label);
  if (!call || typeof call[1] !== 'number' || typeof call[2] !== 'number') throw new Error(`Missing control: ${label}`);
  return { x: call[1], y: call[2] };
}

function press(app: ApplicationInstance, harness: AppHarness, label: string): void {
  const point = labelPoint(harness, label);
  app.pointer?.(point.x, point.y, { type: 'pointerup', buttons: 0, movementY: 0 } as PointerEvent);
}

function storedFile(id: string, type: string, createdAt = 1): StoredFile {
  const blob = Object.assign(new Blob(['data'], { type }), { name: id });
  return { id, name: id, type, size: 4, createdAt, blob };
}

function snapshot(app: ApplicationInstance): { photoIds: string[]; selectedId: string | null } {
  return app.serialize?.() as { photoIds: string[]; selectedId: string | null };
}

const instances: ApplicationInstance[] = [];
let records: Map<string, StoredFile>;

function track<T extends ApplicationInstance>(app: T): T {
  instances.push(app);
  return app;
}

beforeEach(() => {
  records = new Map();
  FakeAudio.instances = [];
  FakeVideo.instances = [];
  vi.stubGlobal('Image', FakeImage);
  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal('HTMLMediaElement', { HAVE_CURRENT_DATA: 2 });
  vi.stubGlobal('document', {
    createElement: vi.fn((tag: string) => {
      if (tag === 'video') return new FakeVideo();
      throw new Error(`Unexpected element: ${tag}`);
    }),
  });
  vi.stubGlobal('URL', {
    createObjectURL: vi.fn((blob: Blob) => `blob:${(blob as Blob & { name?: string }).name ?? 'object'}`),
    revokeObjectURL: vi.fn(),
  });
  vi.spyOn(storage, 'listFileMetadata').mockImplementation(async () => [...records.values()]
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(({ id, name, type, size, createdAt }) => ({ id, name, type, size, createdAt })));
  vi.spyOn(storage, 'getFile').mockImplementation(async (id: string) => records.get(id));
  vi.spyOn(storage, 'putFile').mockImplementation(async (file: File) => {
    const record = storedFile(file.name, file.type || 'application/octet-stream', Date.now());
    records.set(record.id, record);
    return record;
  });
  vi.spyOn(storage, 'deleteFile').mockImplementation(async (id: string) => { records.delete(id); });
  vi.mocked(deleteEnvironmentFile).mockReset().mockImplementation(async (id: string) => {
    records.delete(id);
    return null;
  });
  vi.mocked(downloadStoredFile).mockReset();
});

afterEach(() => {
  instances.splice(0).forEach((app) => app.destroy?.());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('media helpers', () => {
  it('wraps controls without overlap or clipping at narrow widths', () => {
    const rows = layoutButtonRows([
      { label: 'Import', action: () => {}, width: 128 },
      { label: 'Gallery', action: () => {}, width: 104 },
      { label: 'Download', action: () => {}, width: 132 },
      { label: 'Delete', action: () => {}, width: 116 },
    ], 208, 38, 8);
    const placements = rows.flat();
    for (const placement of placements) {
      expect(placement.x).toBeGreaterThanOrEqual(0);
      expect(placement.x + placement.width).toBeLessThanOrEqual(208);
    }
    for (let left = 0; left < placements.length; left += 1) {
      for (let right = left + 1; right < placements.length; right += 1) {
        const a = placements[left];
        const b = placements[right];
        const separated = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + 38 <= b.y || b.y + 38 <= a.y;
        expect(separated).toBe(true);
      }
    }
  });

  it('clamps paging, wrapping, seeking, and playback speed changes', () => {
    expect(clampPage(-4, 30, 12)).toBe(0);
    expect(clampPage(99, 30, 12)).toBe(2);
    expect(clampPage(1, 0, 12)).toBe(0);
    expect(wrapIndex(-1, 3)).toBe(2);
    expect(wrapIndex(4, 3)).toBe(1);
    expect(wrapIndex(0, 0)).toBe(-1);
    const media = { currentTime: 0, duration: 100 };
    seekMedia(media, -10);
    expect(media.currentTime).toBe(0);
    seekMedia(media, 140);
    expect(media.currentTime).toBe(100);
    const unavailable = { currentTime: 7, duration: Number.NaN };
    seekMedia(unavailable, 20);
    expect(unavailable.currentTime).toBe(7);
    expect(nextPlaybackRate(1)).toBe(1.25);
    expect(nextPlaybackRate(2)).toBe(0.75);
  });

  it('builds one playlist with every imported audio file after bundled tracks', () => {
    const older = storedFile('older.mp3', 'audio/mpeg', 1);
    const newer = storedFile('newer.mp3', 'audio/mpeg', 2);
    const video = storedFile('ignored.mp4', 'video/mp4', 3);
    const playlist = buildMusicPlaylist([older, video, newer]);
    expect(playlist).toHaveLength(5);
    expect(playlist.slice(0, 3).every((track) => track.file === null)).toBe(true);
    expect(playlist.slice(3).map((track) => track.file?.id)).toEqual(['newer.mp3', 'older.mp3']);
    expect(playlist[3].file).not.toHaveProperty('blob');
  });
});

describe('media pointer activation', () => {
  it('does not activate Photos, Video, or Music controls during pointer movement', async () => {
    records.set('photo', storedFile('photo', 'image/png'));
    const photosHarness = appHarness();
    const photos = track(createPhotosApp(photosHarness.context));
    await vi.waitFor(() => expect(snapshot(photos).photoIds).toEqual(['photo']));
    render(photos, photosHarness);
    let point = labelPoint(photosHarness, 'Import photos');
    expect(photos.pointer?.(point.x, point.y, { type: 'pointermove', buttons: 1, movementY: 4 } as PointerEvent)).toBe(false);
    expect(photosHarness.pickFiles).not.toHaveBeenCalled();
    expect(photosHarness.notify).not.toHaveBeenCalled();

    records.set('video', storedFile('video', 'video/mp4'));
    const videoHarness = appHarness();
    const videoApp = track(createVideoApp(videoHarness.context));
    const video = FakeVideo.instances[0];
    await vi.waitFor(() => {
      render(videoApp, videoHarness);
      expect(hasLabel(videoHarness, 'video')).toBe(true);
    });
    press(videoApp, videoHarness, 'video');
    render(videoApp, videoHarness);
    point = labelPoint(videoHarness, 'Play');
    expect(videoApp.pointer?.(point.x, point.y, { type: 'pointermove', buttons: 1, movementY: 4 } as PointerEvent)).toBe(false);
    expect(video.play).not.toHaveBeenCalled();

    const musicHarness = appHarness();
    const music = track(createMusicApp(musicHarness.context));
    const audio = FakeAudio.instances[0];
    await vi.waitFor(() => expect(storage.listFileMetadata).toHaveBeenCalled());
    render(music, musicHarness);
    const source = audio.src;
    point = labelPoint(musicHarness, '›');
    expect(music.pointer?.(point.x, point.y, { type: 'pointermove', buttons: 1, movementY: 4 } as PointerEvent)).toBe(false);
    expect(audio.src).toBe(source);
  });
});

describe('Photos local library', () => {
  it('reads metadata first and decodes only the visible gallery page', async () => {
    for (let index = 0; index < 30; index += 1) records.set(`photo-${index}`, storedFile(`photo-${index}`, 'image/png', index + 1));
    const listFiles = vi.spyOn(storage, 'listFiles');
    const harness = appHarness();
    const app = track(createPhotosApp(harness.context));
    await vi.waitFor(() => expect(snapshot(app).photoIds).toHaveLength(30));
    expect(storage.getFile).not.toHaveBeenCalled();

    render(app, harness);

    await vi.waitFor(() => expect(storage.getFile).toHaveBeenCalledTimes(12));
    expect(listFiles).not.toHaveBeenCalled();
  });

  it('loads more than 24 records and provides paged access to later photos', async () => {
    for (let index = 0; index < 30; index += 1) records.set(`photo-${index}`, storedFile(`photo-${index}`, 'image/png', index + 1));
    const harness = appHarness();
    const app = track(createPhotosApp(harness.context));
    await vi.waitFor(() => expect(snapshot(app).photoIds).toHaveLength(30));
    render(app, harness);
    expect(hasLabel(harness, 'photo-29')).toBe(true);
    expect(hasLabel(harness, 'photo-4')).toBe(false);
    for (let count = 0; count < 5 && !hasLabel(harness, 'photo-4'); count += 1) {
      press(app, harness, 'Next page');
      render(app, harness);
    }
    expect(hasLabel(harness, 'photo-4')).toBe(true);
    press(app, harness, 'photo-4');
    await vi.waitFor(() => expect(snapshot(app).selectedId).toBe('photo-4'));
  });

  it('disables gallery and single-photo navigation, and exports the selected original', async () => {
    const photo = storedFile('only.png', 'image/png');
    records.set(photo.id, photo);
    const harness = appHarness();
    const app = track(createPhotosApp(harness.context));
    await vi.waitFor(() => expect(snapshot(app).photoIds).toEqual(['only.png']));
    render(app, harness);
    press(app, harness, 'Gallery');
    expect(snapshot(app).selectedId).toBeNull();
    press(app, harness, 'only.png');
    await vi.waitFor(() => expect(snapshot(app).selectedId).toBe('only.png'));
    render(app, harness, 240, 600);
    for (const label of ['Previous', 'Next', 'Download photo', 'Delete photo']) {
      const point = labelPoint(harness, label);
      expect(point.x).toBeGreaterThanOrEqual(0);
      expect(point.x).toBeLessThanOrEqual(240);
      expect(point.y).toBeLessThanOrEqual(600);
    }
    press(app, harness, 'Previous');
    press(app, harness, 'Next');
    expect(snapshot(app).selectedId).toBe('only.png');
    press(app, harness, 'Download photo');
    await vi.waitFor(() => expect(downloadStoredFile).toHaveBeenCalledWith(photo));
  });

  it('deletes the captured photo even after navigation changes and revokes decode URLs', async () => {
    records.set('old', storedFile('old', 'image/png', 1));
    records.set('new', storedFile('new', 'image/png', 2));
    const harness = appHarness();
    let confirmDelete!: (confirmed: boolean) => void;
    harness.requestConfirm.mockImplementation(() => new Promise<boolean>((resolve) => { confirmDelete = resolve; }));
    const app = track(createPhotosApp(harness.context));
    await vi.waitFor(() => expect(snapshot(app).photoIds).toHaveLength(2));
    render(app, harness);
    await vi.waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalled());
    press(app, harness, 'new');
    await vi.waitFor(() => expect(snapshot(app).selectedId).toBe('new'));
    render(app, harness);
    press(app, harness, 'Delete photo');
    render(app, harness);
    press(app, harness, 'Next');
    expect(snapshot(app).selectedId).toBe('old');
    confirmDelete(true);
    await vi.waitFor(() => expect(deleteEnvironmentFile).toHaveBeenCalledWith('new'));
    expect(snapshot(app).photoIds).toEqual(['old']);
    expect(snapshot(app).selectedId).toBe('old');
  });
});

describe('Video local library', () => {
  it('releases the video decoder when the window is destroyed', async () => {
    records.set('one', storedFile('one', 'video/mp4'));
    const harness = appHarness();
    const app = track(createVideoApp(harness.context));
    const video = FakeVideo.instances[0];
    await vi.waitFor(() => {
      render(app, harness);
      expect(hasLabel(harness, 'one')).toBe(true);
    });
    press(app, harness, 'one');
    await vi.waitFor(() => expect(video.src).toBe('blob:one'));
    video.load.mockClear();

    app.destroy?.();

    expect(video.load).toHaveBeenCalledOnce();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:one');
  });

  it('lists every video with paging and navigates the actual library', async () => {
    for (let index = 1; index <= 10; index += 1) records.set(`v${index}`, storedFile(`v${index}`, 'video/mp4', index));
    const harness = appHarness();
    const app = track(createVideoApp(harness.context));
    const video = FakeVideo.instances[0];
    await vi.waitFor(() => {
      render(app, harness);
      expect(hasLabel(harness, 'v10')).toBe(true);
    });
    for (let count = 0; count < 4 && !hasLabel(harness, 'v4'); count += 1) {
      press(app, harness, 'Next page');
      render(app, harness);
    }
    expect(hasLabel(harness, 'v4')).toBe(true);
    press(app, harness, 'v4');
    await vi.waitFor(() => expect(video.src).toBe('blob:v4'));
    render(app, harness);
    press(app, harness, 'Play');
    expect(video.paused).toBe(false);
    render(app, harness);
    press(app, harness, 'Pause');
    expect(video.paused).toBe(true);
    press(app, harness, 'Next');
    await vi.waitFor(() => expect(video.src).toBe('blob:v3'));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:v4');
    render(app, harness);
    press(app, harness, 'Previous');
    await vi.waitFor(() => expect(video.src).toBe('blob:v4'));
    app.destroy?.();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:v4');
  });

  it('keeps transport disabled before loading and supports mute, speed, volume, and seek after selection', async () => {
    records.set('one', storedFile('one', 'video/mp4'));
    let resolveList!: (files: StoredFileMetadata[]) => void;
    vi.mocked(storage.listFileMetadata).mockReturnValue(new Promise((resolve) => { resolveList = resolve; }));
    const harness = appHarness();
    const app = track(createVideoApp(harness.context));
    const video = FakeVideo.instances[0];
    render(app, harness);
    expect(hasLabel(harness, 'Loading local videos…')).toBe(true);
    press(app, harness, 'Play');
    press(app, harness, 'Mute');
    press(app, harness, '+10s');
    expect(video.play).not.toHaveBeenCalled();
    expect(video.muted).toBe(false);
    expect(video.currentTime).toBe(0);
    resolveList([...records.values()].map(({ id, name, type, size, createdAt }) => ({ id, name, type, size, createdAt })));
    await vi.waitFor(() => {
      render(app, harness);
      expect(hasLabel(harness, 'one')).toBe(true);
    });
    press(app, harness, 'one');
    await vi.waitFor(() => expect(video.src).toBe('blob:one'));
    video.volume = 0.5;
    render(app, harness);
    press(app, harness, 'Mute');
    expect(video.muted).toBe(true);
    press(app, harness, 'Vol +');
    expect(video.volume).toBeCloseTo(0.6);
    expect(video.muted).toBe(false);
    press(app, harness, '1×');
    expect(video.playbackRate).toBe(1.25);
    press(app, harness, '+10s');
    expect(video.currentTime).toBe(10);
    render(app, harness, 240, 400);
    for (const label of ['Play', 'Mute', '+10s', 'Vol +']) {
      const point = labelPoint(harness, label);
      expect(point.x).toBeGreaterThanOrEqual(0);
      expect(point.x).toBeLessThanOrEqual(240);
      expect(point.y).toBeLessThanOrEqual(400);
    }
    press(app, harness, '+10s');
    expect(video.currentTime).toBe(20);
  });

  it('does not let a stale import replace a newer selection', async () => {
    records.set('one', storedFile('one', 'video/mp4', 1));
    records.set('two', storedFile('two', 'video/mp4', 2));
    let resolveImport!: (record: StoredFile) => void;
    vi.mocked(storage.putFile).mockReturnValue(new Promise((resolve) => { resolveImport = resolve; }));
    const harness = appHarness();
    harness.pickFiles.mockResolvedValue([new File(['video'], 'three.mp4', { type: 'video/mp4' })]);
    const app = track(createVideoApp(harness.context));
    const video = FakeVideo.instances[0];
    await vi.waitFor(() => {
      render(app, harness);
      expect(hasLabel(harness, 'two')).toBe(true);
    });
    press(app, harness, 'Import video');
    press(app, harness, 'one');
    await vi.waitFor(() => expect(video.src).toBe('blob:one'));
    resolveImport(storedFile('three', 'video/mp4', 3));
    await vi.waitFor(() => {
      render(app, harness);
      expect(hasLabel(harness, '3 local videos')).toBe(true);
    });
    expect(video.src).toBe('blob:one');
  });

  it('deletes the loaded video, clears playback, and revokes its object URL', async () => {
    records.set('one', storedFile('one', 'video/mp4'));
    const harness = appHarness();
    const app = track(createVideoApp(harness.context));
    const video = FakeVideo.instances[0];
    await vi.waitFor(() => {
      render(app, harness);
      expect(hasLabel(harness, 'one')).toBe(true);
    });
    press(app, harness, 'one');
    await vi.waitFor(() => expect(video.src).toBe('blob:one'));
    render(app, harness);
    press(app, harness, 'Delete');
    await vi.waitFor(() => expect(deleteEnvironmentFile).toHaveBeenCalledWith('one'));
    expect(video.src).toBe('');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:one');
  });

  it('shows honest empty and library error states', async () => {
    const emptyHarness = appHarness();
    const emptyApp = track(createVideoApp(emptyHarness.context));
    await vi.waitFor(() => {
      render(emptyApp, emptyHarness);
      expect(hasLabel(emptyHarness, 'NO LOCAL VIDEOS')).toBe(true);
    });
    vi.mocked(storage.listFileMetadata).mockRejectedValue(new Error('Storage denied'));
    const errorHarness = appHarness();
    const errorApp = track(createVideoApp(errorHarness.context));
    await vi.waitFor(() => {
      render(errorApp, errorHarness);
      expect(hasLabel(errorHarness, 'VIDEO LIBRARY UNAVAILABLE')).toBe(true);
    });
  });
});

describe('Music unified playlist', () => {
  it('releases the audio decoder when the window is destroyed', async () => {
    records.set('local', storedFile('local', 'audio/mpeg'));
    const harness = appHarness();
    const app = track(createMusicApp(harness.context));
    const audio = FakeAudio.instances[0];
    await vi.waitFor(() => expect(storage.listFileMetadata).toHaveBeenCalled());
    render(app, harness);
    press(app, harness, '›');
    press(app, harness, '›');
    press(app, harness, '›');
    await vi.waitFor(() => expect(audio.src).toBe('blob:local'));
    audio.load.mockClear();

    app.destroy?.();

    expect(audio.load).toHaveBeenCalledOnce();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:local');
  });

  it('reloads imported audio, advances through it, and wraps back to bundled music', async () => {
    records.set('local-one', storedFile('local-one', 'audio/mpeg', 1));
    records.set('local-two', storedFile('local-two', 'audio/mpeg', 2));
    records.set('ignored', storedFile('ignored', 'video/mp4', 3));
    const harness = appHarness();
    const app = track(createMusicApp(harness.context));
    const audio = FakeAudio.instances[0];
    await vi.waitFor(() => {
      render(app, harness);
      expect(hasLabel(harness, 'Bundled chill • 1/3 • 2 local')).toBe(true);
    });
    press(app, harness, '›');
    press(app, harness, '›');
    press(app, harness, '›');
    await vi.waitFor(() => expect(audio.src).toBe('blob:local-two'));
    audio.emit('ended');
    await vi.waitFor(() => expect(audio.src).toBe('blob:local-one'));
    audio.emit('ended');
    await vi.waitFor(() => expect(audio.src).toMatch(/\/music\/Morning\.mp3$/));
    app.destroy?.();

    const restartedHarness = appHarness();
    const restarted = track(createMusicApp(restartedHarness.context));
    const restartedAudio = FakeAudio.instances[1];
    await vi.waitFor(() => {
      render(restarted, restartedHarness);
      expect(hasLabel(restartedHarness, 'Bundled chill • 1/3 • 2 local')).toBe(true);
    });
    press(restarted, restartedHarness, '›');
    press(restarted, restartedHarness, '›');
    press(restarted, restartedHarness, '›');
    await vi.waitFor(() => expect(restartedAudio.src).toBe('blob:local-two'));
  });

  it('imports and deletes local tracks without losing the bundled playlist', async () => {
    const harness = appHarness();
    harness.pickFiles.mockResolvedValue([new File(['audio'], 'local.mp3', { type: 'audio/mpeg' })]);
    const app = track(createMusicApp(harness.context));
    const audio = FakeAudio.instances[0];
    await vi.waitFor(() => expect(storage.listFileMetadata).toHaveBeenCalled());
    render(app, harness);
    press(app, harness, 'Import music');
    await vi.waitFor(() => expect(audio.src).toBe('blob:local.mp3'));
    render(app, harness);
    press(app, harness, 'Delete');
    await vi.waitFor(() => expect(storage.deleteFile).toHaveBeenCalledWith('local.mp3'));
    expect(audio.src).toMatch(/\/music\/Morning\.mp3$/);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:local.mp3');
  });

  it('keeps seek, credits, mute, and volume controls independent below 690 units', async () => {
    const harness = appHarness();
    const app = track(createMusicApp(harness.context));
    const audio = FakeAudio.instances[0];
    await vi.waitFor(() => expect(storage.listFileMetadata).toHaveBeenCalled());
    for (const width of [320, 600, 689, 800]) {
      audio.currentTime = 100;
      audio.volume = 0.5;
      audio.muted = false;
      harness.requestText.mockClear();
      render(app, harness, width, 700);
      const seek = labelPoint(harness, '+10s');
      const credits = labelPoint(harness, 'Credits');
      expect(seek.x).toBeGreaterThanOrEqual(0);
      expect(seek.x).toBeLessThanOrEqual(width);
      expect(credits.x).toBeGreaterThanOrEqual(0);
      expect(credits.x).toBeLessThanOrEqual(width);
      press(app, harness, '+10s');
      expect(audio.currentTime).toBe(110);
      press(app, harness, 'Credits');
      expect(harness.requestText).toHaveBeenCalledOnce();
      press(app, harness, 'Mute');
      expect(audio.muted).toBe(true);
      press(app, harness, 'Vol +');
      expect(audio.volume).toBeCloseTo(0.6);
      expect(audio.muted).toBe(false);
    }
  });
});

describe('VR media safety', () => {
  it('does not invoke native pickers for Photos, Video, or Music in stereo VR', async () => {
    for (const create of [createPhotosApp, createVideoApp, createMusicApp]) {
      const harness = appHarness();
      vi.mocked(harness.context.isVrActive).mockReturnValue(true);
      const app = track(create(harness.context));
      await vi.waitFor(() => expect(storage.listFileMetadata).toHaveBeenCalled());
      render(app, harness);
      const label = create === createPhotosApp ? 'Import photos' : create === createVideoApp ? 'Import video' : 'Import music';
      press(app, harness, label);
      expect(harness.pickFiles).not.toHaveBeenCalled();
      expect(harness.notify).toHaveBeenCalledWith(expect.stringContaining('Exit VR'));
    }
  });
});
