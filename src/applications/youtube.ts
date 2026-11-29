import type { ApplicationContext, ApplicationInstance } from '../types';
import { drawEmptyState, ellipsis, fillRoundedRect, roundedRect, WINDOW_CHROME_HEIGHT } from '../spatial/canvasUi';
import { drawImageCover } from './ui';
import { actionAt, drawButton, isTapEvent, type CanvasAction } from './ui';
import { getYouTubeKey, rememberYouTubeKey, testYouTubeKey, forgetYouTubeKey, searchYouTube, type YouTubeVideo, type YouTubeSearchResult } from '../core/youtube';

interface YouTubePlayer {
  playVideo(): void;
  pauseVideo(): void;
  nextVideo(): void;
  previousVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  destroy(): void;
}

interface YouTubePlayerEvents {
  onReady?: (event: { target: YouTubePlayer }) => void;
  onStateChange?: (event: { data: number }) => void;
  onError?: (event: { data: number }) => void;
}

interface YouTubePlayerState {
  player: YouTubePlayer | null;
  element: HTMLElement | null;
  ready: boolean;
  currentId: string;
}

const YOUTUBE_EMBED_ORIGIN = 'https://www.youtube-nocookie.com';
const YOUTUBE_MESSAGE_ORIGINS = new Set([YOUTUBE_EMBED_ORIGIN, 'https://www.youtube.com']);
const YOUTUBE_PLAYER_STATE = { PLAYING: 1, PAUSED: 2, ENDED: 0 } as const;

class YouTubeIframePlayer implements YouTubePlayer {
  readonly element: HTMLIFrameElement;
  private ready = false;
  private state = -1;
  private currentTime = 0;
  private duration = 0;
  private readonly pendingCommands: Array<{ func: string; args: unknown[] }> = [];
  private timeout: ReturnType<typeof globalThis.setTimeout> | undefined;

  private readonly messageListener = (event: MessageEvent): void => {
    if (event.source !== this.element.contentWindow || !YOUTUBE_MESSAGE_ORIGINS.has(event.origin)) return;
    let payload: unknown = event.data;
    if (typeof payload === 'string') {
      try { payload = JSON.parse(payload); } catch { return; }
    }
    if (!isRecord(payload)) return;
    const info = isRecord(payload.info) ? payload.info : null;
    if (info) this.updateInfo(info);
    if (payload.event === 'onReady') {
      if (this.ready) return;
      this.ready = true;
      if (this.timeout) globalThis.clearTimeout(this.timeout);
      this.timeout = undefined;
      const commands = this.pendingCommands.splice(0);
      for (const command of commands) this.postCommand(command.func, command.args);
      this.events.onReady?.({ target: this });
    } else if (payload.event === 'onStateChange' && info) {
      const state = typeof info.playerState === 'number' ? info.playerState : this.state;
      this.events.onStateChange?.({ data: state });
    } else if (payload.event === 'onError') {
      this.events.onError?.({ data: typeof payload.data === 'number' ? payload.data : 0 });
    }
  };

  private readonly errorListener = (): void => {
    this.events.onError?.({ data: 0 });
  };

  constructor(
    videoId: string,
    startSeconds: number,
    private readonly events: YouTubePlayerEvents,
  ) {
    this.element = document.createElement('iframe');
    this.element.title = 'YouTube video player';
    this.element.allow = 'autoplay; encrypted-media; picture-in-picture';
    this.element.allowFullscreen = true;
    this.element.referrerPolicy = 'no-referrer';
    this.element.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation');
    this.element.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0;background:#000;';
    globalThis.addEventListener('message', this.messageListener as EventListener);
    this.element.addEventListener('error', this.errorListener);
    const url = new URL(`${YOUTUBE_EMBED_ORIGIN}/embed/${encodeURIComponent(videoId)}`);
    url.searchParams.set('enablejsapi', '1');
    url.searchParams.set('playsinline', '1');
    url.searchParams.set('rel', '0');
    url.searchParams.set('modestbranding', '1');
    url.searchParams.set('origin', globalThis.location.origin);
    if (startSeconds > 0) url.searchParams.set('start', String(Math.floor(startSeconds)));
    this.element.src = url.toString();
    this.timeout = globalThis.setTimeout(() => {
      if (!this.ready) this.events.onError?.({ data: 0 });
    }, 12_000);
  }

  private updateInfo(info: Record<string, unknown>): void {
    if (typeof info.playerState === 'number') this.state = info.playerState;
    if (typeof info.currentTime === 'number' && Number.isFinite(info.currentTime)) this.currentTime = info.currentTime;
    if (typeof info.duration === 'number' && Number.isFinite(info.duration)) this.duration = info.duration;
  }

  private postCommand(func: string, args: unknown[]): void {
    this.element.contentWindow?.postMessage(JSON.stringify({ event: 'command', func, args }), YOUTUBE_EMBED_ORIGIN);
  }

  private command(func: string, ...args: unknown[]): void {
    if (!this.ready) {
      this.pendingCommands.push({ func, args });
      return;
    }
    this.postCommand(func, args);
  }

