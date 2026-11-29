import type { ScanRecord, StoredFile } from '../types';

export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.style.display = 'none';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  globalThis.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadStoredFile(file: StoredFile): void {
  downloadBlob(file.blob, file.name);
}

export function downloadScan(scan: ScanRecord): void {
  downloadBlob(new Blob([JSON.stringify(scan, null, 2)], { type: 'application/json' }), `${scan.name}.json`);
}

export function mediaKind(type: string): 'image' | 'video' | 'audio' | 'other' {
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('audio/')) return 'audio';
  return 'other';
}
