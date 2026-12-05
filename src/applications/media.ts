import type { ApplicationContext, ApplicationInstance, StoredFile, StoredFileMetadata } from '../types';
import { deleteEnvironmentFile } from '../core/environments';
import { downloadStoredFile, mediaKind } from '../core/files';
import { storage } from '../core/storage';
import { drawEmptyState, ellipsis, fillRoundedRect, roundedRect } from '../spatial/canvasUi';
import { actionAt, drawButton, drawImageCover, drawVideoCover, formatBytes, formatTime, isTapEvent, type CanvasAction } from './ui';

interface MediaButton {
  label: string;
  action: () => void;
  width: number;
  active?: boolean;
  accent?: string;
  enabled?: boolean;
}

interface ButtonPlacement {
  button: MediaButton;
  x: number;
  y: number;
  width: number;
}

interface ButtonRowsLayout {
  top: number;
  bottom: number;
}

export function layoutButtonRows(buttons: readonly MediaButton[], width: number, height = 40, gap = 8): ButtonPlacement[][] {
  const availableWidth = Math.max(0, width);
  const rows: MediaButton[][] = [[]];
  for (const button of buttons) {
    const buttonWidth = Math.min(button.width, availableWidth);
    const row = rows[rows.length - 1];
    const usedWidth = row.reduce((total, entry) => total + Math.min(entry.width, availableWidth), 0) + Math.max(0, row.length - 1) * gap;
    if (row.length && usedWidth + gap + buttonWidth > availableWidth) rows.push([]);
    rows[rows.length - 1].push(button);
  }
  return rows.map((row, rowIndex) => {
    let x = 0;
    return row.map((button) => {
      const placement = { button, x, y: rowIndex * (height + gap), width: Math.min(button.width, availableWidth) };
      x += placement.width + gap;
      return placement;
    });
  });
}

function drawButtonRows(
  context: CanvasRenderingContext2D,
  actions: CanvasAction[],
  buttons: readonly MediaButton[],
  x: number,
  width: number,
  top: number,
  bottom: number,
  height = 40,
  gap = 8,
): ButtonRowsLayout {
  const rows = layoutButtonRows(buttons, width, height, gap);
  const totalHeight = rows.length ? rows.length * height + (rows.length - 1) * gap : 0;
  const startY = Math.max(top, bottom - totalHeight);
  for (const row of rows) {
    for (const placement of row) {
      actions.push(drawButton(
        context,
        x + placement.x,
        startY + placement.y,
        placement.width,
        height,
        placement.button.label,
        placement.button.action,
        placement.button.active ?? false,
        placement.button.accent ?? '#75e7ff',
        placement.button.enabled ?? true,
      ));
    }
  }
  return { top: startY, bottom: startY + totalHeight };
}

export function clampPage(page: number, itemCount: number, pageSize: number): number {
  const size = Number.isFinite(pageSize) ? Math.max(1, Math.floor(pageSize)) : 1;
  const count = Math.ceil(Math.max(0, itemCount) / size);
  if (count <= 1) return 0;
  return Math.max(0, Math.min(count - 1, Number.isFinite(page) ? Math.floor(page) : 0));
}

export function wrapIndex(index: number, length: number): number {
  if (length <= 0) return -1;
  return ((index % length) + length) % length;
}

export function seekMedia(media: Pick<HTMLMediaElement, 'currentTime' | 'duration'>, seconds: number): void {
  if (!Number.isFinite(media.duration) || media.duration <= 0 || !Number.isFinite(seconds)) return;
  media.currentTime = Math.max(0, Math.min(media.duration, seconds));
}

const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5, 2] as const;

export function nextPlaybackRate(current: number): number {
  const index = PLAYBACK_RATES.indexOf(current as (typeof PLAYBACK_RATES)[number]);
  return PLAYBACK_RATES[(index + 1) % PLAYBACK_RATES.length];
}

function canImportMedia(context: ApplicationContext, kind: 'photos' | 'videos' | 'music'): boolean {
  if (!context.isVrActive()) return true;
  context.notify(`Exit VR to import ${kind}. The native file picker is unavailable in stereo VR; use Library outside VR.`);
  return false;
}

function finiteDuration(media: Pick<HTMLMediaElement, 'duration'>): number {
  return Number.isFinite(media.duration) && media.duration > 0 ? media.duration : 0;
}

function drawStateInArea(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  title: string,
  detail: string,
  accent = '#75e7ff',
): void {
  if (width <= 0 || height <= 0) return;
  context.save();
  context.beginPath();
  context.rect(x, y, width, height);
  context.clip();
  context.translate(x, y);
  drawEmptyState(context, width, height, title, detail, accent);
  context.restore();
}

const PHOTOS_STATE_VERSION = 1;
const MAX_PHOTO_IDS = 64;
const MAX_PHOTO_ID_LENGTH = 256;
const MAX_CACHED_PHOTOS = 20;
const PHOTO_THUMBNAIL_SIZE = 320;
const PHOTO_PREVIEW_SIZE = 1600;

interface PhotosSnapshot {
  schemaVersion: 1;
  photoIds: string[];
  selectedId: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function storedFileId(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim() || value.length > MAX_PHOTO_ID_LENGTH) return null;
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127) return null;
  }
  return value;
}

function restorePhotosSnapshot(value: unknown): PhotosSnapshot | null {
  if (!isRecord(value) || value.schemaVersion !== PHOTOS_STATE_VERSION) return null;
  const seen = new Set<string>();
  const photoIds = (Array.isArray(value.photoIds) ? value.photoIds.slice(0, MAX_PHOTO_IDS) : []).flatMap((entry): string[] => {
    const id = storedFileId(entry);
    if (!id || seen.has(id)) return [];
    seen.add(id);
    return [id];
  }).slice(0, MAX_PHOTO_IDS);
  const selectedId = storedFileId(value.selectedId);
  const limitedIds = photoIds.slice(0, MAX_PHOTO_IDS);
  if (selectedId && !limitedIds.includes(selectedId)) limitedIds.unshift(selectedId);
  return { schemaVersion: 1, photoIds: limitedIds.slice(0, MAX_PHOTO_IDS), selectedId };
}

function loadImage(url: string, maxDimension: number): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      if (Math.max(image.naturalWidth, image.naturalHeight) <= maxDimension) {
        resolve(image);
        return;
      }
      const scale = maxDimension / Math.max(image.naturalWidth, image.naturalHeight);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext('2d');
      if (!context) {
        reject(new Error('Could not prepare image preview.'));
        return;
      }
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const resized = new Image();
      resized.onload = () => resolve(resized);
      resized.onerror = () => reject(new Error('Could not decode resized image.'));
      resized.src = canvas.toDataURL('image/jpeg', 0.82);
    };
    image.onerror = () => reject(new Error('Could not decode image.'));
    image.src = url;
  });
}

interface PhotoItem {
  file: StoredFileMetadata;
  image: HTMLImageElement | null;
  quality: 'thumbnail' | 'preview' | null;
  state: 'idle' | 'loading' | 'ready' | 'error';
  request: number;
}

function fileMetadata(record: StoredFile | StoredFileMetadata): StoredFileMetadata {
  return { id: record.id, name: record.name, type: record.type, size: record.size, createdAt: record.createdAt };
}