  playVideo(): void { this.command('playVideo'); }
  pauseVideo(): void { this.command('pauseVideo'); }
  nextVideo(): void { this.command('nextVideo'); }
  previousVideo(): void { this.command('previousVideo'); }
  seekTo(seconds: number, allowSeekAhead: boolean): void {
    if (Number.isFinite(seconds)) this.currentTime = Math.max(0, seconds);
    this.command('seekTo', seconds, allowSeekAhead);
  }
  getCurrentTime(): number { return this.currentTime; }
  getDuration(): number { return this.duration; }
  getPlayerState(): number { return this.state; }

  destroy(): void {
    if (this.timeout) globalThis.clearTimeout(this.timeout);
    this.timeout = undefined;
    globalThis.removeEventListener('message', this.messageListener as EventListener);
    this.element.removeEventListener('error', this.errorListener);
    this.element.remove();
    this.pendingCommands.length = 0;
    this.ready = false;
  }
}

const YOUTUBE_STATE_VERSION = 1;
const MAX_YOUTUBE_VIDEOS = 48;
const MAX_YOUTUBE_QUERY_LENGTH = 256;
const MAX_YOUTUBE_TEXT_LENGTH = 200;
const MAX_YOUTUBE_URL_LENGTH = 2_048;
const MAX_YOUTUBE_SCROLL = 1_000_000;
const SENSITIVE_URL_PARAMETER = /(?:^|[_-])(?:api[-_]?key|key|access[-_]?token|refresh[-_]?token|id[-_]?token|token|auth(?:orization)?|password|passwd|secret|session(?:[-_]?id)?|sid|state|code|signature|credential|cookie)(?:$|[_-])/i;
const TOOLBAR_WRAP_WIDTH = 660;
const TOOLBAR_BUTTON_WIDTHS = [82, 88, 82, 82, 70, 94] as const;

interface Rectangle {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface ToolbarLayout {
  wrapped: boolean;
  query: Rectangle;
  buttons: Rectangle[];
  bottom: number;
  statusY: number;
}

function toolbarLayout(width: number): ToolbarLayout {
  if (width >= TOOLBAR_WRAP_WIDTH) {
    return {
      wrapped: false,
      query: { x: 24, y: 14, width: Math.max(0, width - 594), height: 50 },
      buttons: [
        { x: width - 558, y: 21, width: 82, height: 33 },
        { x: width - 468, y: 21, width: 88, height: 33 },
        { x: width - 372, y: 21, width: 82, height: 33 },
        { x: width - 282, y: 21, width: 82, height: 33 },
        { x: width - 192, y: 21, width: 70, height: 33 },
        { x: width - 114, y: 21, width: 94, height: 33 },
      ],
      bottom: 64,
      statusY: 82,
    };
  }

  const buttons: Rectangle[] = [];
  let x = 24;
  let y = 52;
  for (const buttonWidth of TOOLBAR_BUTTON_WIDTHS) {
    if (x > 24 && x + buttonWidth > width - 24) {
      x = 24;
      y += 37;
    }
    buttons.push({ x, y, width: buttonWidth, height: 31 });
    x += buttonWidth + 8;
  }
  const bottom = y + 43;
  return {
    wrapped: true,
    query: { x: 24, y: 18, width: Math.max(0, width - 48), height: 28 },
    buttons,
    bottom,
    statusY: bottom + 18,
  };
}

interface ResultLayout {
  columns: number;
  cardWidth: number;
  cardHeight: number;
  columnGap: number;
  rowGap: number;
  topPadding: number;
  compact: boolean;
}

function resultLayout(width: number, height: number, vrActive: boolean): ResultLayout {
  const contentWidth = Math.max(1, width - 48);
  const columns = Math.max(1, Math.min(2, Math.floor((contentWidth + 20) / 300)));
  const cardWidth = Math.max(1, Math.min(470, (contentWidth - (columns - 1) * 20) / columns));
  const columnGap = columns > 1 ? Math.max(0, Math.min(20, contentWidth - cardWidth * columns)) : 0;
  const top = toolbarLayout(width).statusY + 16;
  const contentTop = vrActive && height >= 360 ? toolbarLayout(width).statusY + 64 : top;
  const available = Math.max(0, height - 62 - contentTop);
  const topPadding = available >= 206 ? 14 : 8;
  return {
    columns,
    cardWidth,
    cardHeight: Math.max(32, Math.min(190, available - topPadding)),
    columnGap,
    rowGap: 16,
    topPadding,
    compact: cardWidth < 280 || available - topPadding < 150,
  };
}

interface YouTubeSnapshot {
  schemaVersion: 1;
  query: string;
  videos: YouTubeVideo[];
  nextPageToken: string;
  activeTab: 'results' | 'settings';
  scroll: number;
  selectedId: string;
  playing: boolean;
  currentTime: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function boundedString(value: unknown, maximum: number): string | null {
  return typeof value === 'string' ? value.slice(0, maximum) : null;
}

function youTubeVideoId(value: unknown): string | null {
  return typeof value === 'string' && value.length <= 128 && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : null;
}

function sanitizeYouTubeHttpsUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim() || value.length > MAX_YOUTUBE_URL_LENGTH * 4) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:') return null;
    url.username = '';
    url.password = '';
    for (const key of [...url.searchParams.keys()]) {
      if (SENSITIVE_URL_PARAMETER.test(key)) url.searchParams.delete(key);
    }
    return url.toString().slice(0, MAX_YOUTUBE_URL_LENGTH);
  } catch {
    return null;
  }
}

