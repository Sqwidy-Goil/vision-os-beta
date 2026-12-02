const ICON_PATHS: Record<string, string> = {
  home: 'M3 11 12 3 21 11 M5 10v11h5v-7h4v7h5V10',
  apps: 'M3 3h6v6H3Z M15 3h6v6h-6Z M3 15h6v6H3Z M15 15h6v6h-6Z',
  browser: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M3 12h18 M12 3c-5 5-5 13 0 18 M12 3c5 5 5 13 0 18',
  youtube: 'M5 5h14a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3Z M10 9l5 3-5 3Z',
  photos: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z M3 17l6-6 4 4 3-3 5 5 M16 7h.01',
  notes: 'M14 3H5v18h14v-9 M9 15l1-4 8-8 3 3-8 8Z M7 18h7',
  calculator: 'M5 2h14v20H5Z M8 6h8 M8 11h1 M15 11h1 M8 15h1 M15 15h1 M8 18h1 M15 18h1',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 6v6l4 2',
  spotify: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M7 9c3-1 7-1 10 1 M8 12c3-1 5-1 8 1 M9 15c2-.6 4-.6 6 .5',
  music: 'M9 17V5l11-2v12 M9 8l11-2 M9 17c0 4-6 5-6 2s6-5 6-2 M20 15c0 4-6 5-6 2s6-5 6-2',
  memory: 'M3 3h7v7H3Z M14 3h7v7h-7Z M3 14h7v7H3Z M14 14h7v7h-7Z',
  echo: 'M8 6v12 M12 3v18 M16 7v10 M4 10v4 M20 10v4',
  reflex: 'M13 2 4 14h7l-1 8 10-13h-7Z',
  camera: 'M3 7h5l2-3h4l2 3h5v13H3Z M16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  scanner: 'M3 8V3h5 M16 3h5v5 M21 16v5h-5 M8 21H3v-5 M12 7l5 3v5l-5 3-5-3v-5Z M7 10l5 3 5-3 M12 13v5',
  files: 'M3 6V4h7l2 3h9v13H3Z',
  settings: 'M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1Z M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  companion: 'M4 12a8 8 0 0 1 16 0 M7 12a5 5 0 0 1 10 0 M10 12a2 2 0 0 1 4 0 M12 12v9 M9 21h6',
  environments: 'M2 20 9 7l5 8 3-5 5 10Z M15 5a2 2 0 1 1 4 0 2 2 0 0 1-4 0',
  windows: 'M3 3h18v14H3Z M3 7h18 M7 21h14v-1',
  library: 'M3 4h5v17H3Z M11 4h4v17h-4Z M17 5l4-1 3 16-4 1Z',
  ai: 'M12 2l3 7 7 3-7 3-3 7-3-7-7-3 7-3Z',
  keyboard: 'M2 5h20v14H2Z M5 9h1 M9 9h1 M13 9h1 M17 9h1 M5 13h1 M9 13h1 M13 13h1 M17 13h1 M7 16h10',
  anchor: 'M12 8V3 M14 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0 M12 8v13 M5 11H2v3 M19 11h3v3 M2 11c0 13 20 13 20 0',
  follow: 'M3 8V3h5 M16 3h5v5 M21 16v5h-5 M8 21H3v-5 M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  reposition: 'M20 8a9 9 0 1 0 1 8 M20 3v5h-5',
  hide: 'M5 12h14',
  show: 'M4 4h16v16H4Z',
  exit: 'M10 4H3v16h7 M10 12h11 M17 8l4 4-4 4',
  hands: 'M8 12V5a1.5 1.5 0 0 1 3 0v6 M11 5V3a1.5 1.5 0 0 1 3 0v8 M14 6a1.5 1.5 0 0 1 3 0v6 M17 9a1.5 1.5 0 0 1 3 0v7c0 4-3 6-6 6h-2c-2 0-3-1-4-2l-5-6 2-2 3 3v-3',
  guide: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M9 9a3 3 0 1 1 5 2l-2 2 M12 17h.01',
  arrange: 'M8 4h8v16H8Z M4 6H1v12h3 M20 6h3v12h-3',
  previous: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  close: 'M6 6l12 12 M18 6 6 18',
  maximize: 'M3 9V3h6 M15 3h6v6 M21 15v6h-6 M9 21H3v-6',
  depth: 'M12 3v18 M8 7l4-4 4 4 M8 17l4 4 4-4',
  roll: 'M4 8a9 9 0 1 1-1 8 M4 3v5h5',
};

const ALIASES: Record<string, string> = {
  'app-library': 'apps', main: 'apps', video: 'youtube', controls: 'settings',
  'mode-cycle': 'windows', mode: 'windows', pin: 'anchor', recalibrate: 'reposition',
  rotate: 'reposition', minimize: 'hide',
};
const paths = new Map<string, Path2D>();

export function interfaceIconPath(id: string): string {
  return ICON_PATHS[ALIASES[id] ?? id] ?? ICON_PATHS.apps;
}

export function drawInterfaceIcon(context: CanvasRenderingContext2D, id: string, x: number, y: number, size: number, color = '#f4f6fa'): void {
  const source = interfaceIconPath(id);
  let path = paths.get(source);
  if (!path) {
    path = new Path2D(source);
    paths.set(source, path);
  }
  context.save();
  context.translate(x, y);
  context.scale(size / 24, size / 24);
  context.strokeStyle = color;
  context.lineWidth = 1.7;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.stroke(path);
  context.restore();
}

export function createInterfaceIcon(id: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.7');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', interfaceIconPath(id));
  svg.append(path);
  return svg;
}