export function createPhotosApp(context: ApplicationContext): ApplicationInstance {
  const photos: PhotoItem[] = [];
  const imageCache = new Map<string, HTMLImageElement>();
  const actions: CanvasAction[] = [];
  const thumbnails: Array<{ x: number; y: number; width: number; height: number; index: number }> = [];
  let selected: number | null = null;
  let page = 0;
  let pageSize = 12;
  let pageCount = 1;
  let loading = false;
  let error = '';
  let destroyed = false;
  let restoreVersion = 0;
  let libraryVersion = 0;

  const requestRender = (): void => {
    if (!destroyed) context.window.requestRender();
  };

  const sortPhotos = (): void => {
    photos.sort((a, b) => b.file.createdAt - a.file.createdAt || a.file.id.localeCompare(b.file.id));
  };

  const addRecord = (record: StoredFile | StoredFileMetadata): number | null => {
    if (destroyed || mediaKind(record.type) !== 'image') return null;
    const existing = photos.findIndex((photo) => photo.file.id === record.id);
    if (existing >= 0) return existing;
    const selectedId = selected === null ? null : photos[selected]?.file.id ?? null;
    photos.push({ file: fileMetadata(record), image: null, quality: null, state: 'idle', request: 0 });
    sortPhotos();
    if (selectedId !== null) selected = photos.findIndex((photo) => photo.file.id === selectedId);
    page = clampPage(page, photos.length, pageSize);
    requestRender();
    return photos.findIndex((photo) => photo.file.id === record.id);
  };

  const cacheImage = (photo: PhotoItem, image: HTMLImageElement, quality: 'thumbnail' | 'preview'): void => {
    imageCache.delete(photo.file.id);
    imageCache.set(photo.file.id, image);
    while (imageCache.size > MAX_CACHED_PHOTOS) {
      const oldestId = imageCache.keys().next().value as string | undefined;
      if (!oldestId) break;
      imageCache.delete(oldestId);
      const oldest = photos.find((candidate) => candidate.file.id === oldestId);
      if (oldest) {
        oldest.request += 1;
        oldest.image = null;
        oldest.quality = null;
        oldest.state = 'idle';
      }
    }
    photo.image = image;
    photo.quality = quality;
  };

  const pruneImages = (keep: ReadonlySet<string>): void => {
    for (const photo of photos) {
      if (photo.image && !keep.has(photo.file.id)) {
        imageCache.delete(photo.file.id);
        photo.request += 1;
        photo.image = null;
        photo.quality = null;
        photo.state = 'idle';
      }
    }
  };

  const loadPhoto = async (photo: PhotoItem, quality: 'thumbnail' | 'preview'): Promise<void> => {
    if (destroyed || (photo.state === 'ready' && photo.quality === quality)) return;
    const request = ++photo.request;
    photo.state = 'loading';
    requestRender();
    let url: string | null = null;
    try {
      const record = await storage.getFile(photo.file.id);
      if (destroyed || request !== photo.request || !photos.includes(photo)) return;
      if (!record) {
        photo.state = 'error';
        return;
      }
      url = URL.createObjectURL(record.blob);
      const image = await loadImage(url, quality === 'thumbnail' ? PHOTO_THUMBNAIL_SIZE : PHOTO_PREVIEW_SIZE);
      if (destroyed || request !== photo.request || !photos.includes(photo)) return;
      cacheImage(photo, image, quality);
      photo.state = 'ready';
    } catch {
      if (!destroyed && request === photo.request && photos.includes(photo)) photo.state = 'error';
    } finally {
      if (url) URL.revokeObjectURL(url);
      requestRender();
    }
  };

  const load = async (): Promise<void> => {
    const version = ++libraryVersion;
    loading = true;
    error = '';
    requestRender();
    try {
      const files = await storage.listFileMetadata();
      if (destroyed || version !== libraryVersion) return;
      const existing = new Set(photos.map((photo) => photo.file.id));
      photos.push(...files.filter((file) => mediaKind(file.type) === 'image' && !existing.has(file.id)).map((file) => ({
        file,
        image: null,
        quality: null,
        state: 'idle' as const,
        request: 0,
      })));
      sortPhotos();
    } catch (cause) {
      if (!destroyed && version === libraryVersion) error = cause instanceof Error ? cause.message : 'Could not load local photos.';
    } finally {
      if (!destroyed && version === libraryVersion) {
        loading = false;
        requestRender();
      }
    }
  };
  const initialLoad = load();

  const selectPhoto = (index: number): void => {
    if (!photos[index]) return;
    selected = index;
    page = Math.floor(index / pageSize);
    void loadPhoto(photos[index], 'preview');
    requestRender();
  };

  const deletePhoto = async (photo: PhotoItem): Promise<void> => {
    const removedEnvironment = await deleteEnvironmentFile(photo.file.id);
    if (destroyed || !photos.includes(photo)) return;
    if (removedEnvironment && context.getSettings().environment === removedEnvironment) context.setEnvironment('loft');
    const index = photos.indexOf(photo);
    const selectedId = selected === null ? null : photos[selected]?.file.id ?? null;
    photos.splice(index, 1);
    if (selectedId === photo.file.id) selected = photos.length ? Math.min(index, photos.length - 1) : null;
    else if (selectedId !== null) selected = photos.findIndex((candidate) => candidate.file.id === selectedId);
    page = clampPage(page, photos.length, pageSize);
    if (selected !== null && photos[selected]) void loadPhoto(photos[selected], 'preview');
    requestRender();
  };

  const applyRestoredPhotos = async (version: number, photoIds: string[], selectedId: string | null): Promise<void> => {
    await initialLoad;
    if (destroyed || version !== restoreVersion) return;
    const byId = new Map(photos.map((photo) => [photo.file.id, photo]));
    const ordered = photoIds.flatMap((id) => {
      const photo = byId.get(id);
      return photo ? [photo] : [];
    });
    photos.splice(0, photos.length, ...ordered, ...photos.filter((photo) => !photoIds.includes(photo.file.id)));
    selected = selectedId ? photos.findIndex((photo) => photo.file.id === selectedId) : null;
    if (selected === -1) selected = null;
    if (selected !== null) {
      page = Math.floor(selected / pageSize);
      void loadPhoto(photos[selected], 'preview');
    }
    requestRender();
  };

  return {
    render: (ctx, width, height) => {
      actions.length = 0;
      thumbnails.length = 0;
      const visiblePhotoIds = new Set<string>();
      const headerButtons: MediaButton[] = [{
        label: 'Import photos',
        width: 128,
        action: () => {
          if (!canImportMedia(context, 'photos')) return;
          void context.pickFiles('image/*', true).then(async (files) => {
            let imported = 0;
            for (const file of files) {
              try {
                addRecord(await storage.putFile(file));
                imported += 1;
              } catch (cause) {
                context.notify(cause instanceof Error ? cause.message : 'Could not import photo.');
              }
            }
            context.notify(`${imported} photo${imported === 1 ? '' : 's'} imported.`);
          }).catch((cause: unknown) => context.notify(cause instanceof Error ? cause.message : 'Could not import photos.'));
        },
      }];
      if (photos.length) headerButtons.push({
        label: selected === null ? 'Gallery' : 'Back',
        width: 104,
        action: () => { selected = null; requestRender(); },
        active: selected === null,
        enabled: selected !== null,
      });
      if (error) headerButtons.push({ label: 'Retry', width: 76, action: () => { void load(); } });
      const header = drawButtonRows(ctx, actions, headerButtons, 16, width - 32, 12, 12 + 40, 36, 8);
      const statusY = header.bottom + 17;
      const contentTop = statusY + 12;
      const footerButtons: MediaButton[] = selected !== null
        ? [
          { label: 'Previous', width: 100, action: () => selectPhoto(wrapIndex((selected ?? 0) - 1, photos.length)), enabled: photos.length > 1 },
          { label: 'Next', width: 100, action: () => selectPhoto(wrapIndex((selected ?? 0) + 1, photos.length)), enabled: photos.length > 1 },
          {
            label: 'Download photo',
            width: 132,
            enabled: Boolean(photos[selected ?? -1]),
            action: () => {
              const photo = photos[selected ?? -1];
              if (!photo) return;
              void storage.getFile(photo.file.id).then((record) => {
                if (record) downloadStoredFile(record);
              }).catch((cause: unknown) => context.notify(cause instanceof Error ? cause.message : 'Could not download photo.'));
            },
          },
          {
            label: 'Delete photo',
            width: 116,
            accent: '#ff8f9d',
            enabled: Boolean(photos[selected ?? -1]),
            action: () => {
              const photo = photos[selected ?? -1];
              if (!photo) return;
              void context.requestConfirm(`Delete ${photo.file.name} from this device?`).then((confirmed) => {
                if (confirmed) return deletePhoto(photo);
              }).catch((cause: unknown) => context.notify(cause instanceof Error ? cause.message : 'Could not delete photo.'));
            },
          },
        ]
        : photos.length
          ? [
            { label: 'Previous page', width: 124, action: () => { page = clampPage(page - 1, photos.length, pageSize); requestRender(); }, enabled: page > 0 },
            { label: 'Next page', width: 124, action: () => { page = clampPage(page + 1, photos.length, pageSize); requestRender(); }, enabled: page < pageCount - 1 },
          ]
          : [];
      const footerRows = layoutButtonRows(footerButtons, width - 32, 38, 8);
      const footerHeight = footerRows.length ? footerRows.length * 38 + (footerRows.length - 1) * 8 : 0;
      const footerTop = height - 16 - footerHeight;
      const contentBottom = Math.max(contentTop + 36, footerTop - 12);
      const contentHeight = Math.max(0, contentBottom - contentTop);
      if (selected === null && photos.length) {
        const columns = width >= 760 ? 4 : width >= 420 ? 3 : 2;
        const gap = 10;
        const cardHeight = Math.max(48, Math.min(148, (contentHeight - gap * 2) / 3));
        const rows = Math.max(1, Math.floor((contentHeight + gap) / (cardHeight + gap)));
        pageSize = Math.max(1, columns * rows);
        page = clampPage(page, photos.length, pageSize);
        pageCount = Math.max(1, Math.ceil(photos.length / pageSize));
      }
      ctx.fillStyle = '#9aacc4';
      ctx.font = '10px -apple-system, BlinkMacSystemFont, sans-serif';
      const status = loading
        ? 'Loading local photos…'
        : `${photos.length} local photo${photos.length === 1 ? '' : 's'}${selected === null && photos.length ? ` • Page ${page + 1}/${pageCount}` : ''}`;
      ctx.fillText(ellipsis(ctx, status, width - 32), 16, statusY);

      ctx.save();
      ctx.beginPath();
      ctx.rect(16, contentTop, width - 32, contentHeight);
      ctx.clip();
      if (!photos.length) {
        drawStateInArea(ctx, 16, contentTop, width - 32, contentHeight,
          loading ? 'Loading photo library' : error ? 'Photo library unavailable' : 'Private photo library',
          loading ? 'Reading images from this device…' : error || 'Import photos from Files. Nothing is uploaded.');
      } else if (selected !== null && photos[selected]) {
        const photo = photos[selected];
        visiblePhotoIds.add(photo.file.id);
        if (photo.state === 'idle' || photo.quality !== 'preview') void loadPhoto(photo, 'preview');
        fillRoundedRect(ctx, 16, contentTop, width - 32, contentHeight, 15, '#050c16');
        if (photo.image) drawImageCover(ctx, photo.image, 16, contentTop, width - 32, contentHeight);
        else drawStateInArea(ctx, 16, contentTop, width - 32, contentHeight,
          photo.state === 'error' ? 'Preview unavailable' : 'Loading photo',
          photo.state === 'error' ? 'This image could not be decoded. You can still download or delete it.' : 'Preparing a private preview…');
        if (contentHeight > 58) {
          ctx.fillStyle = 'rgba(3,9,17,.72)';
          fillRoundedRect(ctx, 28, contentTop + contentHeight - 36, width - 56, 25, 8, 'rgba(3,9,17,.72)');
          ctx.fillStyle = '#e8f2ff';
          ctx.font = '11px -apple-system, BlinkMacSystemFont, sans-serif';
          ctx.fillText(ellipsis(ctx, photo.file.name, width - 80), 38, contentTop + contentHeight - 19);
        }
      } else {
        const columns = width >= 760 ? 4 : width >= 420 ? 3 : 2;
        const gap = 10;
        const cardHeight = Math.max(48, Math.min(148, (contentHeight - gap * 2) / 3));
        const cardWidth = (width - 32 - gap * (columns - 1)) / columns;
        photos.slice(page * pageSize, (page + 1) * pageSize).forEach((photo, offset) => {
          const index = page * pageSize + offset;
          visiblePhotoIds.add(photo.file.id);
          const column = offset % columns;
          const row = Math.floor(offset / columns);
          const x = 16 + column * (cardWidth + gap);
          const y = contentTop + row * (cardHeight + gap);
          thumbnails.push({ x, y, width: cardWidth, height: cardHeight, index });
          if (photo.state === 'idle' || photo.quality !== 'thumbnail') void loadPhoto(photo, 'thumbnail');
          fillRoundedRect(ctx, x, y, cardWidth, cardHeight, 13, '#050c16');
          if (photo.image) drawImageCover(ctx, photo.image, x, y, cardWidth, cardHeight);
          else {
            ctx.fillStyle = '#9aacc4';
            ctx.font = '10px -apple-system, BlinkMacSystemFont, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(photo.state === 'error' ? 'Preview unavailable' : 'Loading…', x + cardWidth / 2, y + cardHeight / 2);
            ctx.textAlign = 'left';
          }
          if (cardHeight > 46) {
            ctx.fillStyle = 'rgba(3,9,17,.68)';
            fillRoundedRect(ctx, x + 7, y + cardHeight - 27, cardWidth - 14, 20, 6, 'rgba(3,9,17,.68)');
            ctx.fillStyle = '#e8f2ff';
            ctx.font = '9px -apple-system, BlinkMacSystemFont, sans-serif';
            ctx.fillText(ellipsis(ctx, photo.file.name, cardWidth - 28), x + 13, y + cardHeight - 13);
          }
        });
      }
      ctx.restore();
      pruneImages(visiblePhotoIds);
      if (selected === null && footerButtons.length === 2) {
        footerButtons[0].enabled = page > 0;
        footerButtons[1].enabled = page < pageCount - 1;
      }
      drawButtonRows(ctx, actions, footerButtons, 16, width - 32, 0, height - 16, 38, 8);
    },
    pointer: (x, y, event) => {
      if (!isTapEvent(event)) return false;
      if (actionAt(actions, x, y)) return true;
      if (selected !== null) return false;
      const thumbnail = thumbnails.find((candidate) => x >= candidate.x && x <= candidate.x + candidate.width && y >= candidate.y && y <= candidate.y + candidate.height);
      if (thumbnail) selectPhoto(thumbnail.index);
      return thumbnail !== undefined;
    },
    scroll: (deltaY) => {
      if (selected !== null || pageCount <= 1 || !deltaY) return false;
      page = clampPage(page + (deltaY > 0 ? 1 : -1), photos.length, pageSize);
      requestRender();
      return true;
    },
    openFile: (record: StoredFile | StoredFileMetadata) => {
      const index = addRecord(record);
      if (index !== null) selectPhoto(index);
    },
    serialize: (): PhotosSnapshot => {
      const selectedId = selected === null ? null : storedFileId(photos[selected]?.file.id) ?? null;
      const photoIds = photos.flatMap((photo) => {
        const id = storedFileId(photo.file.id);
        return id ? [id] : [];
      });
      if (selectedId && !photoIds.includes(selectedId)) photoIds.unshift(selectedId);
      return { schemaVersion: 1, photoIds, selectedId };
    },
    restore: (value: unknown) => {
      if (destroyed) return;
      const snapshot = restorePhotosSnapshot(value);
      if (!snapshot) return;
      restoreVersion += 1;
      void applyRestoredPhotos(restoreVersion, snapshot.photoIds, snapshot.selectedId);
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      restoreVersion += 1;
      libraryVersion += 1;
      imageCache.clear();
      photos.forEach((photo) => { photo.request += 1; });
      photos.length = 0;
    },
  };
}