function restoreYouTubeVideo(value: unknown): YouTubeVideo | null {
  if (!isRecord(value)) return null;
  const id = youTubeVideoId(value.id);
  const title = boundedString(value.title, MAX_YOUTUBE_TEXT_LENGTH);
  const channelTitle = boundedString(value.channelTitle, MAX_YOUTUBE_TEXT_LENGTH);
  if (!id || title === null || channelTitle === null) return null;
  const publishedAt = boundedString(value.publishedAt, 64);
  const thumbnailUrl = sanitizeYouTubeHttpsUrl(value.thumbnailUrl);
  return {
    id,
    title,
    channelTitle,
    ...(publishedAt && Number.isFinite(Date.parse(publishedAt)) ? { publishedAt } : {}),
    ...(thumbnailUrl ? { thumbnailUrl } : {}),
  };
}

function restoreYouTubeSnapshot(value: unknown): YouTubeSnapshot | null {
  if (!isRecord(value) || value.schemaVersion !== YOUTUBE_STATE_VERSION) return null;
  const rawVideos = Array.isArray(value.videos) ? value.videos : [];
  const seen = new Set<string>();
  const videos = rawVideos.slice(0, MAX_YOUTUBE_VIDEOS).flatMap((entry): YouTubeVideo[] => {
    const video = restoreYouTubeVideo(entry);
    if (!video || seen.has(video.id)) return [];
    seen.add(video.id);
    return [video];
  }).slice(0, MAX_YOUTUBE_VIDEOS);
  const scroll = typeof value.scroll === 'number' && Number.isFinite(value.scroll)
    ? Math.min(MAX_YOUTUBE_SCROLL, Math.max(0, value.scroll))
    : 0;
  const currentTime = typeof value.currentTime === 'number' && Number.isFinite(value.currentTime)
    ? Math.min(86_400, Math.max(0, value.currentTime))
    : 0;
  return {
    schemaVersion: 1,
    query: boundedString(value.query, MAX_YOUTUBE_QUERY_LENGTH) ?? '',
    videos,
    nextPageToken: rawVideos.length > MAX_YOUTUBE_VIDEOS ? '' : (boundedString(value.nextPageToken, 512) ?? ''),
    activeTab: value.activeTab === 'settings' ? 'settings' : 'results',
    scroll,
    selectedId: youTubeVideoId(value.selectedId) ?? '',
    playing: value.playing === true,
    currentTime,
  };
}

export const youtubePlayerState: YouTubePlayerState = { player: null, element: null, ready: false, currentId: '' };

export function releaseYouTubePlayer(): void {
  const player = youtubePlayerState.player;
  youtubePlayerState.player = null;
  youtubePlayerState.element = null;
  youtubePlayerState.ready = false;
  youtubePlayerState.currentId = '';
  try {
    player?.destroy();
  } catch {
    return;
  }
}

