import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const worker = readFileSync(new URL('../public/service-worker.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

/** Files the offline shell lists, as relative paths inside the site. */
const shell = [...(worker.match(/const APP_SHELL = \[([\s\S]*?)\];/)?.[1] || '').matchAll(/'\.\/([^']+)'/g)]
  .map((match) => match[1])
  .filter((path) => !path.includes('${'));

describe('the offline shell matches what the build actually ships', () => {
  it('lists the entry point and the icons', () => {
    expect(shell).toContain('index.html');
    expect(shell).toContain('manifest.webmanifest');
    expect(shell).toContain('offline.html');
  });

  it('lists the hand model and every wasm variant the app may request', () => {
    expect(shell).toContain('models/hand_landmarker.task');
    const variants = worker.match(/WASM_VARIANTS = \[([^\]]+)\]/)?.[1] || '';
    expect(variants).toContain('vision_wasm_internal');
    expect(variants).toContain('vision_wasm_nosimd_internal');
  });

  it('never lists a build-hashed asset, which changes on every deploy', () => {
    expect(shell.filter((path) => /assets\/[^/]*-[A-Za-z0-9_]{8}\./.test(path))).toEqual([]);
  });

  it('registers from the module entry point only in production', () => {
    expect(html).toMatch(/<script type="module" src="\/src\/main\.ts"><\/script>/);
    expect(html).not.toMatch(/service-worker\.js/);
  });
});