export function createVideoApp(context: ApplicationContext): ApplicationInstance {
  const video = document.createElement('video');
  video.playsInline = true;
  video.preload = 'metadata';
  const actions: CanvasAction[] = [];
  const rows: Array<{ file: StoredFileMetadata; y: number; height: number }> = [];
  const library: StoredFileMetadata[] = [];
  let url: string | null = null;
  let fileId: string | null = null;
  let selectedIndex: number | null = null;
  let name = 'No video loaded';
  let view: 'library' | 'player' = 'player';
  let page = 0;
  let pageSize = 4;
  let pageCount = 1;
  let loading = false;
  let libraryError = '';
  let playbackError = '';
  let autoplayBlocked = false;
  let importing = false;
  let destroyed = false;
  let selectionVersion = 0;
  let libraryVersion = 0;
  let progressRect = { x: 0, y: 0, width: 0, height: 0 };

  const requestRender = (): void => {
    if (!destroyed) context.window.requestRender();
  };

  const addToLibrary = (record: StoredFile | StoredFileMetadata): number => {
    const existing = library.findIndex((file) => file.id === record.id);
    if (existing >= 0) return existing;
    const selectedId = selectedIndex === null ? null : library[selectedIndex]?.id ?? null;
    library.push(fileMetadata(record));
    library.sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
    if (selectedId !== null) selectedIndex = library.findIndex((file) => file.id === selectedId);
    page = clampPage(page, library.length, pageSize);
    return library.findIndex((file) => file.id === record.id);
  };

  const clearVideo = (): void => {
    selectionVersion += 1;
    video.pause();
    video.removeAttribute('src');
    video.load();
    if (url) URL.revokeObjectURL(url);
    url = null;
    fileId = null;
    selectedIndex = null;
    name = 'No video loaded';
    playbackError = '';
    autoplayBlocked = false;
  };

  const loadRecord = (metadata: StoredFile | StoredFileMetadata, autoplay = false): void => {
    if (destroyed || mediaKind(metadata.type) !== 'video') return;
    const version = ++selectionVersion;
    const index = addToLibrary(metadata);
    video.pause();
    video.removeAttribute('src');
    video.load();
    if (url) URL.revokeObjectURL(url);
    url = null;
    selectedIndex = index;
    fileId = metadata.id;
    name = metadata.name;
    view = 'player';
    requestRender();
    void storage.getFile(metadata.id).then((record) => {
      if (destroyed || version !== selectionVersion) return;
      if (!record) {
        playbackError = 'This video is no longer available on this device.';
        requestRender();
        return;
      }
      url = URL.createObjectURL(record.blob);
      video.src = url;
      requestRender();
      if (autoplay) play();
    }).catch((cause: unknown) => {
      if (destroyed || version !== selectionVersion) return;
      playbackError = cause instanceof Error ? cause.message : 'Could not load this video.';
      requestRender();
    });
  };

  const play = (): void => {
    if (!url || destroyed) return;
    const version = selectionVersion;
    void video.play().catch((cause: unknown) => {
      if (destroyed || version !== selectionVersion) return;
      if (cause instanceof DOMException && cause.name === 'NotAllowedError') {
        autoplayBlocked = true;
        requestRender();
        return;
      }
      playbackError = cause instanceof Error ? cause.message : 'Playback failed.';
      requestRender();
    });
  };

  const togglePlay = (): void => {
    if (!url) return;
    if (video.paused) play();
    else video.pause();
  };

  const stepVideo = (offset: number, autoplay = false): void => {
    if (!library.length) return;
    const index = selectedIndex === null ? (offset > 0 ? -1 : 0) : selectedIndex;
    const record = library[wrapIndex(index + offset, library.length)];
    if (record) loadRecord(record, autoplay);
  };

  const adjustVolume = (delta: number): void => {
    video.volume = Math.max(0, Math.min(1, video.volume + delta));
    if (video.volume > 0) video.muted = false;
    requestRender();
  };

  const onLoadedMetadata = (): void => {
    playbackError = '';
    autoplayBlocked = false;
    requestRender();
  };
  const onPlay = (): void => {
    autoplayBlocked = false;
    requestRender();
  };
  const onPause = (): void => requestRender();
  const onEnded = (): void => {
    if (library.length > 1) stepVideo(1, true);
  };
  const onError = (): void => {
    if (!url) return;
    playbackError = `Could not play ${name}. The file may be unsupported or damaged.`;
    requestRender();
  };
  video.addEventListener('loadedmetadata', onLoadedMetadata);
  video.addEventListener('play', onPlay);
  video.addEventListener('pause', onPause);
  video.addEventListener('ended', onEnded);
  video.addEventListener('error', onError);

  const refresh = async (): Promise<void> => {
    const version = ++libraryVersion;
    loading = true;
    libraryError = '';
    requestRender();
    try {
      const files = (await storage.listFileMetadata()).filter((file) => mediaKind(file.type) === 'video');
      if (destroyed || version !== libraryVersion) return;
      const selectedId = selectedIndex === null ? null : library[selectedIndex]?.id ?? null;
      library.splice(0, library.length, ...files, ...library.filter((file) => !files.some((candidate) => candidate.id === file.id)));
      library.sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
      selectedIndex = selectedId === null ? null : library.findIndex((file) => file.id === selectedId);
      if (selectedIndex === -1) selectedIndex = null;
      if (selectedIndex === null) view = library.length ? 'library' : 'player';
      page = clampPage(page, library.length, pageSize);
    } catch (cause) {
      if (!destroyed && version === libraryVersion) libraryError = cause instanceof Error ? cause.message : 'Could not load local videos.';
    } finally {
      if (!destroyed && version === libraryVersion) {
        loading = false;
        requestRender();
      }
    }
  };
  void refresh();

  const importVideo = async (): Promise<void> => {
    if (!canImportMedia(context, 'videos')) return;
    const version = ++selectionVersion;
    importing = true;
    requestRender();
    try {
      const [file] = await context.pickFiles('video/*', false);
      if (!file || destroyed) return;
      const record = await storage.putFile(file);
      if (destroyed) return;
      addToLibrary(record);
      if (version === selectionVersion) loadRecord(record, true);
    } catch (cause) {
      if (!destroyed) context.notify(cause instanceof Error ? cause.message : 'Could not import video.');
    } finally {
      if (!destroyed) {
        importing = false;
        requestRender();
      }
    }
  };

  const deleteVideo = async (metadata: StoredFileMetadata): Promise<void> => {
    const removedEnvironment = await deleteEnvironmentFile(metadata.id);
    if (destroyed) return;
    if (removedEnvironment && context.getSettings().environment === removedEnvironment) context.setEnvironment('loft');
    const index = library.findIndex((file) => file.id === metadata.id);
    if (index < 0) return;
    const wasCurrent = fileId === metadata.id;
    const wasPlaying = !video.paused;
    const selectedId = selectedIndex === null ? null : library[selectedIndex]?.id ?? null;
    library.splice(index, 1);
    if (wasCurrent) {
      clearVideo();
      if (library.length) {
        loadRecord(library[Math.min(index, library.length - 1)], wasPlaying);
      } else view = 'player';
    } else {
      selectedIndex = selectedId === null ? null : library.findIndex((file) => file.id === selectedId);
      if (selectedIndex === -1) selectedIndex = null;
    }
    page = clampPage(page, library.length, pageSize);
    requestRender();
  };

  return {
    update: () => {
      if (!video.paused) requestRender();
    },
    render: (ctx, width, height) => {
      actions.length = 0;
      rows.length = 0;
      progressRect = { x: 0, y: 0, width: 0, height: 0 };
      const headerButtons: MediaButton[] = [{
        label: importing ? 'Importing…' : 'Import video',
        width: 122,
        enabled: !importing,
        action: () => { void importVideo(); },
      }];
      if (libraryError) headerButtons.push({ label: 'Retry', width: 76, action: () => { void refresh(); } });
      headerButtons.push({
        label: view === 'library' ? 'Player' : 'Library',
        width: 96,
        active: view === 'library',
        action: () => {
          view = view === 'library' ? 'player' : 'library';
          requestRender();
        },
      });
      const header = drawButtonRows(ctx, actions, headerButtons, 16, width - 32, 12, 52, 40, 8);
      const statusY = header.bottom + 17;
      const contentTop = statusY + 12;

      if (view === 'player') {
        ctx.fillStyle = '#9aacc4';
        ctx.font = '10px -apple-system, BlinkMacSystemFont, sans-serif';
        const status = loading ? 'Loading local videos…' : `${library.length} local video${library.length === 1 ? '' : 's'}`;
        ctx.fillText(ellipsis(ctx, status, width - 32), 16, statusY);
        const duration = finiteDuration(video);
        const canSeek = Boolean(url) && duration > 0;
        const controls: MediaButton[] = [
          { label: 'Previous', width: 84, enabled: library.length > 1 && Boolean(url), action: () => stepVideo(-1) },
          { label: video.paused ? 'Play' : 'Pause', width: 96, active: !video.paused, enabled: Boolean(url), action: togglePlay },
          { label: 'Next', width: 84, enabled: library.length > 1 && Boolean(url), action: () => stepVideo(1) },
          { label: video.muted ? 'Unmute' : 'Mute', width: 96, active: video.muted, enabled: Boolean(url), action: () => { video.muted = !video.muted; requestRender(); } },
          { label: `${video.playbackRate}×`, width: 72, enabled: Boolean(url), action: () => { video.playbackRate = nextPlaybackRate(video.playbackRate); requestRender(); } },
          { label: '−10s', width: 76, enabled: canSeek, action: () => { seekMedia(video, video.currentTime - 10); requestRender(); } },
          { label: '+10s', width: 76, enabled: canSeek, action: () => { seekMedia(video, video.currentTime + 10); requestRender(); } },
          { label: 'Vol −', width: 76, enabled: Boolean(url), action: () => adjustVolume(-0.1) },
          { label: 'Vol +', width: 76, enabled: Boolean(url), action: () => adjustVolume(0.1) },
          ...(fileId ? [{
            label: 'Delete',
            width: 88,
            accent: '#ff8f9d',
            action: () => {
              const record = library.find((file) => file.id === fileId);
              if (!record) return;
              void context.requestConfirm(`Delete ${record.name} from this device?`).then((confirmed) => {
                if (confirmed) return deleteVideo(record);
              }).catch((cause: unknown) => context.notify(cause instanceof Error ? cause.message : 'Could not delete video.'));
            },
          }] : []),
        ];
        const footer = drawButtonRows(ctx, actions, controls, 16, width - 32, 0, height - 16, 40, 8);
        const contentBottom = Math.max(contentTop + 36, footer.top - 12);
        const contentHeight = Math.max(0, contentBottom - contentTop);
        const compact = contentHeight < 132;
        const previewHeight = compact ? 0 : Math.max(48, Math.min(300, contentHeight - 66, contentHeight * 0.72));
        if (previewHeight > 0) {
          fillRoundedRect(ctx, 16, contentTop, width - 32, previewHeight, 16, '#050c16');
          if (url) {
            if (playbackError || autoplayBlocked) {
              drawStateInArea(ctx, 16, contentTop, width - 32, previewHeight,
                playbackError ? 'Video unavailable' : 'Playback needs a gesture',
                playbackError || 'Press Play to allow local video playback.', '#ffb3bc');
            } else if (video.readyState < 1) {
              drawStateInArea(ctx, 16, contentTop, width - 32, previewHeight, 'Loading video', 'Reading this local video…');
            } else drawVideoCover(ctx, video, 16, contentTop, width - 32, previewHeight);
          } else {
            drawStateInArea(ctx, 16, contentTop, width - 32, previewHeight,
              loading ? 'Loading video library' : libraryError ? 'Video library unavailable' : library.length ? 'Local video player' : 'No local videos',
              loading ? 'Reading IndexedDB media…' : libraryError || 'Import a video or choose one from Library. Playback stays on this device.');
          }
        }
        const infoY = contentTop + (previewHeight ? previewHeight + 22 : 18);
        const displayName = playbackError ? 'Video unavailable' : !url
          ? loading ? 'Loading video library' : libraryError ? 'Video library unavailable' : 'No local videos'
          : name;
        ctx.fillStyle = '#e8f2ff';
        ctx.font = '600 12px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillText(ellipsis(ctx, displayName, Math.max(0, width - 190)), 20, infoY, Math.max(0, width - 190));
        if (compact && playbackError) {
          ctx.fillStyle = '#ffb3bc';
          ctx.font = '10px -apple-system, BlinkMacSystemFont, sans-serif';
          ctx.fillText(ellipsis(ctx, playbackError, width - 40), 20, infoY + 14);
        }
        ctx.fillStyle = '#9aacc4';
        ctx.font = '10px -apple-system, BlinkMacSystemFont, sans-serif';
        const timeLabel = `${formatTime(video.currentTime)} / ${formatTime(duration)} • ${Math.round(video.volume * 100)}%${video.muted ? ' muted' : ''}`;
        ctx.textAlign = 'right';
        ctx.fillText(timeLabel, width - 20, infoY);
        ctx.textAlign = 'left';
        if (contentHeight > 48) {
          const progressY = infoY + (compact && playbackError ? 30 : 16);
          progressRect = { x: 20, y: progressY, width: Math.max(0, width - 40), height: 10 };
          fillRoundedRect(ctx, progressRect.x, progressRect.y, progressRect.width, 8, 4, 'rgba(255,255,255,.1)');
          if (canSeek && video.currentTime > 0) {
            fillRoundedRect(ctx, progressRect.x, progressRect.y, progressRect.width * (video.currentTime / duration), 8, 4, '#75e7ff');
          }
        }
        return;
      }

      const footerButtons: MediaButton[] = library.length
        ? [
          { label: 'Previous page', width: 124, enabled: page > 0, action: () => { page = clampPage(page - 1, library.length, pageSize); requestRender(); } },
          { label: 'Next page', width: 124, enabled: page < pageCount - 1, action: () => { page = clampPage(page + 1, library.length, pageSize); requestRender(); } },
        ]
        : [];
      const footerRows = layoutButtonRows(footerButtons, width - 32, 38, 8);
      const footerHeight = footerRows.length ? footerRows.length * 38 + (footerRows.length - 1) * 8 : 0;
      const footerTop = height - 16 - footerHeight;
      const contentBottom = Math.max(contentTop + 48, footerTop - 12);
      const contentHeight = Math.max(0, contentBottom - contentTop);
      if (library.length) {
        pageSize = Math.max(1, Math.min(6, Math.floor(contentHeight / 64)));
        page = clampPage(page, library.length, pageSize);
        pageCount = Math.max(1, Math.ceil(library.length / pageSize));
      }
      ctx.fillStyle = '#9aacc4';
      ctx.font = '10px -apple-system, BlinkMacSystemFont, sans-serif';
      const status = loading
        ? 'Loading local videos…'
        : `${library.length} local video${library.length === 1 ? '' : 's'}${library.length ? ` • Page ${page + 1}/${pageCount}` : ''}`;
      ctx.fillText(ellipsis(ctx, status, width - 32), 16, statusY);
      ctx.save();
      ctx.beginPath();
      ctx.rect(16, contentTop, width - 32, contentHeight);
      ctx.clip();
      if (!library.length) {
        drawStateInArea(ctx, 16, contentTop, width - 32, contentHeight,
          loading ? 'Loading video library' : libraryError ? 'Video library unavailable' : 'No local videos',
          loading ? 'Reading IndexedDB media…' : libraryError || 'Import a video from Files. Nothing is uploaded.');
      } else {
        const rowHeight = Math.min(72, contentHeight / pageSize);
        library.slice(page * pageSize, (page + 1) * pageSize).forEach((file, offset) => {
          const y = contentTop + offset * rowHeight;
          const active = file.id === fileId;
          rows.push({ file, y, height: rowHeight });
          fillRoundedRect(ctx, 20, y + 3, width - 40, rowHeight - 6, 13, active ? 'rgba(117,231,255,.12)' : 'rgba(255,255,255,.045)');
          ctx.fillStyle = active ? '#75e7ff' : '#ff9db0';
          ctx.font = '600 24px -apple-system, BlinkMacSystemFont, sans-serif';
          ctx.fillText('▶', 36, y + rowHeight / 2 + 7);
          ctx.fillStyle = '#eef4fb';
          ctx.font = '600 13px -apple-system, BlinkMacSystemFont, sans-serif';
          ctx.fillText(ellipsis(ctx, file.name, Math.max(40, width - 250)), 76, y + rowHeight / 2 - 4, Math.max(40, width - 250));
          ctx.fillStyle = '#9aacc4';
          ctx.font = '10px -apple-system, BlinkMacSystemFont, sans-serif';
          ctx.fillText(`${formatBytes(file.size)} • ${new Date(file.createdAt).toLocaleDateString()}`, 76, y + rowHeight / 2 + 15, Math.max(40, width - 250));
          actions.push(drawButton(ctx, width - 146, y + (rowHeight - 36) / 2, 112, 36, active ? 'Loaded' : 'Play', () => loadRecord(file), active, '#75e7ff', !active));
        });
      }
      ctx.restore();
      if (footerButtons.length === 2) {
        footerButtons[0].enabled = page > 0;
        footerButtons[1].enabled = page < pageCount - 1;
      }
      drawButtonRows(ctx, actions, footerButtons, 16, width - 32, 0, height - 16, 38, 8);
    },
    pointer: (x, y, event) => {
      if (!isTapEvent(event)) return false;
      if (actionAt(actions, x, y)) return true;
      if (url && finiteDuration(video)
        && x >= progressRect.x && x <= progressRect.x + progressRect.width
        && y >= progressRect.y && y <= progressRect.y + progressRect.height) {
        const ratio = progressRect.width > 0 ? (x - progressRect.x) / progressRect.width : 0;
        seekMedia(video, ratio * video.duration);
        requestRender();
        return true;
      }
      const row = rows.find((candidate) => y >= candidate.y && y <= candidate.y + candidate.height);
      if (row) loadRecord(row.file);
      return row !== undefined;
    },
    scroll: (deltaY) => {
      if (view !== 'library' || pageCount <= 1 || !deltaY) return false;
      page = clampPage(page + (deltaY > 0 ? 1 : -1), library.length, pageSize);
      requestRender();
      return true;
    },
    openFile: (record: StoredFile | StoredFileMetadata) => {
      if (mediaKind(record.type) === 'video') loadRecord(record);
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      selectionVersion += 1;
      libraryVersion += 1;
      video.pause();
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('ended', onEnded);
      video.removeEventListener('error', onError);
      video.removeAttribute('src');
      video.load();
      if (url) URL.revokeObjectURL(url);
      url = null;
      library.length = 0;
    },
  };
}