export function createYouTubeApp(context: ApplicationContext): ApplicationInstance {
  const actions: CanvasAction[] = [];
  const rows: Array<{ video: YouTubeVideo; x: number; y: number; width: number; height: number }> = [];
  const thumbnails = new Map<string, HTMLImageElement>();
  let viewportWidth = context.window.canvas.width;
  let viewportHeight = Math.max(1, context.window.canvas.height - WINDOW_CHROME_HEIGHT);
  let queryHitArea = toolbarLayout(viewportWidth).query;
  let query = '';
  let videos: YouTubeVideo[] = [];
  let nextPageToken = '';
  let status = 'Search YouTube with your own restricted Data API v3 key. Keys stay in memory for this session.';
  let loading = false;
  let testingKey = false;
  let scroll = 0;
  let generation = 0;
  let activeTab: 'results' | 'settings' = 'results';
  let keyConfigured = Boolean(getYouTubeKey());
  let showKey = false;
  let playing = false;
  let playbackActive = false;
  let playerError = '';
  let selectedId = '';
  let currentTime = 0;
  let destroyed = false;

  const contentTop = (width = viewportWidth, height = viewportHeight): number => {
    const statusY = toolbarLayout(width).statusY;
    return context.isVrActive() && height >= 360 ? statusY + 64 : statusY + 16;
  };
  const contentBottom = (height = viewportHeight): number => Math.max(0, height - 62);
  const maximumScroll = (width = viewportWidth, height = viewportHeight): number => {
    if (!videos.length) return 0;
    const layout = resultLayout(width, height, context.isVrActive());
    const rowCount = Math.ceil(videos.length / layout.columns);
    const contentHeight = layout.topPadding + rowCount * layout.cardHeight + (rowCount - 1) * layout.rowGap;
    return Math.max(0, Math.ceil(contentHeight - (contentBottom(height) - contentTop(width, height))));
  };

  const scrollContent = (deltaY: number): void => {
    scroll = Math.max(0, Math.min(maximumScroll(), scroll + deltaY));
    context.window.requestRender();
  };

  const ensureThumbnail = (video: YouTubeVideo): HTMLImageElement | undefined => {
    if (!video.thumbnailUrl) return undefined;
    const existing = thumbnails.get(video.id);
    if (existing) return existing;
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.referrerPolicy = 'no-referrer';
    image.onload = () => context.window.requestRender();
    image.onerror = () => { thumbnails.delete(video.id); };
    image.src = video.thumbnailUrl;
    thumbnails.set(video.id, image);
    return image;
  };

  const search = async (append = false): Promise<void> => {
    const text = query.trim();
    const key = getYouTubeKey();
    if (!key) {
      activeTab = 'settings';
      status = 'Add a YouTube Data API v3 key first.';
      context.window.requestRender();
      return;
    }
    if (!text) {
      status = 'Enter a search query first.';
      context.window.requestRender();
      return;
    }
    const version = ++generation;
    activeTab = 'results';
    loading = true;
    playerError = '';
    status = 'Searching YouTube…';
    context.window.requestRender();
    try {
      const result: YouTubeSearchResult = await searchYouTube(key, text, append ? nextPageToken : undefined);
      if (version !== generation) return;
      videos = append ? [...videos, ...result.videos] : result.videos;
      nextPageToken = result.nextPageToken ?? '';
      status = result.videos.length ? `${result.videos.length} videos loaded` : 'No videos found.';
      scroll = 0;
    } catch (error) {
      if (version === generation) status = error instanceof Error ? error.message : 'YouTube search failed.';
    } finally {
      if (version === generation) {
        loading = false;
        context.window.requestRender();
      }
    }
  };

  const editQuery = (): void => {
    void context.requestText({ title: 'Search YouTube', value: query, placeholder: 'Video title, creator, or topic', submitLabel: 'Search' }).then((value) => {
      if (value === null) return;
      query = value;
      void search();
    }).catch((error: unknown) => {
      status = error instanceof Error ? error.message : 'YouTube search entry is unavailable.';
      context.window.requestRender();
    });
  };

  const editKey = (): void => {
    const current = getYouTubeKey() ?? '';
    void context.requestText({ title: 'YouTube Data API v3 key', value: current, secret: !showKey, placeholder: 'Restricted browser key', submitLabel: 'Save key' }).then((value) => {
      if (value === null) return;
      if (!value.trim()) {
        forgetYouTubeKey();
        keyConfigured = false;
        status = 'YouTube key removed from this session.';
      } else {
        rememberYouTubeKey(value);
        keyConfigured = true;
        status = 'Key kept in memory for this session. A frontend cannot hide it.';
      }
      context.window.requestRender();
    }).catch((error: unknown) => {
      status = error instanceof Error ? error.message : 'YouTube key entry is unavailable.';
      context.window.requestRender();
    });
  };

  const testKey = async (): Promise<void> => {
    const key = getYouTubeKey();
    if (!key || testingKey) {
      status = key ? 'A connection test is already running.' : 'Enter and save a key first.';
      context.window.requestRender();
      return;
    }
    testingKey = true;
    status = 'Testing YouTube connection…';
    context.window.requestRender();
    try {
      await testYouTubeKey(key);
      if (destroyed) return;
      status = 'YouTube connection successful.';
    } catch (error) {
      if (destroyed) return;
      status = error instanceof Error ? error.message : 'YouTube connection failed.';
    } finally {
      testingKey = false;
      if (!destroyed) context.window.requestRender();
    }
  };

  const playerOverlayRect = () => {
    const canvasWidth = Math.max(1, context.window.canvas.width);
    const canvasHeight = Math.max(1, context.window.canvas.height);
    const x = Math.min(18, Math.max(0, canvasWidth - 1));
    const y = Math.min(WINDOW_CHROME_HEIGHT, Math.max(0, canvasHeight - 1));
    return { x, y, width: Math.max(1, canvasWidth - x * 2), height: Math.max(1, canvasHeight - y) };
  };

  const ensurePlayer = (videoId: string, options: { play?: boolean; startSeconds?: number } = {}): void => {
    if (!videoId || destroyed) return;
    selectedId = youTubeVideoId(videoId) ?? '';
    const playOnReady = options.play ?? true;
    const startSeconds = typeof options.startSeconds === 'number' && Number.isFinite(options.startSeconds)
      ? Math.min(86_400, Math.max(0, options.startSeconds))
      : 0;
    if (context.isVrActive()) {
      playerError = 'Video pixels cannot be rendered in stereo VR. Exit VR or open this video on YouTube.';
      status = playerError;
      context.window.requestRender();
      return;
    }
    playerError = '';
    try {
      if (!youtubePlayerState.element || youtubePlayerState.currentId !== videoId) {
        releaseYouTubePlayer();
        const player = new YouTubeIframePlayer(videoId, startSeconds, {
          onReady: (event) => {
            youtubePlayerState.ready = true;
            if (startSeconds > 0) event.target.seekTo(startSeconds, true);
            if (playOnReady) event.target.playVideo();
            else event.target.pauseVideo();
          },
          onStateChange: (event) => {
            playing = event.data === YOUTUBE_PLAYER_STATE.PAUSED;
            playbackActive = event.data === YOUTUBE_PLAYER_STATE.PLAYING;
            context.window.requestRender();
          },
          onError: () => {
            playerError = 'Playback was blocked or unavailable. Try Open on YouTube.';
            context.window.requestRender();
          },
        });
        player.element.id = `youtube-player-${context.window.id}`;
        youtubePlayerState.player = player;
        youtubePlayerState.element = player.element;
        youtubePlayerState.currentId = videoId;
        context.window.setOverlay(player.element, playerOverlayRect());
      } else {
        const player = youtubePlayerState.player;
        if (startSeconds > 0) player?.seekTo(startSeconds, true);
        if (playOnReady) player?.playVideo();
        else player?.pauseVideo();
      }
      playing = !playOnReady;
      playbackActive = playOnReady;
      currentTime = startSeconds;
      context.window.requestRender();
    } catch (error) {
      if (destroyed) return;
      playerError = error instanceof Error ? error.message : 'Video playback is unavailable.';
      context.window.requestRender();
    }
  };

  return {
    render: (ctx, width, height) => {
      viewportWidth = width;
      viewportHeight = height;
      scroll = Math.min(scroll, maximumScroll(width, height));
      actions.length = 0;
      rows.length = 0;
      const toolbar = toolbarLayout(width);
      queryHitArea = toolbar.query;
      fillRoundedRect(ctx, 14, 12, width - 28, toolbar.bottom - 12, 14, 'rgba(255,255,255,.045)');
      ctx.fillStyle = '#e9f0f8';
      ctx.font = '600 14px -apple-system, BlinkMacSystemFont, sans-serif';
      const queryWidth = Math.max(1, toolbar.wrapped ? width - 64 : width - 610);
      ctx.fillText(ellipsis(ctx, query || 'Search YouTube', queryWidth), 32, 43, queryWidth);
      const toolbarControls = [
        { label: 'Search', action: editQuery, active: false, accent: '#75e7ff', enabled: !loading },
        { label: 'Settings', action: () => { activeTab = activeTab === 'settings' ? 'results' : 'settings'; }, active: activeTab === 'settings', accent: '#75e7ff', enabled: true },
        { label: keyConfigured ? 'Edit key' : 'Add key', action: editKey, active: keyConfigured, accent: '#75e7ff', enabled: true },
        { label: testingKey ? 'Testing…' : 'Test', action: () => { void testKey(); }, active: testingKey, accent: '#75e7ff', enabled: keyConfigured && !testingKey },
        { label: showKey ? 'Hide' : 'Show', action: () => { showKey = !showKey; }, active: showKey, accent: '#75e7ff', enabled: keyConfigured },
        { label: 'Forget', action: () => {
          forgetYouTubeKey();
          keyConfigured = false;
          status = 'YouTube key removed from this session.';
          context.window.requestRender();
        }, active: false, accent: '#ff9db0', enabled: keyConfigured },
      ];
      toolbar.buttons.forEach((rect, index) => {
        const control = toolbarControls[index];
        actions.push(drawButton(ctx, rect.x, rect.y, rect.width, rect.height, control.label, control.action, control.active, control.accent, control.enabled));
      });
      ctx.fillStyle = loading ? '#75e7ff' : '#9aacc4';
      ctx.font = '11px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText(ellipsis(ctx, status, Math.max(1, width - 48)), 24, toolbar.statusY, Math.max(1, width - 48));

      const vrActive = context.isVrActive();
      if (!vrActive && youtubePlayerState.element?.id === `youtube-player-${context.window.id}`) {
        context.window.setOverlay(youtubePlayerState.element, playerOverlayRect());
      }

      if (activeTab === 'settings') {
        drawSettings(ctx, width, height, keyConfigured, showKey, testingKey, actions, toolbar.statusY + 26, {
          editKey,
          testKey: () => { void testKey(); },
          forget: () => { forgetYouTubeKey(); keyConfigured = false; status = 'Key removed.'; context.window.requestRender(); },
        });
        return;
      }

      if (vrActive && height >= 360) {
        fillRoundedRect(ctx, 18, toolbar.statusY + 10, width - 36, 44, 13, 'rgba(255,180,110,.08)');
        ctx.fillStyle = '#ffd4ad';
        ctx.font = '600 12px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillText('Search and thumbnails work in VR. Cross-origin video pixels play only after exiting VR.', 32, toolbar.statusY + 36, Math.max(1, width - 64));
      }
      if (!vrActive && youtubePlayerState.currentId) {
        if (playerError) {
          drawEmptyState(ctx, width, height - 140, 'Playback unavailable', playerError, '#ffb3bc');
        } else if (!playing && youtubePlayerState.ready) {
          ctx.fillStyle = '#ffb3bc';
          ctx.font = '650 14px -apple-system, BlinkMacSystemFont, sans-serif';
          ctx.fillText('Video paused', 34, 128);
        }
        return;
      }
      if (!videos.length) {
        drawEmptyState(ctx, width, height - 140, 'YouTube spatial search', 'Add your restricted Data API v3 key, then search. Results and thumbnails work in VR; playback uses an isolated YouTube embed outside stereo VR.');
        return;
      }
      const top = contentTop(width, height);
      const bottom = contentBottom(height);
      const layout = resultLayout(width, height, vrActive);
      ctx.save();
      ctx.beginPath();
      ctx.rect(18, top, Math.max(0, width - 36), Math.max(0, bottom - top));
      ctx.clip();
      ctx.translate(0, -scroll);
      videos.forEach((video, index) => {
        const column = index % layout.columns;
        const row = Math.floor(index / layout.columns);
        const item = {
          video,
          x: 24 + column * (layout.cardWidth + layout.columnGap),
          y: top + layout.topPadding + row * (layout.cardHeight + layout.rowGap),
          width: layout.cardWidth,
          height: layout.cardHeight,
        };
        rows.push(item);
        fillRoundedRect(ctx, item.x, item.y, item.width, item.height, 17, 'rgba(255,255,255,.05)');
        roundedRect(ctx, item.x, item.y, item.width, item.height, 17);
        ctx.strokeStyle = 'rgba(255,255,255,.12)';
        ctx.stroke();
        const thumbnail = ensureThumbnail(video);
        const actionHeight = layout.compact
          ? Math.max(20, Math.min(layout.cardHeight >= 150 ? 38 : layout.cardHeight >= 112 ? 34 : 30, layout.cardHeight - 16))
          : 38;
        const actionOffset = Math.max(0, layout.cardHeight - actionHeight - (layout.compact ? 8 : 16));
        if (layout.compact) {
          const thumbnailX = item.x + 12;
          const thumbnailY = item.y + 8;
          const thumbnailHeight = Math.max(16, Math.min(72, actionOffset - 14));
          const thumbnailWidth = Math.min(128, Math.max(40, thumbnailHeight * 16 / 9));
          if (thumbnail?.complete && thumbnail.naturalWidth) {
            drawImageCover(ctx, thumbnail, thumbnailX, thumbnailY, thumbnailWidth, thumbnailHeight);
          } else {
            ctx.fillStyle = 'rgba(255,143,157,.16)';
            ctx.fillText('▶', thumbnailX + thumbnailWidth / 2, thumbnailY + thumbnailHeight / 2 + 4);
          }
          const textX = thumbnailX + thumbnailWidth + 12;
          const textWidth = Math.max(1, item.x + item.width - 12 - textX);
          ctx.fillStyle = '#f0f4fa';
          ctx.font = '650 15px -apple-system, BlinkMacSystemFont, sans-serif';
          ctx.fillText(ellipsis(ctx, video.title, textWidth), textX, item.y + Math.min(28, Math.max(18, actionOffset - 20)), textWidth);
          ctx.fillStyle = '#9aacc4';
          ctx.font = '12px -apple-system, BlinkMacSystemFont, sans-serif';
          ctx.fillText(ellipsis(ctx, video.channelTitle, textWidth), textX, item.y + Math.min(48, Math.max(34, actionOffset - 6)), textWidth);
          if (actionOffset >= 62) {
            ctx.fillText(video.publishedAt ? new Date(video.publishedAt).toLocaleDateString() : 'YouTube', textX, item.y + Math.min(68, actionOffset - 8), textWidth);
          }
          if (actionOffset >= 100) {
            ctx.fillText(`https://youtu.be/${video.id}`, item.x + 12, item.y + Math.min(88, actionOffset - 10), item.width - 24);
          }
        } else {
          if (thumbnail?.complete && thumbnail.naturalWidth) {
            drawImageCover(ctx, thumbnail, item.x + 14, item.y + 14, 144, 88);
          } else {
            ctx.fillStyle = 'rgba(255,143,157,.16)';
            ctx.fillText('▶', item.x + 78, item.y + 64);
          }
          ctx.fillStyle = '#f0f4fa';
          ctx.font = '650 15px -apple-system, BlinkMacSystemFont, sans-serif';
          const title = ellipsis(ctx, video.title, item.width - 196);
          ctx.fillText(title, item.x + 172, item.y + 34, item.width - 196);
          ctx.fillStyle = '#9aacc4';
          ctx.font = '12px -apple-system, BlinkMacSystemFont, sans-serif';
          ctx.fillText(ellipsis(ctx, video.channelTitle, item.width - 196), item.x + 172, item.y + 62, item.width - 196);
          ctx.fillText(video.publishedAt ? new Date(video.publishedAt).toLocaleDateString() : 'YouTube', item.x + 172, item.y + 88, item.width - 196);
          if (actionOffset >= 126) ctx.fillText(`https://youtu.be/${video.id}`, item.x + 20, item.y + 118, item.width - 40);
        }
        const buttonY = item.y + actionOffset - scroll;
        const fullyVisible = buttonY >= top
          && buttonY + actionHeight <= bottom
          && item.x >= 18
          && item.x + item.width <= width - 18;
        if (!fullyVisible) return;
        if (layout.compact) {
          const buttonGap = 10;
          const availableWidth = item.width - 24 - buttonGap;
          const playWidth = Math.min(96, Math.max(64, availableWidth * 0.38));
          actions.push(drawButton(ctx, item.x + 12, buttonY, playWidth, actionHeight, 'Play', () => { void ensurePlayer(video.id); }, false, '#ff8f9d', !vrActive));
          actions.push(drawButton(ctx, item.x + 12 + playWidth + buttonGap, buttonY, availableWidth - playWidth, actionHeight, 'Open', () => { globalThis.open(`https://www.youtube.com/watch?v=${encodeURIComponent(video.id)}`, '_blank', 'noopener,noreferrer'); }));
        } else {
          actions.push(drawButton(ctx, item.x + 20, buttonY, 96, actionHeight, 'Play', () => { void ensurePlayer(video.id); }, false, '#ff8f9d', !vrActive));
          actions.push(drawButton(ctx, item.x + 128, buttonY, 132, actionHeight, 'Open', () => { globalThis.open(`https://www.youtube.com/watch?v=${encodeURIComponent(video.id)}`, '_blank', 'noopener,noreferrer'); }));
        }
      });
      ctx.restore();
      if (nextPageToken) actions.push(drawButton(ctx, width - 174, height - 50, 140, 38, loading ? 'Loading…' : 'Load more', () => { void search(true); }, loading, '#75e7ff', !loading));
    },
    pointer: (x, y, event) => {
      const tap = isTapEvent(event);
      if (tap && actionAt(actions, x, y)) return true;
      if (tap && x >= queryHitArea.x && x <= queryHitArea.x + queryHitArea.width && y >= queryHitArea.y && y <= queryHitArea.y + queryHitArea.height) {
        editQuery();
        return true;
      }
      if (activeTab === 'settings') return false;
      const top = contentTop();
      const bottom = contentBottom();
      if (event.type === 'pointermove' && event.buttons === 1 && y > top && y < bottom) {
        scrollContent(-event.movementY);
        return true;
      }
      if (!tap) return false;
      const row = rows.find((candidate) =>
        x >= candidate.x
        && x <= candidate.x + candidate.width
        && y + scroll >= candidate.y
        && y + scroll <= candidate.y + candidate.height);
      if (row) {
        if (!context.isVrActive()) void ensurePlayer(row.video.id);
        return true;
      }
      return y > top && y < bottom;
    },
    openKeyboard: editQuery,
    scroll: (deltaY) => {
      scrollContent(deltaY);
      return true;
    },
    serialize: (): YouTubeSnapshot => {
      if (selectedId && youtubePlayerState.currentId === selectedId) {
        try {
          const playerTime = youtubePlayerState.player?.getCurrentTime();
          if (typeof playerTime === 'number' && Number.isFinite(playerTime)) currentTime = Math.min(86_400, Math.max(0, playerTime));
        } catch {
          // A destroyed or cross-origin player can reject state reads; keep the last safe value.
        }
      }
      return {
        schemaVersion: 1,
        query: query.slice(0, MAX_YOUTUBE_QUERY_LENGTH),
        videos: videos.flatMap((video): YouTubeVideo[] => {
          const saved = restoreYouTubeVideo(video);
          return saved ? [saved] : [];
        }).slice(0, MAX_YOUTUBE_VIDEOS),
        nextPageToken: videos.length > MAX_YOUTUBE_VIDEOS ? '' : nextPageToken.slice(0, 512),
        activeTab,
        scroll: Math.min(MAX_YOUTUBE_SCROLL, Math.max(0, scroll)),
        selectedId: youTubeVideoId(selectedId) ?? '',
        playing: Boolean(selectedId) && playbackActive,
        currentTime,
      };
    },
    restore: (value: unknown) => {
      if (destroyed) return;
      const snapshot = restoreYouTubeSnapshot(value);
      if (!snapshot) return;
      generation += 1;
      loading = false;
      playerError = '';
      query = snapshot.query;
      videos = snapshot.videos;
      nextPageToken = snapshot.nextPageToken;
      activeTab = snapshot.activeTab;
      showKey = false;
      keyConfigured = Boolean(getYouTubeKey());
      selectedId = snapshot.selectedId;
      playing = !snapshot.playing;
      playbackActive = snapshot.playing;
      currentTime = snapshot.currentTime;
      scroll = Math.min(snapshot.scroll, maximumScroll());
      status = videos.length
        ? `${videos.length} videos restored`
        : query ? 'Search restored. Choose Search to refresh results.' : 'Search YouTube with your own restricted Data API v3 key. Keys stay in memory for this session.';
      context.window.requestRender();
      if (selectedId && !context.isVrActive()) {
        void ensurePlayer(selectedId, { play: snapshot.playing, startSeconds: currentTime });
      }
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      generation += 1;
      thumbnails.clear();
      releaseYouTubePlayer();
      context.window.setOverlay(null);
    },
  };
}

