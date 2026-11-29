import type { ApplicationContext, ApplicationDefinition, ApplicationInstance } from '../types';
import { storage as indexedDbStorage } from '../core/storage';
import { downloadBlob } from '../core/files';
import { ellipsis, fillRoundedRect, roundedRect } from '../spatial/canvasUi';
import { actionAt, drawButton, type CanvasAction } from './ui';

export const NOTES_STORAGE_KEY = 'notes:v1';
export const NOTES_AUTOSAVE_DELAY_MS = 450;
const NOTES_SCHEMA_VERSION = 1;
const LIST_ROW_HEIGHT = 76;
const EDITOR_LINE_HEIGHT = 24;
const TOOLBAR_BUTTON_HEIGHT = 30;
const TOOLBAR_TOP = 20;

export interface Note {
  id: string;
  title: string;
  body: string;
  createdAt: number;
  updatedAt: number;
}

export interface NotesStorage {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
}

export interface NotesAppOptions {
  storage?: NotesStorage;
  repository?: NotesRepository;
  debounceMs?: number;
  now?: () => number;
  createId?: () => string;
}

export type NotesSaveState = 'loading' | 'saved' | 'dirty' | 'saving' | 'error';
type ScrollArea = 'list' | 'editor';

export interface NotesControlState {
  newNote: boolean;
  edit: boolean;
  delete: boolean;
  saveNow: boolean;
  search: boolean;
  clearSearch: boolean;
  exportNote: boolean;
  exportAll: boolean;
}

export type NotesToolbarAction = 'newNote' | 'edit' | 'delete' | 'saveNow' | 'search' | 'clearSearch' | 'exportNote' | 'exportAll';

export interface NotesActionBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NotesLayout {
  toolbarHeight: number;
  statusY: number;
  sidebar: number;
  editorX: number;
  editorWidth: number;
  listHeaderHeight: number;
  actions: Record<NotesToolbarAction, NotesActionBounds>;
}

interface NoteRow {
  note: Note;
  x: number;
  y: number;
  width: number;
  height: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeBody(body: string): string {
  return body.replace(/\r\n?/g, '\n');
}

export function noteTitle(body: string): string {
  const firstLine = normalizeBody(body).split('\n').find((line) => line.trim().length > 0)?.trim() ?? '';
  return firstLine ? firstLine.slice(0, 100) : 'Untitled note';
}

export function createNote(body = '', now = Date.now(), id: string = crypto.randomUUID()): Note {
  const normalized = normalizeBody(body);
  return {
    id,
    title: noteTitle(normalized),
    body: normalized,
    createdAt: now,
    updatedAt: now,
  };
}

function parseNote(value: unknown): Note {
  if (!isRecord(value)
    || typeof value.id !== 'string' || !value.id
    || typeof value.body !== 'string'
    || typeof value.createdAt !== 'number' || !Number.isFinite(value.createdAt)
    || typeof value.updatedAt !== 'number' || !Number.isFinite(value.updatedAt)
    || (value.title !== undefined && typeof value.title !== 'string')) {
    throw new Error('The saved notes document contains an invalid record.');
  }
  const body = normalizeBody(value.body);
  return {
    id: value.id,
    title: typeof value.title === 'string' && value.title.trim() ? value.title.trim().slice(0, 100) : noteTitle(body),
    body,
    createdAt: value.createdAt,
    updatedAt: Math.max(value.createdAt, value.updatedAt),
  };
}

export function parseNotes(value: unknown): Note[] {
  if (!Array.isArray(value)) throw new Error('The saved notes document is invalid.');
  const notes = value.map(parseNote);
  if (new Set(notes.map((note) => note.id)).size !== notes.length) {
    throw new Error('The saved notes document contains duplicate note IDs.');
  }
  return notes.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
}

export function parseNotesDocument(value: unknown): Note[] {
  if (value === undefined) return [];
  if (!isRecord(value) || value.schemaVersion !== NOTES_SCHEMA_VERSION) {
    throw new Error('The saved notes document has an unsupported format.');
  }
  return parseNotes(value.notes);
}

export function selectedNoteId(notes: Note[], currentId: string | null, requestedId?: string | null): string | null {
  if (requestedId && notes.some((note) => note.id === requestedId)) return requestedId;
  if (currentId && notes.some((note) => note.id === currentId)) return currentId;
  return notes[0]?.id ?? null;
}

export function updateNoteBody(notes: Note[], id: string, body: string, now = Date.now()): Note[] {
  const normalized = normalizeBody(body);
  const current = notes.find((note) => note.id === id);
  if (!current || current.body === normalized) return notes;
  return notes.map((note) => note.id === id ? { ...note, body: normalized, title: noteTitle(normalized), updatedAt: now } : note)
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
}

export function removeNote(notes: Note[], id: string, currentId: string | null = notes[0]?.id ?? null): { notes: Note[]; selectedId: string | null } {
  const index = notes.findIndex((note) => note.id === id);
  if (index < 0) return { notes, selectedId: selectedNoteId(notes, currentId) };
  const remaining = notes.filter((note) => note.id !== id);
  return {
    notes: remaining,
    selectedId: remaining[Math.min(index, remaining.length - 1)]?.id ?? null,
  };
}

export function filterNotes(notes: Note[], query: string): Note[] {
  const normalized = query.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!normalized) return notes;
  return notes.filter((note) => `${note.title} ${note.body}`.replace(/\s+/g, ' ').toLowerCase().includes(normalized));
}

