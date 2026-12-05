import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('../public/service-worker.js', import.meta.url), 'utf8');

describe('the offline shell installer', () => {
  it('bumps its cache name so devices pick up a new build', () => {
    expect(source).toMatch(/CACHE_NAME = `\$\{CACHE_PREFIX\}v\d+`/);
  });

  it('never uses addAll, whose failure would abort the whole install', () => {
    expect(source).not.toMatch(/cache\.addAll\(/);
  });

  it('fetches each shell file independently and tolerates failures', () => {
    expect(source).toMatch(/cache\.add\(url\)\.catch\(\(\) => undefined\)/);
  });

  it('keeps the large media out of the blocking install list', () => {
    const shell = source.match(/const APP_SHELL = \[([\s\S]*?)\];/)?.[1] || '';
    expect(shell).not.toMatch(/music\//);
    expect(source).toMatch(/LAZY_ASSETS = \[[^\]]*music\//);
  });

  it('caches the shell assets it is asked to serve, and never the API calls', () => {
    expect(source).toMatch(/CACHEABLE_ASSET = \/\^\(\?:assets\\\/\|icons\\\//);
    expect(source).toMatch(/request\.method !== 'GET'/);
  });
});