function drawSettings(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  configured: boolean,
  showKey: boolean,
  testing: boolean,
  actions: CanvasAction[],
  paneTop: number,
  callbacks: { editKey: () => void; testKey: () => void; forget: () => void },
): void {
  const compact = height - paneTop < 312;
  const paneBottom = Math.max(paneTop + 1, height - (compact ? 12 : 32));
  const available = paneBottom - paneTop;
  const side = width < 420 ? 32 : 48;
  const innerWidth = Math.max(1, width - side * 2);
  const buttonRows: Array<Array<{ x: number; width: number }>> = [];
  if (innerWidth >= 430) {
    buttonRows.push([
      { x: side, width: 142 },
      { x: side + 154, width: 142 },
      { x: side + 308, width: 132 },
    ]);
  } else if (innerWidth >= 296) {
    let row: Array<{ x: number; width: number }> = [];
    let x = side;
    for (const buttonWidth of [142, 142, 132]) {
      if (row.length && x + buttonWidth > side + innerWidth) {
        buttonRows.push(row);
        row = [];
        x = side;
      }
      row.push({ x, width: buttonWidth });
      x += buttonWidth + 12;
    }
    buttonRows.push(row);
  } else {
    const buttonWidth = (innerWidth - 8) / 2;
    buttonRows.push([
      { x: side, width: buttonWidth },
      { x: side + buttonWidth + 8, width: buttonWidth },
    ], [{ x: side, width: buttonWidth }]);
  }
  const buttonHeight = compact ? (available >= 145 ? 34 : 30) : 40;
  const rowGap = compact ? 6 : 12;
  const buttonBlockHeight = buttonRows.length * buttonHeight + (buttonRows.length - 1) * rowGap;
  const headingY = paneTop + (compact ? 24 : 46);
  const lineStart = headingY + (compact ? 18 : 42);
  const lineStep = compact ? 20 : 30;
  const statusGap = compact ? 18 : 50;
  const buttonGap = compact ? 6 : 26;
  const keyGap = compact ? 13 : 42;
  const reserved = statusGap + buttonGap + buttonBlockHeight + keyGap;
  const latestLineY = paneBottom - 12 - reserved;
  const lineCount = Math.max(0, Math.min(4, Math.floor((latestLineY - lineStart) / lineStep) + 1));

  fillRoundedRect(context, 24, paneTop, width - 48, paneBottom - paneTop, 20, 'rgba(255,255,255,.035)');
  context.fillStyle = '#f0f4fa';
  context.font = '700 22px -apple-system, BlinkMacSystemFont, sans-serif';
  context.fillText('YouTube Data API v3', 48, headingY);
  context.fillStyle = '#9aacc4';
  context.font = '14px -apple-system, BlinkMacSystemFont, sans-serif';
  const lines = [
    configured ? 'A key is held in memory for this session only. VISI0N OS does not upload or publish it.' : 'No key is configured. Search and public video information need a key.',
    'Reloading or closing the app clears the key. A frontend cannot hide a key while it is in use.',
    'Restrict the key to YouTube Data API v3 and trusted referrers. For stronger protection, use your own backend proxy.',
    'Cross-origin iframe pixels cannot be rendered stereoscopically. Player audio/video remain available outside Cardboard VR.',
  ];
  const textWidth = Math.max(1, width - 100);
  lines.slice(0, lineCount).forEach((line, index) => context.fillText(ellipsis(context, line, textWidth), 48, lineStart + index * lineStep, textWidth));
  const lastLineY = lineCount ? lineStart + (lineCount - 1) * lineStep : headingY;
  const statusY = lastLineY + statusGap;
  const buttonsY = statusY + buttonGap;
  const keyY = buttonsY + buttonBlockHeight + keyGap;
  context.fillStyle = configured ? '#b7f8de' : '#ffd5da';
  context.font = '650 13px -apple-system, BlinkMacSystemFont, sans-serif';
  context.fillText(configured ? 'KEY CONFIGURED FOR THIS SESSION' : 'KEY NOT CONFIGURED', 48, statusY);
  const controls = [
    { label: configured ? 'Edit key' : 'Add key', callback: callbacks.editKey, active: false, accent: '#75e7ff', enabled: true },
    { label: testing ? 'Testing…' : 'Test connection', callback: callbacks.testKey, active: testing, accent: '#75e7ff', enabled: configured && !testing },
    { label: 'Forget key', callback: callbacks.forget, active: false, accent: '#ff9db0', enabled: configured },
  ];
  let controlIndex = 0;
  buttonRows.forEach((row, rowIndex) => {
    row.forEach((rect) => {
      const control = controls[controlIndex];
      actions.push(drawButton(context, rect.x, buttonsY + rowIndex * (buttonHeight + rowGap), rect.width, buttonHeight, control.label, control.callback, control.active, control.accent, control.enabled));
      controlIndex += 1;
    });
  });
  context.fillStyle = showKey && configured ? '#dce7f7' : '#9aacc4';
  context.font = '12px ui-monospace, SFMono-Regular, Menlo, monospace';
  const key = getYouTubeKey() ?? '';
  context.fillText(showKey && key ? ellipsis(context, key, textWidth) : configured ? '••••••••••••••••••••••••' : 'No key entered', 48, keyY, textWidth);
}
