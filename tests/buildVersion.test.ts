import { describe, expect, it, vi } from 'vitest';
import { findNewerBuild, runningBuildVersion } from '../src/core/serviceWorkerRegistration';

const LOCATION = 'https://sqwidy-goil.github.io/vision-os-beta/';
const BASE = '/vision-os-beta/';

function doc(version?: string) {
  return {
    querySelector: () => (version ? { getAttribute: () => version } : null),
  } as unknown as Document;
}

function respond(body: unknown, ok = true) {
  return vi.fn(async () => ({ ok, json: async () => body }) as unknown as Response);
}

describe('detecting a newer published build', () => {
  it('reads the build id baked into the page', () => {
    expect(runningBuildVersion(doc('20261202120000'))).toBe('20261202120000');
  });

  it('falls back to "dev" when the page carries no build id', () => {
    expect(runningBuildVersion(doc())).toBe('dev');
  });

  it('reports the published version when the server is ahead', async () => {
    const fetchImpl = respond({ version: '20261202130000' });
    await expect(findNewerBuild(BASE, LOCATION, fetchImpl as unknown as typeof fetch, doc('20261202120000'))).resolves.toBe('20261202130000');
  });

  it('stays quiet when the server serves the same build', async () => {
    const fetchImpl = respond({ version: '20261202120000' });
    await expect(findNewerBuild(BASE, LOCATION, fetchImpl as unknown as typeof fetch, doc('20261202120000'))).resolves.toBeNull();
  });

  it('never offers an older build after a rollback', async () => {
    const fetchImpl = respond({ version: '20261130090000' });
    await expect(findNewerBuild(BASE, LOCATION, fetchImpl as unknown as typeof fetch, doc('20261202120000'))).resolves.toBeNull();
  });

  it('survives being offline or a missing version file', async () => {
    const offline = vi.fn(async () => { throw new Error('offline'); });
    await expect(findNewerBuild(BASE, LOCATION, offline as unknown as typeof fetch, doc('20261202120000'))).resolves.toBeNull();
    const missing = respond({}, false);
    await expect(findNewerBuild(BASE, LOCATION, missing as unknown as typeof fetch, doc('20261202120000'))).resolves.toBeNull();
  });

  it('does nothing in development, where there is no build id', async () => {
    const fetchImpl = respond({ version: '20261202130000' });
    await expect(findNewerBuild(BASE, LOCATION, fetchImpl as unknown as typeof fetch, doc())).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