export function notesControlState(
  saveState: NotesSaveState,
  hasSelectedNote: boolean,
  hasUnsavedChanges: boolean,
  hasSearchQuery = false,
): NotesControlState {
  const loading = saveState === 'loading';
  return {
    newNote: !loading,
    edit: hasSelectedNote,
    delete: hasSelectedNote,
    saveNow: hasUnsavedChanges && !loading && saveState !== 'saving',
    search: true,
    clearSearch: hasSearchQuery,
    exportNote: hasSelectedNote,
    exportAll: !loading,
  };
}

export function noteAsText(note: Note): string {
  return `${note.title}\n\n${note.body}`;
}

export function noteExportFilename(note: Note): string {
  const base = note.title
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'note';
  return `${base}.txt`;
}

export function notesBackupJson(notes: Note[]): string {
  return JSON.stringify({ schemaVersion: NOTES_SCHEMA_VERSION, notes: parseNotes(notes) }, null, 2);
}

export function wrapNoteLines(text: string, maxWidth: number, measure: (value: string) => number): string[] {
  const width = Math.max(1, maxWidth);
  const lines: string[] = [];
  for (const paragraph of normalizeBody(text).split('\n')) {
    if (!paragraph) {
      lines.push('');
      continue;
    }
    let line = '';
    for (const word of paragraph.split(/(\s+)/).filter((part) => part.length > 0)) {
      const candidate = line + word;
      if (!line || measure(candidate) <= width) {
        line = candidate;
        continue;
      }
      lines.push(line.trimEnd());
      line = word.trimStart();
      while (line && measure(line) > width) {
        if (line.length === 1) {
          lines.push(line);
          line = '';
          break;
        }
        let end = line.length - 1;
        while (end > 1 && measure(line.slice(0, end)) > width) end -= 1;
        lines.push(line.slice(0, end));
        line = line.slice(end);
      }
    }
    lines.push(line.trimEnd());
  }
  return lines.length ? lines : [''];
}

export class NotesRepository {
  readonly #storage: NotesStorage;
  readonly #key: string;

  constructor(storage: NotesStorage = indexedDbStorage, key = NOTES_STORAGE_KEY) {
    this.#storage = storage;
    this.#key = key;
  }

