export async function registerAppServiceWorker(
  baseUrl: string,
  locationHref: string,
  serviceWorker: ServiceWorkerContainer,
): Promise<ServiceWorkerRegistration | void> {
  const scope = new URL(baseUrl, locationHref).href;
  const script = new URL(`${baseUrl}service-worker.js`, locationHref).href;
  const registrations = await serviceWorker.getRegistrations();
  await Promise.all(registrations.map(async (registration) => {
    const owned = [registration.active, registration.waiting, registration.installing]
      .some((worker) => worker?.scriptURL === script);
    // GitHub Pages shares one origin across repositories: a stale ancestor-scope worker would serve another app's shell for our paths.
    if (!owned && scope.startsWith(registration.scope)) await registration.unregister();
  }));
  const registration = await serviceWorker.register(script);
  // A worker that is installing while this page runs means a new build is on its way; tell it
  // to take over at once so the reload below lands on the new bundle.
  registration?.installing?.addEventListener('statechange', function onChange(this: ServiceWorker) {
    if (this.state === 'installed') void registration.update().catch(() => undefined);
  });
  return registration;
}

/** Version baked into the running bundle by the build (see vite.config.ts). */
export function runningBuildVersion(doc?: Document): string {
  const scope = doc || (typeof document === 'undefined' ? null : document);
  return scope?.querySelector('meta[name="vision-build"]')?.getAttribute('content') || 'dev';
}

/**
 * Compares the running bundle with the one the server publishes.
 * Returns the server version when it is newer, otherwise null (offline, dev, or up to date).
 */
export async function findNewerBuild(
  baseUrl: string,
  locationHref: string,
  fetchImpl: typeof fetch = fetch,
  doc?: Document,
): Promise<string | null> {
  const running = runningBuildVersion(doc);
  if (!running || running === 'dev') return null;
  try {
    const response = await fetchImpl(new URL(`${baseUrl}version.json`, locationHref).href, { cache: 'no-store' });
    if (!response.ok) return null;
    const body = await response.json() as { version?: unknown };
    const published = typeof body.version === 'string' ? body.version : '';
    // Build ids are zero-padded timestamps, so a plain string compare orders them correctly.
    return published && published > running ? published : null;
  } catch {
    return null;
  }
}