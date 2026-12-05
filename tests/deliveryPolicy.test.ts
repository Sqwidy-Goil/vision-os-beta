import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const workerSource = readFileSync(new URL('../public/service-worker.js', import.meta.url), 'utf8');
const htmlSource = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
/** Cache name the worker actually uses, read from its source: bumping it never needs an edit here. */
const currentCacheName = workerSource.match(/CACHE_NAME = `\$\{CACHE_PREFIX\}(v\d+)`/)?.[1] || 'v1';

function basicResponse(body: string, cacheControl: string): Response {
  const response = new Response(body, { status: 200, headers: { 'cache-control': cacheControl } });
  Object.defineProperty(response, 'type', { value: 'basic' });
  return response;
}

function loadWorker() {
  const listeners = new Map<string, (event: unknown) => void>();
  const stored = new Map<string, Response>();
  const cachePuts: Array<{ cache: string; request: string; response: Response }> = [];
  const cacheDeletes: string[] = [];
  const fetchMock = vi.fn();
  const cacheApi = {
    addAll: vi.fn(async () => undefined),
    match: vi.fn(async (request: Request | string) => stored.get(typeof request === 'string' ? request : request.url)),
  };
  const caches = {
    open: vi.fn(async (name: string) => ({
      ...cacheApi,
      put: vi.fn(async (request: Request | string, response: Response) => {
        const key = typeof request === 'string' ? request : request.url;
        stored.set(key, response.clone());
        cachePuts.push({ cache: name, request: key, response });
      }),
    })),
    // The current cache is derived from the worker source, so bumping CACHE_NAME for a release
    // never needs an edit here; the older entries stay to prove they get evicted.
    keys: vi.fn(async () => ['vision-os-beta-v11', 'vision-os-beta-v12', 'vision-os-beta-v13', 'vision-os-beta-v14', 'vision-os-beta-v15', 'vision-os-beta-v17', 'vision-os-beta-v18', 'vision-os-beta-' + currentCacheName, 'another-app-cache']),
    delete: vi.fn(async (name: string) => {
      cacheDeletes.push(name);
      return true;
    }),
    match: cacheApi.match,
  };
  const self = {
    location: new URL('https://example.test/VISI0N-OS-BETA/service-worker.js'),
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    skipWaiting: vi.fn(async () => undefined),
    clients: { claim: vi.fn(async () => undefined) },
  };

  runInNewContext(workerSource, { self, caches, fetch: fetchMock, URL, Request, Response });
  return { listeners, cacheApi, caches, cachePuts, cacheDeletes, fetchMock, self };
}

async function dispatchFetch(worker: ReturnType<typeof loadWorker>, request: Request) {
  let handled = false;
  let responsePromise: Promise<Response> | undefined;
  const pending: Promise<unknown>[] = [];
  worker.listeners.get('fetch')?.({
    request,
    respondWith: (response: Promise<Response>) => {
      handled = true;
      responsePromise = response;
    },
    waitUntil: (promise: Promise<unknown>) => pending.push(promise),
  });
  if (!responsePromise) return { handled, response: undefined };
  const response = await responsePromise;
  await Promise.all(pending);
  return { handled, response };
}

async function dispatchActivate(worker: ReturnType<typeof loadWorker>): Promise<void> {
  let pending: Promise<unknown> | undefined;
  worker.listeners.get('activate')?.({ waitUntil: (promise: Promise<unknown>) => { pending = promise; } });
  await pending;
}

describe('service-worker privacy boundaries', () => {
  it('ignores cross-origin, private API, and no-store requests', async () => {
    const worker = loadWorker();
    const requests = [
      new Request('https://www.youtube-nocookie.com/embed/video-1'),
      new Request('https://example.test/VISI0N-OS-BETA/api/private'),
      new Request('https://example.test/VISI0N-OS-BETA/assets/index.js', { headers: { 'cache-control': 'no-store' } }),
    ];

    for (const request of requests) expect((await dispatchFetch(worker, request)).handled).toBe(false);
    expect(worker.fetchMock).not.toHaveBeenCalled();
    expect(worker.cachePuts).toHaveLength(0);
  });

  it('caches allowlisted assets and serves the cached copy without another request', async () => {
    const worker = loadWorker();
    const request = new Request('https://example.test/VISI0N-OS-BETA/assets/index.js');
    worker.fetchMock.mockResolvedValue(basicResponse('asset', 'public, max-age=31536000'));

    const first = await dispatchFetch(worker, request);
    const second = await dispatchFetch(worker, request);

    expect(first.response?.status).toBe(200);
    expect(second.response?.status).toBe(200);
    expect(worker.fetchMock).toHaveBeenCalledOnce();
    expect(worker.cachePuts).toHaveLength(1);
    expect(worker.cachePuts[0].cache).toBe('vision-os-beta-' + currentCacheName);
  });

  it.each(['no-store', 'private'])('does not cache responses marked %s', async (cacheControl) => {
    const worker = loadWorker();
    const request = new Request('https://example.test/VISI0N-OS-BETA/assets/index.js');
    worker.fetchMock.mockResolvedValue(basicResponse('sensitive', cacheControl));

    const result = await dispatchFetch(worker, request);

    expect(result.response?.status).toBe(200);
    expect(worker.cachePuts).toHaveLength(0);
  });

  it('removes only obsolete VISI0N OS caches during activation', async () => {
    const worker = loadWorker();

    await dispatchActivate(worker);

    // Every VISI0N OS cache except the current one goes; other apps' caches are left alone.
    expect(worker.cacheDeletes).toEqual(['vision-os-beta-v11', 'vision-os-beta-v12', 'vision-os-beta-v13', 'vision-os-beta-v14', 'vision-os-beta-v15', 'vision-os-beta-v17', 'vision-os-beta-v18'].filter((name) => name !== 'vision-os-beta-' + currentCacheName));
    expect(worker.self.clients.claim).toHaveBeenCalledOnce();
  });
});

describe('delivery CSP', () => {
  it('keeps scripts local while allowing HTTPS video frames and required API connections', () => {
    const content = htmlSource.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1];
    expect(content).toBeDefined();
    const directives = new Map(content!.split(';').map((directive) => {
      const [name, ...sources] = directive.trim().split(/\s+/);
      return [name, sources];
    }));

    expect(directives.get('default-src')).toEqual(["'self'"]);
    expect(directives.get('script-src')).toEqual(["'self'"]);
    expect(directives.get('worker-src')).toEqual(["'self'", 'blob:']);
    expect(directives.get('frame-src')).toEqual(['https:']);
    expect(directives.get('object-src')).toEqual(["'none'"]);
    expect(directives.get('base-uri')).toEqual(["'self'"]);
    expect(directives.get('form-action')).toEqual(["'self'"]);
    expect(directives.get('connect-src')).toEqual(expect.arrayContaining([
      "'self'",
      'https://www.googleapis.com',
      'https://accounts.spotify.com',
      'https://api.spotify.com',
      'https://api.openai.com',
    ]));
    expect(directives.get('script-src')).not.toContain("'unsafe-eval'");
  });
});