  async load(): Promise<Note[]> {
    return parseNotesDocument(await this.#storage.get<unknown>(this.#key));
  }

  async save(notes: Note[]): Promise<void> {
    await this.#storage.set(this.#key, { schemaVersion: NOTES_SCHEMA_VERSION, notes: parseNotes(notes) });
  }
}

function listWidth(width: number): number {
  if (width < 560) return Math.max(104, Math.min(156, Math.floor(width * 0.34)));
  return Math.max(210, Math.min(300, Math.floor(width * 0.29)));
}

const TOOLBAR_BUTTONS: ReadonlyArray<{
  id: NotesToolbarAction;
  label: string;
  width: number;
  compactWidth: number;
}> = [
  { id: 'newNote', label: 'New note', width: 88, compactWidth: 72 },
  { id: 'edit', label: 'Edit', width: 64, compactWidth: 48 },
  { id: 'delete', label: 'Delete', width: 72, compactWidth: 54 },
  { id: 'saveNow', label: 'Save now', width: 88, compactWidth: 62 },
  { id: 'search', label: 'Search', width: 76, compactWidth: 60 },
  { id: 'clearSearch', label: 'Clear', width: 72, compactWidth: 54 },
  { id: 'exportNote', label: 'Export', width: 78, compactWidth: 62 },
  { id: 'exportAll', label: 'Export all', width: 96, compactWidth: 68 },
];

export function notesLayout(width: number, hasSearchQuery: boolean): NotesLayout {
  const compact = width < 440;
  const gap = compact ? 6 : 8;
  const available = Math.max(1, width - 56);
  const actions = {} as Record<NotesToolbarAction, NotesActionBounds>;
  let x = 28;
  let y = TOOLBAR_TOP;
  for (const button of TOOLBAR_BUTTONS) {
    if (button.id === 'clearSearch' && !hasSearchQuery) continue;
    const buttonWidth = Math.min(compact ? button.compactWidth : button.width, available);
    if (x > 28 && x + buttonWidth > width - 28) {
      x = 28;
      y += TOOLBAR_BUTTON_HEIGHT + gap;
    }
    actions[button.id] = { x, y, width: buttonWidth, height: TOOLBAR_BUTTON_HEIGHT };
    x += buttonWidth + gap;
  }
  const statusY = y + TOOLBAR_BUTTON_HEIGHT + 20;
  const sidebar = listWidth(width);
  const editorX = sidebar + 8;
  return {
    toolbarHeight: statusY + 18,
    statusY,
    sidebar,
    editorX,
    editorWidth: Math.max(96, width - editorX - 16),
    listHeaderHeight: hasSearchQuery ? 48 : 34,
    actions,
  };
}

function noteSnippet(note: Note): string {
  return note.body.replace(/\s+/g, ' ').trim() || 'Empty note';
}

function formatNoteDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function createNotesApp(context: ApplicationContext, options: NotesAppOptions = {}): ApplicationInstance {
  const actions: CanvasAction[] = [];
  const rows: NoteRow[] = [];
  const repository = options.repository ?? new NotesRepository(options.storage);
  const now = options.now ?? Date.now;
  const createId = options.createId ?? (() => crypto.randomUUID());
  const debounceMs = options.debounceMs ?? NOTES_AUTOSAVE_DELAY_MS;
  let notes: Note[] = [];
  let selectedId: string | null = null;
  let searchQuery = '';
  let listScroll = 0;
  let editorScroll = 0;
  let pointerX = 0;
  let saveState: NotesSaveState = 'loading';
  let status = 'Loading notes from this device…';
  let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
  let saveQueue: Promise<void> = Promise.resolve();
  let mutationRevision = 0;
  let persistedRevision = 0;
  let loadGeneration = 0;
  let interactionGeneration = 0;
  let destroyed = false;

  const selectedNote = (): Note | undefined => notes.find((note) => note.id === selectedId);
  const visibleNotes = (): Note[] => filterNotes(notes, searchQuery);
  const hasUnsavedChanges = (): boolean => mutationRevision !== persistedRevision;
  const requestRender = (): void => {
    if (!destroyed) context.window.requestRender();
  };

  const editorLines = (width: number): string[] => {
    const note = selectedNote();
    if (!note) return [];
    const measurement = context.window.context;
    const editorWidth = notesLayout(width, Boolean(searchQuery)).editorWidth;
    measurement.save();
    measurement.font = '15px -apple-system, BlinkMacSystemFont, sans-serif';
    const lines = wrapNoteLines(note.body, Math.max(80, editorWidth - 32), (value) => measurement.measureText(value).width);
    measurement.restore();
    return lines;
  };

  const listViewportHeight = (height: number, layout: NotesLayout): number => (
    Math.max(0, height - layout.toolbarHeight - layout.listHeaderHeight - 16)
  );

  const maximumListScroll = (height: number): number => {
    const layout = notesLayout(context.window.canvas.width, Boolean(searchQuery));
    const viewport = listViewportHeight(height, layout);
    return Math.max(0, visibleNotes().length * LIST_ROW_HEIGHT - viewport);
  };

  const maximumEditorScroll = (width: number, height: number): number => {
    const layout = notesLayout(width, Boolean(searchQuery));
    const viewport = Math.max(0, height - layout.toolbarHeight - 86 - 16);
    return Math.max(0, editorLines(width).length * EDITOR_LINE_HEIGHT - viewport + 18);
  };

  const clampScroll = (): void => {
    const { width, height } = context.window.canvas;
    listScroll = Math.max(0, Math.min(maximumListScroll(height), listScroll));
    editorScroll = Math.max(0, Math.min(maximumEditorScroll(width, height), editorScroll));
  };

  const ensureSelectedVisible = (): void => {
    const index = visibleNotes().findIndex((note) => note.id === selectedId);
    if (index < 0) return;
    const { height } = context.window.canvas;
    const layout = notesLayout(context.window.canvas.width, Boolean(searchQuery));
    const viewport = listViewportHeight(height, layout);
    const rowTop = index * LIST_ROW_HEIGHT;
    const rowBottom = rowTop + LIST_ROW_HEIGHT;
    if (rowTop < listScroll) listScroll = rowTop;
    else if (rowBottom > listScroll + viewport) listScroll = Math.max(0, rowBottom - viewport);
    listScroll = Math.min(listScroll, maximumListScroll(height));
  };

  const reconcileSearchSelection = (resetScroll: boolean): void => {
    selectedId = selectedNoteId(visibleNotes(), selectedId);
    if (resetScroll) {
      listScroll = 0;
      editorScroll = 0;
    }
  };

  const clearAutosaveTimer = (): void => {
    if (autosaveTimer !== null) clearTimeout(autosaveTimer);
    autosaveTimer = null;
  };

  const saveNow = (): Promise<void> => {
    clearAutosaveTimer();
    const revision = mutationRevision;
    if (revision === persistedRevision) return saveQueue;
    const snapshot = parseNotes(notes);
    saveState = 'saving';
    status = 'Saving notes to IndexedDB…';
    requestRender();
    const task = saveQueue.catch(() => undefined).then(() => repository.save(snapshot));
    saveQueue = task.catch(() => undefined);
    void task.then(() => {
      persistedRevision = Math.max(persistedRevision, revision);
      if (destroyed || revision !== mutationRevision) return;
      saveState = 'saved';
      status = 'All changes saved locally.';
      requestRender();
    }, (error: unknown) => {
      if (destroyed) return;
      saveState = 'error';
      status = `Local save failed: ${error instanceof Error ? error.message : 'IndexedDB is unavailable.'} Changes remain in memory.`;
      requestRender();
    });
    return task;
  };

  const scheduleAutosave = (): void => {
    clearAutosaveTimer();
    saveState = 'dirty';
    status = 'Unsaved changes — autosave pending…';
    autosaveTimer = setTimeout(() => {
      autosaveTimer = null;
      void saveNow().catch(() => undefined);
    }, Math.max(0, debounceMs));
    requestRender();
  };

  const applyNotes = (nextNotes: Note[], nextSelectedId: string | null, immediate: boolean): void => {
    if (destroyed || (nextNotes === notes && nextSelectedId === selectedId)) return;
    notes = parseNotes(nextNotes);
    selectedId = selectedNoteId(notes, selectedId, nextSelectedId);
    mutationRevision += 1;
    reconcileSearchSelection(false);
    ensureSelectedVisible();
    clampScroll();
    if (immediate) void saveNow().catch(() => undefined);
    else scheduleAutosave();
    requestRender();
  };

  const load = async (): Promise<void> => {
    const generation = ++loadGeneration;
    saveState = 'loading';
    status = 'Loading notes from this device…';
    requestRender();
    try {
      const loaded = await repository.load();
      if (destroyed || generation !== loadGeneration) return;
      notes = loaded;
      selectedId = selectedNoteId(notes, selectedId);
      persistedRevision = mutationRevision;
      saveState = 'saved';
      status = notes.length ? `${notes.length} ${notes.length === 1 ? 'note' : 'notes'} stored on this device.` : 'No notes yet. New notes stay on this device.';
      reconcileSearchSelection(false);
      ensureSelectedVisible();
      clampScroll();
    } catch (error: unknown) {
      if (destroyed || generation !== loadGeneration) return;
      saveState = 'error';
      status = `Could not read IndexedDB: ${error instanceof Error ? error.message : 'Local storage is unavailable.'}`;
    }
    requestRender();
  };

  const create = (): void => {
    if (destroyed || saveState === 'loading') return;
    const generation = ++interactionGeneration;
    const multiline = !context.isVrActive();
    void context.requestText({
      title: 'New local note',
      value: '',
      placeholder: multiline
        ? 'Write a note. Enter inserts a new line and Create note confirms.'
        : 'VR text entry is single-line. Write a note, then choose Create note.',
      submitLabel: 'Create note',
      cancelLabel: 'Cancel',
      multiline,
    }).then((value) => {
      if (value === null || destroyed || generation !== interactionGeneration) return;
      const note = createNote(value, now(), createId());
      searchQuery = '';
      applyNotes([note, ...notes], note.id, true);
    }).catch((error: unknown) => {
      if (destroyed || generation !== interactionGeneration) return;
      status = error instanceof Error ? error.message : 'Note entry is unavailable.';
      requestRender();
    });
  };

  const edit = (): void => {
    const note = selectedNote();
    if (!note || destroyed) return;
    const generation = ++interactionGeneration;
    const multiline = !context.isVrActive();
    void context.requestText({
      title: note.title,
      value: note.body,
      placeholder: multiline
        ? 'Edit multiline text. Enter inserts a new line; Save note confirms.'
        : 'VR text entry is single-line. Edit text, then choose Save note.',
      submitLabel: 'Save note',
      cancelLabel: 'Cancel',
      multiline,
    }).then((value) => {
      if (value === null || destroyed || generation !== interactionGeneration) return;
      applyNotes(updateNoteBody(notes, note.id, value, now()), selectedId, false);
    }).catch((error: unknown) => {
      if (destroyed || generation !== interactionGeneration) return;
      status = error instanceof Error ? error.message : 'Note editing is unavailable.';
      requestRender();
    });
  };

  const search = (): void => {
    if (destroyed) return;
    const generation = ++interactionGeneration;
    void context.requestText({
      title: 'Search local notes',
      value: searchQuery,
      placeholder: 'Search note titles and bodies',
      submitLabel: 'Search',
      cancelLabel: 'Cancel',
      multiline: false,
    }).then((value) => {
      if (value === null || destroyed || generation !== interactionGeneration) return;
      searchQuery = value.trim().replace(/\s+/g, ' ');
      reconcileSearchSelection(true);
      clampScroll();
      status = searchQuery
        ? `Showing ${visibleNotes().length} of ${notes.length} notes for “${searchQuery}”.`
        : 'Search cleared. Showing all local notes.';
      requestRender();
    }).catch((error: unknown) => {
      if (destroyed || generation !== interactionGeneration) return;
      status = error instanceof Error ? error.message : 'Note search is unavailable.';
      requestRender();
    });
  };

  const clearSearch = (): void => {
    if (!searchQuery || destroyed) return;
    searchQuery = '';
    reconcileSearchSelection(true);
    clampScroll();
    status = 'Search cleared. Showing all local notes.';
    requestRender();
  };

  const exportNote = (): void => {
    const note = selectedNote();
    if (!note || destroyed) return;
    try {
      downloadBlob(new Blob([noteAsText(note)], { type: 'text/plain;charset=utf-8' }), noteExportFilename(note));
      status = `Exported “${note.title}” as a text file.`;
    } catch (error: unknown) {
      status = `Note export failed: ${error instanceof Error ? error.message : 'The download is unavailable.'}`;
    }
    requestRender();
  };

  const exportAll = (): void => {
    if (destroyed || saveState === 'loading') return;
    try {
      downloadBlob(new Blob([notesBackupJson(notes)], { type: 'application/json;charset=utf-8' }), 'notes-backup.json');
      status = `Exported all ${notes.length} ${notes.length === 1 ? 'note' : 'notes'} as a JSON backup.`;
    } catch (error: unknown) {
      status = `Notes backup failed: ${error instanceof Error ? error.message : 'The download is unavailable.'}`;
    }
    requestRender();
  };

  const remove = (): void => {
    const note = selectedNote();
    if (!note || destroyed) return;
    const generation = ++interactionGeneration;
    void context.requestConfirm(`Delete “${note.title}” from this device? This cannot be undone.`).then((confirmed) => {
      if (!confirmed || destroyed || generation !== interactionGeneration || !notes.some((candidate) => candidate.id === note.id)) return;
      const result = removeNote(notes, note.id, selectedId);
      applyNotes(result.notes, result.selectedId, true);
    }).catch((error: unknown) => {
      if (destroyed || generation !== interactionGeneration) return;
      status = error instanceof Error ? error.message : 'The delete confirmation was unavailable.';
      requestRender();
    });
  };

  const scrollContent = (area: ScrollArea, deltaY: number): void => {
    if (!Number.isFinite(deltaY)) return;
    if (area === 'list') listScroll += deltaY;
    else editorScroll += deltaY;
    clampScroll();
    requestRender();
  };

  void load();

  return {
    render: (ctx, width, height) => {
      actions.length = 0;
      rows.length = 0;
      const layout = notesLayout(width, Boolean(searchQuery));
      const visible = visibleNotes();
      const current = selectedNote();
      const dirty = hasUnsavedChanges();
      const controls = notesControlState(saveState, Boolean(current), dirty, Boolean(searchQuery));

      fillRoundedRect(ctx, 16, 12, width - 32, Math.max(0, layout.toolbarHeight - 20), 13, 'rgba(255,255,255,.045)');
      const toolbarButton = (
        id: NotesToolbarAction,
        action: () => void,
        active = false,
        accent = '#75e7ff',
      ): void => {
        const spec = TOOLBAR_BUTTONS.find((candidate) => candidate.id === id);
        const bounds = layout.actions[id];
        if (!spec || !bounds) return;
        actions.push(drawButton(ctx, bounds.x, bounds.y, bounds.width, bounds.height, spec.label, action, active, accent, controls[id]));
      };
      toolbarButton('newNote', create, false, '#b7f8de');
      toolbarButton('edit', edit, false, '#b7f8de');
      toolbarButton('delete', remove, false, '#ff9db0');
      toolbarButton('saveNow', () => {
        if (!notesControlState(saveState, Boolean(current), hasUnsavedChanges()).saveNow) return;
        void saveNow().catch(() => undefined);
      }, saveState === 'dirty' || (saveState === 'error' && dirty), '#b7f8de');
      toolbarButton('search', search, Boolean(searchQuery));
      if (controls.clearSearch) toolbarButton('clearSearch', clearSearch);
      toolbarButton('exportNote', exportNote);
      toolbarButton('exportAll', exportAll);
      ctx.fillStyle = saveState === 'error' ? '#ffb3bc' : saveState === 'dirty' || saveState === 'saving' ? '#ffe0aa' : '#9aacc4';
      ctx.font = '11px -apple-system, BlinkMacSystemFont, sans-serif';
      const stereoHint = context.isVrActive() ? 'VR text entry is single-line  •  ' : '';
      const statusWidth = Math.max(1, width - 56);
      ctx.fillText(ellipsis(ctx, `${stereoHint}${status}  •  Local-first / IndexedDB`, statusWidth), 28, layout.statusY, statusWidth);

      const panelTop = layout.toolbarHeight;
      const panelHeight = Math.max(0, height - panelTop - 14);
      if (panelHeight > 0) {
        fillRoundedRect(ctx, 16, panelTop, layout.sidebar - 24, panelHeight, 15, 'rgba(255,255,255,.028)');
        roundedRect(ctx, 16, panelTop, layout.sidebar - 24, panelHeight, 15);
        ctx.strokeStyle = 'rgba(255,255,255,.10)';
        ctx.stroke();
        fillRoundedRect(ctx, layout.editorX, panelTop, layout.editorWidth, panelHeight, 15, 'rgba(183,248,222,.025)');
        roundedRect(ctx, layout.editorX, panelTop, layout.editorWidth, panelHeight, 15);
        ctx.strokeStyle = 'rgba(183,248,222,.13)';
        ctx.stroke();
      }

      ctx.fillStyle = '#9aacc4';
      ctx.font = '650 10px -apple-system, BlinkMacSystemFont, sans-serif';
      const listHeading = searchQuery ? `RESULTS  ${visible.length} / ${notes.length}` : `NOTES  ${notes.length}`;
      ctx.fillText(ellipsis(ctx, listHeading, layout.sidebar - 28), 30, panelTop + 22, layout.sidebar - 28);
      ctx.fillText('EDITOR', layout.editorX + 16, panelTop + 22);
      if (searchQuery) {
        ctx.font = '10px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillText(ellipsis(ctx, `“${searchQuery}”`, layout.sidebar - 28), 30, panelTop + 39, layout.sidebar - 28);
      }
      const listTop = panelTop + layout.listHeaderHeight;
      const listBottom = height - 16;
      ctx.save();
      ctx.beginPath();
      ctx.rect(22, listTop, layout.sidebar - 36, Math.max(0, listBottom - listTop));
      ctx.clip();
      ctx.translate(0, -listScroll);
      visible.forEach((note, index) => {
        const y = listTop + index * LIST_ROW_HEIGHT;
        if (y + LIST_ROW_HEIGHT - listScroll < listTop || y - listScroll > listBottom) return;
        const selected = note.id === selectedId;
        fillRoundedRect(ctx, 24, y + 3, layout.sidebar - 40, LIST_ROW_HEIGHT - 8, 10, selected ? 'rgba(183,248,222,.12)' : 'rgba(255,255,255,.035)');
        if (selected) {
          roundedRect(ctx, 24, y + 3, layout.sidebar - 40, LIST_ROW_HEIGHT - 8, 10);
          ctx.strokeStyle = 'rgba(183,248,222,.48)';
          ctx.stroke();
        }
        ctx.fillStyle = selected ? '#b7f8de' : '#e8f2ff';
        ctx.font = '650 13px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillText(ellipsis(ctx, note.title, layout.sidebar - 72), 36, y + 25, layout.sidebar - 72);
        ctx.fillStyle = '#9aacc4';
        ctx.font = '11px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillText(ellipsis(ctx, noteSnippet(note), layout.sidebar - 72), 36, y + 44, layout.sidebar - 72);
        ctx.font = '10px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillText(formatNoteDate(note.updatedAt), 36, y + 61);
        rows.push({ note, x: 24, y: y + 3 - listScroll, width: layout.sidebar - 40, height: LIST_ROW_HEIGHT - 8 });
      });
      ctx.restore();

      if (!visible.length) {
        ctx.fillStyle = '#9aacc4';
        ctx.font = '12px -apple-system, BlinkMacSystemFont, sans-serif';
        const message = saveState === 'loading' ? 'Reading IndexedDB…' : searchQuery ? 'No matching notes' : 'No local notes';
        ctx.fillText(ellipsis(ctx, message, layout.sidebar - 48), 36, listTop + 30, layout.sidebar - 48);
      }

      if (!current) {
        const heading = saveState === 'loading'
          ? 'READING LOCAL NOTES'
          : searchQuery
            ? 'NO MATCHING NOTES'
            : notes.length ? 'CHOOSE A NOTE' : 'LOCAL NOTE EDITOR';
        const message = saveState === 'loading'
          ? 'Reading notes from IndexedDB on this device.'
          : searchQuery
            ? `No note titles or bodies match “${searchQuery}”.`
            : notes.length ? 'Choose a note from the list.' : 'Choose New note to write on this device.';
        ctx.textAlign = 'center';
        ctx.fillStyle = '#b7f8de';
        ctx.font = '600 12px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillText(ellipsis(ctx, heading, layout.editorWidth - 40), layout.editorX + layout.editorWidth / 2, panelTop + panelHeight / 2 - 12, layout.editorWidth - 40);
        ctx.fillStyle = '#9aacc4';
        ctx.font = '13px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillText(ellipsis(ctx, message, layout.editorWidth - 40), layout.editorX + layout.editorWidth / 2, panelTop + panelHeight / 2 + 16, layout.editorWidth - 40);
        ctx.textAlign = 'left';
        return;
      }

      ctx.fillStyle = '#eefbf5';
      ctx.font = '700 18px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText(ellipsis(ctx, current.title, layout.editorWidth - 32), layout.editorX + 16, panelTop + 52, layout.editorWidth - 32);
      ctx.fillStyle = '#9aacc4';
      ctx.font = '11px -apple-system, BlinkMacSystemFont, sans-serif';
      const updated = new Date(current.updatedAt).toLocaleString();
      ctx.fillText(ellipsis(ctx, `${updated}  •  ${current.body.length.toLocaleString()} characters  •  Autosave ${debounceMs} ms`, layout.editorWidth - 32), layout.editorX + 16, panelTop + 72, layout.editorWidth - 32);
      const bodyTop = panelTop + 86;
      const bodyBottom = height - 16;
      ctx.save();
      ctx.beginPath();
      ctx.rect(layout.editorX + 12, bodyTop, layout.editorWidth - 24, Math.max(0, bodyBottom - bodyTop));
      ctx.clip();
      ctx.translate(0, -editorScroll);
      ctx.fillStyle = '#dce7f7';
      ctx.font = '15px -apple-system, BlinkMacSystemFont, sans-serif';
      if (!current.body) {
        ctx.fillStyle = '#9aacc4';
        ctx.fillText('This note is empty. Choose Edit to write.', layout.editorX + 18, bodyTop + 28, layout.editorWidth - 36);
      } else {
        editorLines(width).forEach((line, index) => {
          ctx.fillText(line || ' ', layout.editorX + 18, bodyTop + 24 + index * EDITOR_LINE_HEIGHT, layout.editorWidth - 36);
        });
      }
      ctx.restore();
    },
    pointer: (x, y, event) => {
      pointerX = x;
      if (event.type !== 'pointerup' && event.type !== 'click') return false;
      if (actionAt(actions, x, y)) return true;
      const row = rows.find((candidate) => x >= candidate.x && x <= candidate.x + candidate.width && y >= candidate.y && y <= candidate.y + candidate.height);
      if (row) {
        selectedId = row.note.id;
        editorScroll = 0;
        ensureSelectedVisible();
        requestRender();
        return true;
      }
      const { width, height } = context.window.canvas;
      if (currentEditorBounds(x, y, width, height, notesLayout(width, Boolean(searchQuery)))) {
        edit();
        return true;
      }
      return false;
    },
    openKeyboard: edit,
    scroll: (deltaY) => {
      const { width } = context.window.canvas;
      const sidebar = notesLayout(width, Boolean(searchQuery)).sidebar;
      scrollContent(pointerX > 0 && pointerX < sidebar ? 'list' : 'editor', deltaY);
      return true;
    },
    suspend: () => {
      clearAutosaveTimer();
      if (hasUnsavedChanges()) void saveNow().catch(() => undefined);
    },
    resume: () => requestRender(),
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      interactionGeneration += 1;
      loadGeneration += 1;
      clearAutosaveTimer();
      actions.length = 0;
      rows.length = 0;
      if (hasUnsavedChanges()) void saveNow().catch(() => undefined);
    },
  };
}

function currentEditorBounds(x: number, y: number, width: number, height: number, layout: NotesLayout): boolean {
  return x >= layout.editorX && x <= width - 16 && y >= layout.toolbarHeight + 86 && y <= height - 16;
}

export const notesApplication: ApplicationDefinition = {
  id: 'notes',
  name: 'Notes',
  icon: '▤',
  color: '#b7f8de',
  description: 'Local-first multiline notes with IndexedDB autosave.',
  stereoSafe: true,
  create: createNotesApp,
};

export const notesApp = notesApplication;
