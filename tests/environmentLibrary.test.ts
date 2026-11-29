import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CustomEnvironment, StoredFile, StoredFileMetadata } from '../src/types';

const backend = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  listFileMetadata: vi.fn(),
  getFile: vi.fn(),
  putFile: vi.fn(),
  deleteFile: vi.fn(),
}));

vi.mock('../src/core/storage', () => ({ storage: backend }));

const createObjectURL = vi.fn((blob: Blob) => `blob:${(blob as Blob & { name?: string }).name ?? 'object'}`);
const revokeObjectURL = vi.fn();

function metadata(id: string, size = 1024): StoredFileMetadata {
  return { id, name: `${id}.jpg`, type: 'image/jpeg', size, createdAt: 1 };
}

function environment(id: string, fileId: string, size?: number): CustomEnvironment {
  return { id: `custom:${id}`, name: id, fileId, width: 2048, height: 1024, size, createdAt: 1 };
}

function stored(id: string): StoredFile {
  const file = metadata(id);
  return { ...file, blob: Object.assign(new Blob(['image'], { type: file.type }), { name: id }) };
}

beforeEach(() => {
  vi.resetModules();
  backend.get.mockReset().mockResolvedValue([]);
  backend.set.mockReset().mockResolvedValue(undefined);
  backend.listFileMetadata.mockReset().mockResolvedValue([]);
  backend.getFile.mockReset().mockResolvedValue(undefined);
  backend.putFile.mockReset();
  backend.deleteFile.mockReset().mockResolvedValue(undefined);
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  vi.stubGlobal('URL', class TestURL extends URL {
    static createObjectURL = createObjectURL;
    static revokeObjectURL = revokeObjectURL;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('panorama library memory bounds', () => {
  it('initializes metadata without reading or retaining panorama blobs', async () => {
    backend.get.mockResolvedValue([environment('one', 'file-one')]);
    backend.listFileMetadata.mockResolvedValue([metadata('file-one', 4096)]);
    const library = await import('../src/core/environments');

    await library.initializePanoramaLibrary();

    expect(backend.getFile).not.toHaveBeenCalled();
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(backend.set).toHaveBeenCalledWith('custom-environments:v1', [
      expect.objectContaining({ id: 'custom:one', size: 4096 }),
    ]);
  });

  it('loads only the selected panorama and revokes the previous object URL', async () => {
    backend.get.mockResolvedValue([environment('one', 'file-one'), environment('two', 'file-two')]);
    backend.listFileMetadata.mockResolvedValue([metadata('file-one'), metadata('file-two')]);
    backend.getFile.mockImplementation(async (id: string) => stored(id));
    const library = await import('../src/core/environments');
    await library.initializePanoramaLibrary();

    await expect(library.ensurePanoramaUrl('custom:one')).resolves.toBe('blob:file-one');
    await expect(library.ensurePanoramaUrl('custom:two')).resolves.toBe('blob:file-two');

    expect(backend.getFile).toHaveBeenCalledTimes(2);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:file-one');
    library.releasePanoramaUrls();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:file-two');
  });

  it('rejects imports at the count limit before decoding or storing a file', async () => {
    const records = Array.from({ length: 12 }, (_, index) => environment(`p-${index}`, `file-${index}`, 1));
    backend.get.mockResolvedValue(records);
    backend.listFileMetadata.mockResolvedValue(records.map((record) => metadata(record.fileId, 1)));
    const ImageConstructor = vi.fn();
    vi.stubGlobal('Image', ImageConstructor);
    const library = await import('../src/core/environments');

    await expect(library.importPanorama(new File(['image'], 'panorama.jpg', { type: 'image/jpeg' })))
      .rejects.toThrow('Keep at most 12 custom panoramas');
    expect(ImageConstructor).not.toHaveBeenCalled();
    expect(backend.putFile).not.toHaveBeenCalled();
  });

  it('rejects imports above the aggregate byte limit before decoding', async () => {
    backend.get.mockResolvedValue([environment('one', 'file-one', 128 * 1024 * 1024)]);
    backend.listFileMetadata.mockResolvedValue([metadata('file-one', 128 * 1024 * 1024)]);
    const ImageConstructor = vi.fn();
    vi.stubGlobal('Image', ImageConstructor);
    const library = await import('../src/core/environments');

    await expect(library.importPanorama(new File(['image'], 'panorama.jpg', { type: 'image/jpeg' })))
      .rejects.toThrow('128 MB in total');
    expect(ImageConstructor).not.toHaveBeenCalled();
    expect(backend.putFile).not.toHaveBeenCalled();
  });

  it('rejects panoramas above the decoded pixel budget', async () => {
    class LargeImage {
      naturalWidth = 10_000;
      naturalHeight = 5_000;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('Image', LargeImage);
    const library = await import('../src/core/environments');

    await expect(library.importPanorama(new File(['image'], 'panorama.jpg', { type: 'image/jpeg' })))
      .rejects.toThrow('40 megapixels');
    expect(backend.putFile).not.toHaveBeenCalled();
  });
});
