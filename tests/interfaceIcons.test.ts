import { afterEach, describe, expect, it, vi } from 'vitest';
import { APPLICATIONS } from '../src/applications/registry';
import { createInterfaceIcon, drawInterfaceIcon, interfaceIconPath } from '../src/spatial/interfaceIcons';

afterEach(() => vi.unstubAllGlobals());

describe('shared vector interface icons', () => {
  it('provides deterministic paths for all applications and window controls', () => {
    const ids = [...APPLICATIONS.map((app) => app.id), 'close', 'minimize', 'maximize', 'mode', 'rotate', 'roll', 'depth', 'anchor'];
    for (const id of ids) {
      expect(interfaceIconPath(id)).toMatch(/^M/);
      if (id !== 'app-library') expect(interfaceIconPath(id)).not.toBe(interfaceIconPath('unknown'));
    }
    expect(interfaceIconPath('app-library')).toBe(interfaceIconPath('apps'));
  });

  it('shares exactly the same path between canvas and DOM without fetching assets', () => {
    const elements: Array<{ tag: string; attributes: Record<string, string> }> = [];
    vi.stubGlobal('document', {
      createElementNS: (_namespace: string, tag: string) => {
        const element = { tag, attributes: {} as Record<string, string>, setAttribute(name: string, value: string) { this.attributes[name] = value; }, append: vi.fn() };
        elements.push(element);
        return element;
      },
    });
    createInterfaceIcon('photos');
    expect(elements[0].attributes).toMatchObject({ viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    expect(elements[1].attributes.d).toBe(interfaceIconPath('photos'));
  });

  it('caches vector paths and restores canvas transforms after drawing', () => {
    const construct = vi.fn();
    vi.stubGlobal('Path2D', class { constructor(source: string) { construct(source); } });
    const context = { save: vi.fn(), restore: vi.fn(), translate: vi.fn(), scale: vi.fn(), stroke: vi.fn() } as unknown as CanvasRenderingContext2D;
    drawInterfaceIcon(context, 'camera', 20, 30, 48, '#fff');
    drawInterfaceIcon(context, 'camera', 40, 60, 24, '#fff');
    expect(construct).toHaveBeenCalledExactlyOnceWith(interfaceIconPath('camera'));
    expect(context.translate).toHaveBeenCalledWith(20, 30);
    expect(context.scale).toHaveBeenCalledWith(2, 2);
    expect(context.stroke).toHaveBeenCalledTimes(2);
    expect(context.save).toHaveBeenCalledTimes(2);
    expect(context.restore).toHaveBeenCalledTimes(2);
  });
});
