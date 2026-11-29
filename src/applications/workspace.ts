import { ai, AIError, appendBoundedChatMessage, DEFAULT_AI_MODEL, MAX_AI_MESSAGE_LENGTH, type ChatMessage } from '../core/ai';
import { deleteEnvironmentFile } from '../core/environments';
import { downloadStoredFile } from '../core/files';
import { storage } from '../core/storage';
import type { ApplicationContext, ApplicationInstance, StoredFileMetadata } from '../types';
import { drawEmptyState, ellipsis, fillRoundedRect, WINDOW_CHROME_HEIGHT } from '../spatial/canvasUi';
import { actionAt, drawButton, formatBytes, isTapEvent, type CanvasAction } from './ui';

const LIBRARY_ROW_GAP = 10;
const LIBRARY_ROW_START = 8;
const LIBRARY_CONTENT_PADDING = 12;

interface ButtonLayout {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface LibraryRow {
  file: StoredFileMetadata;
  y: number;
  height: number;
}

export function isLibraryMedia(file: Pick<StoredFileMetadata, 'type'>): boolean {
  return file.type.startsWith('image/') || file.type.startsWith('video/');
}

export function filterLibraryFiles(files: readonly StoredFileMetadata[]): StoredFileMetadata[] {
  return files.filter(isLibraryMedia);
}

export function libraryControlLayout(width: number): {
  compact: boolean;
  headerHeight: number;
  contentTop: number;
  statusY: number;
  detailY: number | null;
  statusWidth: number;
  refresh: ButtonLayout;
  importButton: ButtonLayout;
} {
  if (width < 480) {
    const gap = 8;
    const buttonWidth = (width - 32 - gap) / 2;
    return {
      compact: true,
      headerHeight: 116,
      contentTop: 124,
      statusY: 34,
      detailY: 51,
      statusWidth: width - 60,
      refresh: { x: 16, y: 68, width: buttonWidth, height: 32 },
      importButton: { x: 16 + buttonWidth + gap, y: 68, width: buttonWidth, height: 32 },
    };
  }
  const importWidth = 82;
  const refreshWidth = 74;
  const importButton = { x: width - 16 - importWidth, y: 23, width: importWidth, height: 33 };
  const refresh = { x: importButton.x - 8 - refreshWidth, y: 23, width: refreshWidth, height: 33 };
  return {
    compact: false,
    headerHeight: 80,
    contentTop: 88,
    statusY: 43,
    detailY: null,
    statusWidth: refresh.x - 42,
    refresh,
    importButton,
  };
}

export function libraryRowLayout(width: number): {
  compact: boolean;
  height: number;
  textX: number;
  textWidth: number;
  actions: { open: ButtonLayout; download: ButtonLayout; delete: ButtonLayout };
} {
  if (width < 660) {
    const gap = 8;
    const buttonWidth = (width - 64 - gap * 2) / 3;
    return {
      compact: true,
      height: 128,
      textX: 88,
      textWidth: Math.max(1, width - 108),
      actions: {
        open: { x: 32, y: 86, width: buttonWidth, height: 34 },
        download: { x: 32 + buttonWidth + gap, y: 86, width: buttonWidth, height: 34 },
        delete: { x: 32 + (buttonWidth + gap) * 2, y: 86, width: buttonWidth, height: 34 },
      },
    };
  }
  const deleteButton = { x: width - 20 - 76, y: 27, width: 76, height: 38 };
  const download = { x: deleteButton.x - 8 - 90, y: 27, width: 90, height: 38 };
  const open = { x: download.x - 8 - 80, y: 27, width: 80, height: 38 };
  return {
    compact: false,
    height: 92,
    textX: 96,
    textWidth: Math.max(1, open.x - 108),
    actions: { open, download, delete: deleteButton },
  };
}

export function libraryScrollBounds(
  rows: readonly Pick<LibraryRow, 'y' | 'height'>[],
  viewportHeight: number,
): { contentHeight: number; maximum: number } {
  const contentHeight = rows.reduce((maximum, row) => Math.max(maximum, row.y + row.height + LIBRARY_CONTENT_PADDING), 0);
  return {
    contentHeight,
    maximum: Math.max(0, contentHeight - Math.max(0, viewportHeight)),
  };
}

export function clampScroll(value: number, maximum: number): number {
  if (!Number.isFinite(value)) return maximum;
  return Math.max(0, Math.min(maximum, value));
}

export function createLibraryApp(context: ApplicationContext): ApplicationInstance {
  const actions: CanvasAction[] = [];
  const deleting = new Set<string>();
  let rows: LibraryRow[] = [];
  let loading = true;
  let importing = false;
  let scroll = 0;
  let error = '';
  let generation = 0;
  let destroyed = false;
  let viewportWidth = context.window.canvas.width;
  let viewportHeight = Math.max(0, context.window.canvas.height - WINDOW_CHROME_HEIGHT);

  const requestRender = (): void => {
    if (!destroyed) context.window.requestRender();
  };

  const layoutRows = (files: readonly StoredFileMetadata[]): void => {
    const rowLayout = libraryRowLayout(viewportWidth);
    rows = files.map((file, index) => ({
      file,
      y: LIBRARY_ROW_START + index * (rowLayout.height + LIBRARY_ROW_GAP),
      height: rowLayout.height,
    }));
  };

  const visibleViewportHeight = (): number => {
    const { contentTop } = libraryControlLayout(viewportWidth);
    return Math.max(0, viewportHeight - contentTop - LIBRARY_CONTENT_PADDING);
  };

  const scrollContent = (deltaY: number): void => {
    const { maximum } = libraryScrollBounds(rows, visibleViewportHeight());
    const next = clampScroll(scroll + deltaY, maximum);
    if (next === scroll) return;
    scroll = next;
    requestRender();
  };

  const refresh = async (): Promise<void> => {
    if (destroyed) return;
    const version = ++generation;
    loading = true;
    error = '';
    requestRender();
    try {
      const files = filterLibraryFiles(await storage.listFileMetadata());
      if (version !== generation || destroyed) return;
      layoutRows(files);
    } catch (cause) {
      if (version === generation && !destroyed) {
        error = cause instanceof Error ? cause.message : 'Could not read local media.';
      }
    } finally {
      if (version === generation && !destroyed) {
        loading = false;
        scrollContent(0);
        requestRender();
      }
    }
  };

  const open = (metadata: StoredFileMetadata): void => {
    if (destroyed) return;
    void storage.getFile(metadata.id).then((file) => {
      if (destroyed || !file) return;
      context.openSharedFile(file.type.startsWith('video/') ? 'video' : 'photos', file);
      context.window.close();
    }).catch((cause: unknown) => {
      if (!destroyed) context.notify(cause instanceof Error ? cause.message : 'Could not open this media file.');
    });
  };

  const importMedia = (): void => {
    if (destroyed || importing || context.isVrActive()) return;
    importing = true;
    requestRender();
    let selection: Promise<File[]>;
    try {
      selection = context.pickFiles('image/*,video/*', true);
    } catch (cause) {
      importing = false;
      context.notify(cause instanceof Error ? cause.message : 'Media import was cancelled or unavailable.');
      requestRender();
      return;
    }
    void selection.then(async (files) => {
      if (destroyed) return;
      for (const file of files) await storage.putFile(file);
      if (destroyed) return;
      await refresh();
      if (!destroyed) {
        context.notify(files.length ? `${files.length} media file${files.length === 1 ? '' : 's'} imported.` : 'No media files selected.');
      }
    }).catch((cause: unknown) => {
      if (!destroyed) context.notify(cause instanceof Error ? cause.message : 'Media import was cancelled or unavailable.');
    }).finally(() => {
      if (destroyed) return;
      importing = false;
      requestRender();
    });
  };

  const download = (metadata: StoredFileMetadata): void => {
    if (destroyed) return;
    void storage.getFile(metadata.id).then((file) => {
      if (destroyed || !file) return;
      downloadStoredFile(file);
      context.notify(`Download started for ${file.name}.`);
    }).catch((cause: unknown) => {
      if (!destroyed) context.notify(cause instanceof Error ? cause.message : 'Could not download this media file.');
    });
  };

  const remove = (metadata: StoredFileMetadata): void => {
    if (destroyed || deleting.has(metadata.id)) return;
    deleting.add(metadata.id);
    requestRender();
    void context.requestConfirm(`Delete ${metadata.name} from this device?`).then(async (confirmed) => {
      if (!confirmed || destroyed) return;
      const removedEnvironment = await deleteEnvironmentFile(metadata.id);
      if (destroyed) return;
      rows = rows.filter((row) => row.file.id !== metadata.id);
      if (removedEnvironment && context.getSettings().environment === removedEnvironment) context.setEnvironment('loft');
      context.notify(`${metadata.name} deleted.`);
    }).catch((cause: unknown) => {
      if (!destroyed) context.notify(cause instanceof Error ? cause.message : 'Could not delete this media file.');
    }).finally(() => {
      if (destroyed) return;
      deleting.delete(metadata.id);
      scrollContent(0);
      requestRender();
    });
  };

  void refresh();

  return {
    render: (ctx, width, height) => {
      actions.length = 0;
      if (destroyed) return;
      viewportWidth = width;
      viewportHeight = height;
      const header = libraryControlLayout(width);
      const rowLayout = libraryRowLayout(width);
      rows.forEach((row, index) => {
        row.y = LIBRARY_ROW_START + index * (rowLayout.height + LIBRARY_ROW_GAP);
        row.height = rowLayout.height;
      });
      const viewport = visibleViewportHeight();
      scroll = clampScroll(scroll, libraryScrollBounds(rows, viewport).maximum);
      const vrActive = context.isVrActive();
      const status = importing
        ? 'Importing local media…'
        : vrActive
          ? 'Import is unavailable in VR.'
          : 'Local media stays on this device. Select a file to open it.';

      fillRoundedRect(ctx, 16, 14, width - 32, header.headerHeight - 28, 14, 'rgba(255,255,255,.045)');
      ctx.fillStyle = '#9aacc4';
      ctx.font = '12px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText(ellipsis(ctx, status, header.statusWidth), 30, header.statusY, header.statusWidth);
      if (header.detailY !== null) {
        ctx.font = '11px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillText(ellipsis(ctx, vrActive ? 'Exit VR to use a trusted file picker.' : 'Photos and videos stay in this browser.', width - 60), 30, header.detailY, width - 60);
      }
      actions.push(drawButton(ctx, header.refresh.x, header.refresh.y, header.refresh.width, header.refresh.height, 'Refresh', () => { void refresh(); }, loading));
      actions.push(drawButton(ctx, header.importButton.x, header.importButton.y, header.importButton.width, header.importButton.height, 'Import', importMedia, importing, '#75e7ff', !vrActive && !importing));

      ctx.save();
      ctx.beginPath();
      ctx.rect(16, header.contentTop, width - 32, viewport);
      ctx.clip();
      if (loading) {
        drawEmptyState(ctx, width, header.contentTop + viewport / 2, 'Loading library', 'Reading IndexedDB media…');
      } else if (error) {
        drawEmptyState(ctx, width, header.contentTop + viewport / 2, 'Library unavailable', error, '#ffb3bc');
      } else if (!rows.length) {
        drawEmptyState(ctx, width, header.contentTop + viewport / 2, 'No local media yet', vrActive ? 'Exit VR and use Library to import photos or videos.' : 'Use Import to add photos or videos from this device.');
      } else {
        ctx.translate(0, header.contentTop - scroll);
        for (const row of rows) {
          if (row.y + row.height < scroll || row.y > scroll + viewport) continue;
          const file = row.file;
          const isVideo = file.type.startsWith('video/');
          fillRoundedRect(ctx, 20, row.y, width - 40, row.height, 16, 'rgba(255,255,255,.05)');
          ctx.fillStyle = isVideo ? '#ff9db0' : '#b694ff';
          ctx.font = '600 30px -apple-system, BlinkMacSystemFont, sans-serif';
          ctx.fillText(isVideo ? '▶' : '✦', 42, row.y + 55);
          ctx.fillStyle = '#eef4fb';
          ctx.font = '650 17px -apple-system, BlinkMacSystemFont, sans-serif';
          ctx.fillText(ellipsis(ctx, file.name, rowLayout.textWidth), rowLayout.textX, row.y + (rowLayout.compact ? 32 : 36), rowLayout.textWidth);
          ctx.fillStyle = '#9aacc4';
          ctx.font = '12px -apple-system, BlinkMacSystemFont, sans-serif';
          const detail = `${isVideo ? 'Video' : 'Image'} • ${formatBytes(file.size)} • ${new Date(file.createdAt).toLocaleDateString()}`;
          ctx.fillText(ellipsis(ctx, detail, rowLayout.textWidth), rowLayout.textX, row.y + (rowLayout.compact ? 55 : 63), rowLayout.textWidth);
          const buttonY = header.contentTop - scroll + row.y + rowLayout.actions.open.y;
          const pending = deleting.has(file.id);
          actions.push(drawButton(ctx, rowLayout.actions.open.x, buttonY, rowLayout.actions.open.width, rowLayout.actions.open.height, isVideo ? 'Play' : 'Open', () => open(file), false, '#75e7ff', !pending));
          actions.push(drawButton(ctx, rowLayout.actions.download.x, buttonY, rowLayout.actions.download.width, rowLayout.actions.download.height, 'Download', () => download(file), false, '#75e7ff', !pending));
          actions.push(drawButton(ctx, rowLayout.actions.delete.x, buttonY, rowLayout.actions.delete.width, rowLayout.actions.delete.height, 'Delete', () => remove(file), false, '#ff8f9d', !pending));
        }
      }
      ctx.restore();

      const { contentHeight, maximum } = libraryScrollBounds(rows, viewport);
      if (maximum > 0 && viewport > 0) {
        const trackHeight = Math.max(0, viewport - 8);
        const thumbHeight = Math.min(trackHeight, Math.max(36, trackHeight * viewport / contentHeight));
        const thumbY = header.contentTop + 4 + (trackHeight - thumbHeight) * scroll / maximum;
        fillRoundedRect(ctx, width - 12, thumbY, 5, thumbHeight, 3, 'rgba(255,255,255,.38)');
      }
    },
    pointer: (x, y, event) => {
      if (event.type === 'pointermove' && event.buttons === 1) {
        const { contentTop } = libraryControlLayout(viewportWidth);
        const contentBottom = viewportHeight - LIBRARY_CONTENT_PADDING;
        if (y < contentTop || y > contentBottom) return false;
        scrollContent(-event.movementY);
        return true;
      }
      if (!isTapEvent(event)) return false;
      if (actionAt(actions, x, y)) return true;
      const { contentTop } = libraryControlLayout(viewportWidth);
      const contentBottom = viewportHeight - LIBRARY_CONTENT_PADDING;
      if (y < contentTop || y > contentBottom) return false;
      const contentY = y - contentTop + scroll;
      const row = rows.find((candidate) => contentY >= candidate.y && contentY <= candidate.y + candidate.height);
      if (row) open(row.file);
      return row !== undefined;
    },
    scroll: (deltaY) => {
      scrollContent(deltaY);
      return true;
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      generation += 1;
      rows = [];
      deleting.clear();
    },
  };
}

const MAX_AI_MODEL_LENGTH = 80;
const AI_MESSAGE_START = 22;
const AI_LINE_HEIGHT = 23;
const AI_SPEAKER_HEIGHT = 24;
const AI_MESSAGE_GAP = 24;
const AI_CONTENT_PADDING = 12;

export function aiControlStates(hasKey: boolean, busy: boolean): {
  keyActive: boolean;
  keyEnabled: boolean;
  forgetEnabled: boolean;
  askActive: boolean;
  askEnabled: boolean;
} {
  return {
    keyActive: hasKey,
    keyEnabled: !hasKey,
    forgetEnabled: hasKey,
    askActive: busy,
    askEnabled: true,
  };
}

export function aiControlLayout(width: number): {
  compact: boolean;
  headerHeight: number;
  contentTop: number;
  statusY: number;
  statusWidth: number;
  disclosureYs: number[];
  disclosureLines: string[];
  controls: { key: ButtonLayout; forget: ButtonLayout; model: ButtonLayout; ask: ButtonLayout };
} {
  if (width < 680) {
    const gap = 8;
    const buttonWidth = Math.max(44, (width - 32 - gap * 3) / 4);
    const controls = [0, 1, 2, 3].map((index) => ({
      x: 16 + index * (buttonWidth + gap),
      y: 74,
      width: buttonWidth,
      height: 32,
    }));
    return {
      compact: true,
      headerHeight: 118,
      contentTop: 126,
      statusY: 30,
      statusWidth: width - 60,
      disclosureYs: [46, 60],
      disclosureLines: [
        'Typed text goes to OpenAI over the network.',
        'Key/history: memory only. No camera, files, or scans.',
      ],
      controls: { key: controls[0], forget: controls[1], model: controls[2], ask: controls[3] },
    };
  }
  const ask = { x: width - 16 - 154, y: 22, width: 154, height: 31 };
  const model = { x: ask.x - 8 - 88, y: 22, width: 88, height: 31 };
  const forget = { x: model.x - 8 - 88, y: 22, width: 88, height: 31 };
  const key = { x: forget.x - 8 - 104, y: 22, width: 104, height: 31 };
  return {
    compact: false,
    headerHeight: 96,
    contentTop: 104,
    statusY: 34,
    statusWidth: key.x - 42,
    disclosureYs: [68],
    disclosureLines: ['Typed text uses the OpenAI cloud; key/history are memory-only. No camera, files, or scans.'],
    controls: { key, forget, model, ask },
  };
}

export function measureAiContent(context: CanvasRenderingContext2D, messages: readonly ChatMessage[], width: number): number {
  if (!messages.length) return 0;
  context.save();
  context.font = '15px -apple-system, BlinkMacSystemFont, sans-serif';
  let height = AI_MESSAGE_START;
  for (const message of messages) {
    height += AI_SPEAKER_HEIGHT + wrapText(context, message.content, width - 80).length * AI_LINE_HEIGHT + AI_MESSAGE_GAP;
  }
  context.restore();
  return height;
}

export function aiScrollBounds(
  context: CanvasRenderingContext2D,
  messages: readonly ChatMessage[],
  width: number,
  height: number,
): { contentHeight: number; maximum: number } {
  const { contentTop } = aiControlLayout(width);
  const viewportHeight = Math.max(0, height - contentTop - AI_CONTENT_PADDING);
  const contentHeight = measureAiContent(context, messages, width);
  return { contentHeight, maximum: Math.max(0, contentHeight - viewportHeight) };
}

export function createAiApp(context: ApplicationContext): ApplicationInstance {
  const actions: CanvasAction[] = [];
  const history: ChatMessage[] = [];
  let status = 'Add an OpenAI key for this session, or ask a question.';
  let model = DEFAULT_AI_MODEL;
  let busy = false;
  let abort: AbortController | null = null;
  let scroll = 0;
  let destroyed = false;
  let inputGeneration = 0;
  let viewportWidth = context.window.canvas.width;
  let viewportHeight = Math.max(0, context.window.canvas.height - WINDOW_CHROME_HEIGHT);

  const requestRender = (): void => {
    if (!destroyed) context.window.requestRender();
  };

  const maximumScroll = (): number => aiScrollBounds(context.window.context, history, viewportWidth, viewportHeight).maximum;

  const scrollContent = (deltaY: number): void => {
    const next = clampScroll(scroll + deltaY, maximumScroll());
    if (next === scroll) return;
    scroll = next;
    requestRender();
  };

  const scrollToLatest = (): void => {
    scroll = maximumScroll();
    requestRender();
  };

  const ask = (): void => {
    if (destroyed || busy) return;
    const version = ++inputGeneration;
    void context.requestText({
      title: 'Message to AI',
      value: '',
      placeholder: 'Only typed text is sent to OpenAI. Do not include private camera, file, or scan content.',
      submitLabel: 'Send',
    }).then((value) => {
      if (destroyed || version !== inputGeneration || value === null) return;
      send(value);
    }).catch((cause: unknown) => {
      if (destroyed || version !== inputGeneration) return;
      status = cause instanceof Error ? cause.message : 'AI text entry is unavailable.';
      requestRender();
    });
  };

  const send = (prompt: string): void => {
    if (destroyed || busy) return;
    const text = prompt.trim().slice(0, MAX_AI_MESSAGE_LENGTH);
    if (!text) return;
    if (!ai.hasApiKey()) {
      status = 'Set an OpenAI API key before sending.';
      requestRender();
      return;
    }
    inputGeneration += 1;
    const userMessage = appendBoundedChatMessage(history, { role: 'user', content: text });
    status = 'Sending typed message to OpenAI…';
    const controller = new AbortController();
    abort = controller;
    busy = true;
    scrollToLatest();
    void ai.send([
      { role: 'system', content: 'You are a concise assistant inside a spatial computing interface. Use only the typed conversation provided. Never request or include camera frames, files, scans, or other device content.' },
      ...history,
    ], { model, signal: controller.signal }).then((answer) => {
      if (destroyed || abort !== controller) return;
      appendBoundedChatMessage(history, { role: 'assistant', content: answer });
      status = 'Response received from OpenAI.';
    }).catch((cause: unknown) => {
      if (destroyed || abort !== controller) return;
      const index = history.indexOf(userMessage);
      if (index >= 0) history.splice(index, 1);
      status = cause instanceof AIError && cause.code === 'aborted'
        ? 'Request cancelled.'
        : cause instanceof Error ? cause.message : 'The AI request failed.';
    }).finally(() => {
      if (destroyed || abort !== controller) return;
      abort = null;
      busy = false;
      scrollToLatest();
    });
  };

  const cancel = (): void => {
    if (destroyed || !abort) return;
    status = 'Cancelling OpenAI request…';
    abort.abort();
    requestRender();
  };

  const forget = (): void => {
    if (destroyed || !ai.hasApiKey()) return;
    inputGeneration += 1;
    abort?.abort();
    abort = null;
    busy = false;
    ai.forgetApiKey();
    history.length = 0;
    scroll = 0;
    status = 'Key and conversation forgotten.';
    requestRender();
  };

  const setKey = (): void => {
    if (destroyed || ai.hasApiKey()) return;
    const version = ++inputGeneration;
    void context.requestText({ title: 'OpenAI API key', value: '', secret: true, placeholder: 'Stored in memory only', submitLabel: 'Use key' })
      .then((value) => {
        if (destroyed || version !== inputGeneration || value === null) return;
        try {
          ai.setApiKey(value);
          status = 'OpenAI key active for this session.';
        } catch (cause) {
          status = cause instanceof Error ? cause.message : 'Enter a valid key.';
        }
        requestRender();
      }).catch((cause: unknown) => {
        if (destroyed || version !== inputGeneration) return;
        status = cause instanceof Error ? cause.message : 'API key entry is unavailable.';
        requestRender();
      });
  };

  const selectModel = (): void => {
    if (destroyed) return;
    const version = ++inputGeneration;
    void context.requestText({ title: 'OpenAI model', value: model, placeholder: DEFAULT_AI_MODEL, submitLabel: 'Save' })
      .then((value) => {
        if (destroyed || version !== inputGeneration) return;
        if (value?.trim()) model = value.trim().slice(0, MAX_AI_MODEL_LENGTH);
        requestRender();
      }).catch((cause: unknown) => {
        if (destroyed || version !== inputGeneration) return;
        status = cause instanceof Error ? cause.message : 'Model selection is unavailable.';
        requestRender();
      });
  };

  const drawEmptyConversation = (ctx: CanvasRenderingContext2D, width: number, top: number, height: number): void => {
    const lines = [
      'Typed prompts and replies go to OpenAI over the network.',
      'On this device, your key and chat history are memory-only.',
      'Camera, files, and scans are never sent.',
    ].flatMap((line) => wrapText(ctx, line, width - 60));
    const center = top + height / 2;
    const firstLine = center - (lines.length - 1) * 10;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#b694ff';
    ctx.font = '600 12px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText('SPATIAL AI ASSISTANT', width / 2, firstLine - 30);
    ctx.fillStyle = '#9aacc4';
    ctx.font = '13px -apple-system, BlinkMacSystemFont, sans-serif';
    lines.forEach((line, index) => ctx.fillText(line, width / 2, firstLine + index * 20));
    ctx.textAlign = 'left';
  };

  return {
    render: (ctx, width, height) => {
      actions.length = 0;
      if (destroyed) return;
      viewportWidth = width;
      viewportHeight = height;
      const layout = aiControlLayout(width);
      const viewport = Math.max(0, height - layout.contentTop - AI_CONTENT_PADDING);
      scroll = clampScroll(scroll, maximumScroll());
      const states = aiControlStates(ai.hasApiKey(), busy);

      fillRoundedRect(ctx, 16, 14, width - 32, layout.headerHeight - 24, 13, 'rgba(255,255,255,.045)');
      ctx.fillStyle = '#9aacc4';
      ctx.font = '11px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText(ellipsis(ctx, status, layout.statusWidth), 30, layout.statusY, layout.statusWidth);
      ctx.font = '10px -apple-system, BlinkMacSystemFont, sans-serif';
      layout.disclosureLines.forEach((line, index) => {
        ctx.fillText(ellipsis(ctx, line, width - 60), 30, layout.disclosureYs[index], width - 60);
      });
      actions.push(drawButton(ctx, layout.controls.key.x, layout.controls.key.y, layout.controls.key.width, layout.controls.key.height, states.keyActive ? 'Key active' : 'Set key', setKey, states.keyActive, '#b694ff', states.keyEnabled));
      actions.push(drawButton(ctx, layout.controls.forget.x, layout.controls.forget.y, layout.controls.forget.width, layout.controls.forget.height, 'Forget', forget, false, '#ff8f9d', states.forgetEnabled));
      actions.push(drawButton(ctx, layout.controls.model.x, layout.controls.model.y, layout.controls.model.width, layout.controls.model.height, 'Model', selectModel));
      actions.push(drawButton(ctx, layout.controls.ask.x, layout.controls.ask.y, layout.controls.ask.width, layout.controls.ask.height, busy ? 'Cancel' : 'Ask AI', busy ? cancel : ask, states.askActive, '#b694ff', states.askEnabled));

      ctx.save();
      ctx.beginPath();
      ctx.rect(20, layout.contentTop, width - 40, viewport);
      ctx.clip();
      if (!history.length) {
        drawEmptyConversation(ctx, width, layout.contentTop, viewport);
      } else {
        ctx.translate(0, layout.contentTop - scroll);
        let y = AI_MESSAGE_START;
        for (const message of history) {
          const lines = wrapText(ctx, message.content, width - 80);
          const messageTop = y;
          const messageHeight = AI_SPEAKER_HEIGHT + lines.length * AI_LINE_HEIGHT + AI_MESSAGE_GAP;
          y += messageHeight;
          if (messageTop + messageHeight < scroll || messageTop > scroll + viewport) continue;
          ctx.fillStyle = message.role === 'user' ? '#75e7ff' : '#b694ff';
          ctx.font = '700 11px -apple-system, BlinkMacSystemFont, sans-serif';
          ctx.fillText(message.role === 'user' ? 'YOU' : 'AI', 34, messageTop);
          ctx.fillStyle = '#e9f0f8';
          ctx.font = '15px -apple-system, BlinkMacSystemFont, sans-serif';
          let lineY = messageTop + AI_SPEAKER_HEIGHT;
          for (const line of lines) {
            ctx.fillText(line, 34, lineY);
            lineY += AI_LINE_HEIGHT;
          }
        }
      }
      ctx.restore();

      const { contentHeight, maximum } = aiScrollBounds(ctx, history, width, height);
      if (maximum > 0 && viewport > 0) {
        const trackHeight = Math.max(0, viewport - 8);
        const thumbHeight = Math.min(trackHeight, Math.max(36, trackHeight * viewport / contentHeight));
        const thumbY = layout.contentTop + 4 + (trackHeight - thumbHeight) * scroll / maximum;
        fillRoundedRect(ctx, width - 12, thumbY, 5, thumbHeight, 3, 'rgba(255,255,255,.38)');
      }
    },
    pointer: (x, y, event) => {
      if (event.type === 'pointermove' && event.buttons === 1) {
        const { contentTop } = aiControlLayout(viewportWidth);
        if (y < contentTop || y > viewportHeight - AI_CONTENT_PADDING) return false;
        scrollContent(-event.movementY);
        return true;
      }
      if (!isTapEvent(event)) return false;
      if (actionAt(actions, x, y)) return true;
      const { contentTop } = aiControlLayout(viewportWidth);
      return y >= contentTop && y <= viewportHeight - AI_CONTENT_PADDING;
    },
    scroll: (deltaY) => {
      scrollContent(deltaY);
      return true;
    },
    openKeyboard: () => {
      if (destroyed) return;
      if (busy) context.notify('AI is responding. Choose Cancel before starting another message.');
      else ask();
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      inputGeneration += 1;
      abort?.abort();
      abort = null;
      busy = false;
      history.length = 0;
      scroll = 0;
    },
  };
}

export function wrapText(context: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  if (!Number.isFinite(maxWidth)) return text.split(/\r?\n/);
  const width = Math.max(1, maxWidth);
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    const words = paragraph.trim().split(/\s+/).filter(Boolean);
    let line = '';
    for (const word of words) {
      if (line && context.measureText(`${line} ${word}`).width > width) {
        lines.push(line);
        line = '';
      }
      if (context.measureText(word).width <= width) {
        line = line ? `${line} ${word}` : word;
        continue;
      }
      let chunk = '';
      for (const character of word) {
        if (chunk && context.measureText(chunk + character).width > width) {
          lines.push(chunk);
          chunk = character;
        } else chunk += character;
      }
      line = chunk;
    }
    if (line) lines.push(line);
    else if (!words.length) lines.push('');
  }
  return lines.length ? lines : [''];
}
