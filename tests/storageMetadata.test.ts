import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalStorage } from '../src/core/storage';
import type { StoredFile } from '../src/types';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('IndexedDB file metadata listing', () => {
  it('uses a cursor and returns sorted metadata without Blob fields', async () => {
    const values: StoredFile[] = [
      { id: 'older', name: 'older.jpg', type: 'image/jpeg', size: 10, createdAt: 1, blob: new Blob(['old']) },
      { id: 'newer', name: 'newer.jpg', type: 'image/jpeg', size: 20, createdAt: 2, blob: new Blob(['new']) },
    ];
    const getAll = vi.fn();
    const openCursor = vi.fn();
    const transaction: {
      objectStore: ReturnType<typeof vi.fn>;
      oncomplete: (() => void) | null;
      onerror: (() => void) | null;
      onabort: (() => void) | null;
    } = {
      objectStore: vi.fn(() => ({ openCursor, getAll })),
      oncomplete: null,
      onerror: null,
      onabort: null,
    };
    const database = { transaction: vi.fn(() => transaction) };
    const openRequest: { result: typeof database; onsuccess: (() => void) | null } = { result: database, onsuccess: null };
    vi.stubGlobal('indexedDB', {
      open: vi.fn(() => {
        queueMicrotask(() => openRequest.onsuccess?.());
        return openRequest;
      }),
    });

    let index = 0;
    const cursorRequest: { result: unknown; onsuccess: (() => void) | null } = { result: null, onsuccess: null };
    openCursor.mockImplementation(() => {
      const advance = (): void => {
        if (index < values.length) {
          const value = values[index++];
          cursorRequest.result = { value, continue: () => queueMicrotask(advance) };
        } else {
          cursorRequest.result = null;
          queueMicrotask(() => transaction.oncomplete?.());
        }
        cursorRequest.onsuccess?.();
      };
      queueMicrotask(advance);
      return cursorRequest;
    });

    const storage = new LocalStorage();
    await expect(storage.listFileMetadata()).resolves.toEqual([
      { id: 'newer', name: 'newer.jpg', type: 'image/jpeg', size: 20, createdAt: 2 },
      { id: 'older', name: 'older.jpg', type: 'image/jpeg', size: 10, createdAt: 1 },
    ]);
    expect(openCursor).toHaveBeenCalledOnce();
    expect(getAll).not.toHaveBeenCalled();
  });
});