const CHILL_TRACKS = [
  {
    name: 'Morning',
    artist: 'Kevin MacLeod',
    url: `${import.meta.env.BASE_URL}music/Morning.mp3`,
    source: 'https://incompetech.com/music/royalty-free/index.html?isrc=USUAN2300003',
  },
  {
    name: 'Evening',
    artist: 'Kevin MacLeod',
    url: `${import.meta.env.BASE_URL}music/Evening.mp3`,
    source: 'https://incompetech.com/music/royalty-free/index.html?isrc=USUAN2300002',
  },
  {
    name: 'Late Night Radio',
    artist: 'Kevin MacLeod',
    url: `${import.meta.env.BASE_URL}music/Late-Night-Radio.mp3`,
    source: 'https://incompetech.com/music/royalty-free/index.html?isrc=USUAN2100003',
  },
] as const;

interface MusicTrack {
  id: string;
  name: string;
  artist: string;
  url: string;
  source: string | null;
  file: StoredFileMetadata | null;
}

const BUNDLED_MUSIC: MusicTrack[] = CHILL_TRACKS.map((track) => ({
  id: `bundled:${track.url}`,
  name: track.name,
  artist: track.artist,
  url: track.url,
  source: track.source,
  file: null,
}));

export function buildMusicPlaylist(files: readonly StoredFileMetadata[]): MusicTrack[] {
  const imported = files
    .filter((file) => mediaKind(file.type) === 'audio')
    .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
    .map((file): MusicTrack => ({
      id: `file:${file.id}`,
      name: file.name,
      artist: 'Local import',
      url: '',
      source: null,
      file: fileMetadata(file),
    }));
  return [...BUNDLED_MUSIC, ...imported];
}

const MUSIC_CREDITS = [
  'Music: “Morning”, “Evening”, and “Late Night Radio” by Kevin MacLeod (incompetech.com).',
  '',
  ...CHILL_TRACKS.map((track) => `${track.name}: ${track.source}`),
  '',
  'Licensed under Creative Commons Attribution 4.0 International:',
  'https://creativecommons.org/licenses/by/4.0/',
  '',
  'No changes made.',
].join('\n');

export function createMusicApp(context: ApplicationContext): ApplicationInstance {
  const audio = new Audio();
  // No src until the user presses play: iOS starts downloading a preloaded file the moment it is
  // set, which cost several megabytes on every launch of the music app. `load()` is called by the
  // play path below, so pressing play is what fetches the track.
  audio.preload = 'none';
  audio.volume = 0.8;
  const actions: CanvasAction[] = [];
  let playlist = [...BUNDLED_MUSIC];
  let trackIndex = 0;
  let url: string | null = null;
  let userPaused = false;
  let autoplayBlocked = false;
  let playbackError = '';
  let playPending = false;
  let loading = false;
  let localError = '';
  let importing = false;
  let destroyed = false;
  let selectionVersion = 0;
  let libraryVersion = 0;
  let sourceReady = true;
  let progressRect = { x: 0, y: 0, width: 0, height: 0 };

  const currentTrack = (): MusicTrack | undefined => playlist[trackIndex];

  const requestRender = (): void => {
    if (!destroyed) context.window.requestRender();
  };

  const play = (): void => {
    // Nothing is preloaded any more: the first press of Play is what fetches the track.
    if (!audio.src) loadTrack(trackIndex, true);
    if (!audio.src || !sourceReady || destroyed || !audio.paused || playPending) return;
    userPaused = false;
    playPending = true;
    const version = selectionVersion;
    void audio.play().then(() => {
      if (destroyed || version !== selectionVersion) return;
      autoplayBlocked = false;
      playbackError = '';
      requestRender();
    }).catch((cause: unknown) => {
      if (destroyed || version !== selectionVersion) return;
      if (cause instanceof DOMException && cause.name === 'NotAllowedError') {
        autoplayBlocked = true;
        return;
      }
      playbackError = cause instanceof Error ? cause.message : 'Playback failed.';
      context.notify(playbackError);
    }).finally(() => {
      if (!destroyed && version === selectionVersion) {
        playPending = false;
        requestRender();
      }
    });
  };

  function loadTrack(index: number, autoplay: boolean): void {
    if (!playlist.length || destroyed) return;
    const wasPlaying = !audio.paused;
    const version = ++selectionVersion;
    playPending = false;
    sourceReady = false;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    if (url) URL.revokeObjectURL(url);
    url = null;
    trackIndex = wrapIndex(index, playlist.length);
    const track = playlist[trackIndex];
    playbackError = '';
    autoplayBlocked = false;
    requestRender();
    void (async () => {
      try {
        if (track.file) {
          const record = await storage.getFile(track.file.id);
          if (destroyed || version !== selectionVersion) return;
          if (!record) {
            playbackError = 'This track is no longer available on this device.';
            requestRender();
            return;
          }
          url = URL.createObjectURL(record.blob);
          audio.src = url;
        } else audio.src = track.url;
        if (destroyed || version !== selectionVersion) return;
        sourceReady = true;
        requestRender();
        if (autoplay || wasPlaying) play();
      } catch (cause) {
        if (destroyed || version !== selectionVersion) return;
        playbackError = cause instanceof Error ? cause.message : 'Could not load this track.';
        requestRender();
      }
    })();
  }

  const onEnded = (): void => loadTrack(trackIndex + 1, true);
  const onPlay = (): void => requestRender();
  const onPause = (): void => requestRender();
  const onError = (): void => {
    if (!sourceReady || !currentTrack()) return;
    playbackError = `Could not play ${currentTrack()?.name}. Try another track or remove a damaged local file.`;
    requestRender();
  };
  audio.addEventListener('ended', onEnded);
  audio.addEventListener('play', onPlay);
  audio.addEventListener('pause', onPause);
  audio.addEventListener('error', onError);

  const refreshImported = async (): Promise<void> => {
    const version = ++libraryVersion;
    loading = true;
    localError = '';
    requestRender();
    try {
      const files = (await storage.listFileMetadata()).filter((file) => mediaKind(file.type) === 'audio');
      if (destroyed || version !== libraryVersion) return;
      const byId = new Map(files.map((file) => [file.id, file]));
      for (const track of playlist) {
        if (track.file && !byId.has(track.file.id)) byId.set(track.file.id, track.file);
      }
      const selectedId = currentTrack()?.id ?? null;
      playlist = buildMusicPlaylist([...byId.values()]);
      trackIndex = Math.max(0, playlist.findIndex((track) => track.id === selectedId));
      if (currentTrack()?.id !== selectedId && selectedId?.startsWith('file:')) loadTrack(0, false);
    } catch (cause) {
      if (!destroyed && version === libraryVersion) localError = cause instanceof Error ? cause.message : 'Local audio is unavailable.';
    } finally {
      if (!destroyed && version === libraryVersion) {
        loading = false;
        requestRender();
      }
    }
  };
  void refreshImported();

  const importMusic = async (): Promise<void> => {
    if (!canImportMedia(context, 'music')) return;
    const version = ++selectionVersion;
    importing = true;
    requestRender();
    try {
      const [file] = await context.pickFiles('audio/*', false);
      if (!file || destroyed) return;
      const record = await storage.putFile(file);
      if (destroyed) return;
      playlist = buildMusicPlaylist([...playlist.flatMap((track) => track.file ? [track.file] : []), record]);
      const index = playlist.findIndex((track) => track.file?.id === record.id);
      if (version === selectionVersion) loadTrack(index, true);
      else requestRender();
    } catch (cause) {
      if (!destroyed) context.notify(cause instanceof Error ? cause.message : 'Could not import music.');
    } finally {
      if (!destroyed) {
        importing = false;
        requestRender();
      }
    }
  };

  const deleteTrack = async (track: MusicTrack): Promise<void> => {
    if (!track.file) return;
    await storage.deleteFile(track.file.id);
    if (destroyed) return;
    const index = playlist.findIndex((candidate) => candidate.id === track.id);
    if (index < 0) return;
    const wasCurrent = currentTrack() === track;
    const wasPlaying = !audio.paused;
    playlist.splice(index, 1);
    if (wasCurrent) {
      if (url) URL.revokeObjectURL(url);
      url = null;
      trackIndex = wrapIndex(index, playlist.length);
      loadTrack(trackIndex, wasPlaying);
    } else if (trackIndex > index) trackIndex -= 1;
    requestRender();
  };

  const wideControls = (ctx: CanvasRenderingContext2D, width: number, height: number): void => {
    const y = height - 58;
    actions.push(drawButton(ctx, 16, y, 112, 40, importing ? 'Importing…' : 'Import music', () => { void importMusic(); }, false, '#75e7ff', !importing));
    actions.push(drawButton(ctx, 140, y, 88, 40, audio.paused ? 'Play' : 'Pause', () => {
      if (audio.paused) play();
      else {
        userPaused = true;
        audio.pause();
      }
    }, !audio.paused));
    actions.push(drawButton(ctx, 240, y, 40, 40, '‹', () => loadTrack(trackIndex - 1, !audio.paused)));
    actions.push(drawButton(ctx, 288, y, 40, 40, '›', () => loadTrack(trackIndex + 1, !audio.paused)));
    actions.push(drawButton(ctx, 340, y, 70, 40, '−10s', () => { seekMedia(audio, audio.currentTime - 10); requestRender(); }, false, '#75e7ff', finiteDuration(audio) > 0));
    actions.push(drawButton(ctx, 418, y, 70, 40, '+10s', () => { seekMedia(audio, audio.currentTime + 10); requestRender(); }, false, '#75e7ff', finiteDuration(audio) > 0));
    actions.push(drawButton(ctx, width - 202, y, 90, 40, 'Credits', () => {
      void context.requestText({ title: 'Music credits', value: MUSIC_CREDITS, submitLabel: 'Done', mode: 'information' })
        .catch((cause: unknown) => context.notify(cause instanceof Error ? cause.message : 'Music credits are unavailable.'));
    }));
    if (currentTrack()?.file) actions.push(drawButton(ctx, width - 104, y, 88, 40, 'Delete', () => {
      const track = currentTrack();
      if (!track?.file) return;
      void context.requestConfirm(`Delete ${track.name} from this device?`).then((confirmed) => {
        if (confirmed) return deleteTrack(track);
      }).catch((cause: unknown) => context.notify(cause instanceof Error ? cause.message : 'Could not delete music.'));
    }, false, '#ff8f9d'));
    drawButtonRows(ctx, actions, [
      { label: audio.muted ? 'Unmute' : 'Mute', width: 96, active: audio.muted, action: () => { audio.muted = !audio.muted; requestRender(); } },
      { label: 'Vol −', width: 88, action: () => { audio.volume = Math.max(0, audio.volume - 0.1); if (audio.volume > 0) audio.muted = false; requestRender(); } },
      { label: 'Vol +', width: 88, action: () => { audio.volume = Math.min(1, audio.volume + 0.1); audio.muted = false; requestRender(); } },
    ], 16, width - 32, height - 106, height - 106, 40, 8);
  };

  const narrowControls = (ctx: CanvasRenderingContext2D, width: number, height: number): ButtonRowsLayout => {
    const buttons: MediaButton[] = [
      { label: importing ? 'Importing…' : 'Import music', width: 112, enabled: !importing, action: () => { void importMusic(); } },
      { label: audio.paused ? 'Play' : 'Pause', width: 88, active: !audio.paused, action: () => { if (audio.paused) play(); else { userPaused = true; audio.pause(); } } },
      { label: '‹', width: 40, action: () => loadTrack(trackIndex - 1, !audio.paused) },
      { label: '›', width: 40, action: () => loadTrack(trackIndex + 1, !audio.paused) },
      { label: '−10s', width: 70, enabled: finiteDuration(audio) > 0, action: () => { seekMedia(audio, audio.currentTime - 10); requestRender(); } },
      { label: '+10s', width: 70, enabled: finiteDuration(audio) > 0, action: () => { seekMedia(audio, audio.currentTime + 10); requestRender(); } },
      { label: audio.muted ? 'Unmute' : 'Mute', width: 96, active: audio.muted, action: () => { audio.muted = !audio.muted; requestRender(); } },
      { label: 'Vol −', width: 80, action: () => { audio.volume = Math.max(0, audio.volume - 0.1); if (audio.volume > 0) audio.muted = false; requestRender(); } },
      { label: 'Vol +', width: 80, action: () => { audio.volume = Math.min(1, audio.volume + 0.1); audio.muted = false; requestRender(); } },
      {
        label: 'Credits',
        width: 90,
        action: () => {
          void context.requestText({ title: 'Music credits', value: MUSIC_CREDITS, submitLabel: 'Done', mode: 'information' })
            .catch((cause: unknown) => context.notify(cause instanceof Error ? cause.message : 'Music credits are unavailable.'));
        },
      },
      ...(currentTrack()?.file ? [{
        label: 'Delete',
        width: 88,
        accent: '#ff8f9d',
        action: () => {
          const track = currentTrack();
          if (!track?.file) return;
          void context.requestConfirm(`Delete ${track.name} from this device?`).then((confirmed) => {
            if (confirmed) return deleteTrack(track);
          }).catch((cause: unknown) => context.notify(cause instanceof Error ? cause.message : 'Could not delete music.'));
        },
      }] : []),
    ];
    return drawButtonRows(ctx, actions, buttons, 16, width - 32, 0, height - 16, 40, 8);
  };

  return {
    activate: () => { if (!userPaused && !autoplayBlocked) play(); },
    resume: () => { if (!userPaused && !autoplayBlocked) play(); },
    suspend: () => audio.pause(),
    update: () => {
      if (!audio.paused) requestRender();
    },
    render: (ctx, width, height) => {
      actions.length = 0;
      progressRect = { x: 0, y: 0, width: 0, height: 0 };
      const wide = width >= 700;
      const footer = wide ? { top: height - 122, bottom: height - 16 } : narrowControls(ctx, width, height);
      if (wide) wideControls(ctx, width, height);
      const contentBottom = Math.max(150, footer.top - 12);
      const artSize = wide
        ? Math.max(72, Math.min(height - 150, width * 0.36, 260))
        : Math.max(36, Math.min(width * 0.42, 220, contentBottom - 126));
      const artX = wide ? 34 : (width - artSize) / 2;
      const artY = wide ? 28 : 12;
      const gradient = ctx.createLinearGradient(artX, artY, artX + artSize, artY + artSize);
      gradient.addColorStop(0, '#214c70');
      gradient.addColorStop(0.5, '#534a91');
      gradient.addColorStop(1, '#123047');
      fillRoundedRect(ctx, artX, artY, artSize, artSize, 24, gradient);
      ctx.save();
      roundedRect(ctx, artX, artY, artSize, artSize, 24);
      ctx.clip();
      for (let index = 0; index < 6; index += 1) {
        ctx.beginPath();
        ctx.arc(artX + artSize / 2, artY + artSize / 2, artSize * (0.12 + index * 0.075), 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(180,230,255,${0.22 - index * 0.025})`;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.restore();
      const infoX = wide ? artX + artSize + 38 : 24;
      const infoY = wide ? 44 : artY + artSize + 22;
      const track = currentTrack();
      const imported = Boolean(track?.file);
      const localCount = playlist.length - BUNDLED_MUSIC.length;
      ctx.fillStyle = '#f4f8ff';
      ctx.font = '600 20px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText(ellipsis(ctx, track?.name ?? 'No track loaded', Math.max(0, width - infoX - 24)), infoX, infoY, Math.max(0, width - infoX - 24));
      ctx.fillStyle = '#9aacc4';
      ctx.font = '11px -apple-system, BlinkMacSystemFont, sans-serif';
      const detail = imported
        ? `Local audio • ${trackIndex + 1}/${playlist.length} • private playback`
        : `Bundled chill • ${trackIndex + 1}/${BUNDLED_MUSIC.length}${loading ? ' • loading local audio' : localCount ? ` • ${localCount} local` : ''}${autoplayBlocked ? ' • press Play' : ''}`;
      const statusDetail = autoplayBlocked ? 'Autoplay blocked • press Play' : localError ? `${detail} • local library unavailable` : detail;
      ctx.fillText(ellipsis(ctx, playbackError || statusDetail, Math.max(0, width - infoX - 24)), infoX, infoY + 25);
      ctx.fillStyle = 'rgba(220,231,247,.62)';
      ctx.font = '10px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText(ellipsis(ctx, imported ? 'Imported from this device' : 'Kevin MacLeod • CC BY 4.0 • incompetech.com', Math.max(0, width - infoX - 24)), infoX, infoY + 44);
      const progressY = infoY + 72;
      const progressWidth = Math.max(0, width - infoX - 24);
      progressRect = { x: infoX, y: progressY - 6, width: progressWidth, height: 18 };
      fillRoundedRect(ctx, infoX, progressY, progressWidth, 5, 3, 'rgba(255,255,255,.1)');
      const duration = finiteDuration(audio);
      const progress = duration ? audio.currentTime / duration : 0;
      if (progress > 0) fillRoundedRect(ctx, infoX, progressY, progressWidth * progress, 5, 3, '#75e7ff');
      ctx.fillStyle = '#9aacc4';
      ctx.font = '10px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText(ellipsis(ctx, `${formatTime(audio.currentTime)} / ${formatTime(duration)} • ${Math.round(audio.volume * 100)}%${audio.muted ? ' muted' : ''}`, progressWidth), infoX, progressY + 22);
    },
    pointer: (x, y, event) => {
      if (!isTapEvent(event)) return false;
      if (actionAt(actions, x, y)) return true;
      if (finiteDuration(audio)
        && x >= progressRect.x && x <= progressRect.x + progressRect.width
        && y >= progressRect.y && y <= progressRect.y + progressRect.height) {
        const ratio = progressRect.width > 0 ? (x - progressRect.x) / progressRect.width : 0;
        seekMedia(audio, ratio * audio.duration);
        requestRender();
        return true;
      }
      return false;
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      selectionVersion += 1;
      libraryVersion += 1;
      audio.pause();
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('error', onError);
      audio.removeAttribute('src');
      audio.load();
      if (url) URL.revokeObjectURL(url);
      url = null;
      playlist = [];
    },
  };
}
