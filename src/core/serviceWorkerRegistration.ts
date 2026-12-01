export async function registerAppServiceWorker(
  baseUrl: string,
  locationHref: string,
  serviceWorker: ServiceWorkerContainer,
): Promise<void> {
  const scope = new URL(baseUrl, locationHref).href;
  const script = new URL(`${baseUrl}service-worker.js`, locationHref).href;
  const registrations = await serviceWorker.getRegistrations();
  await Promise.all(registrations.map(async (registration) => {
    const owned = [registration.active, registration.waiting, registration.installing]
      .some((worker) => worker?.scriptURL === script);
    // GitHub Pages shares one origin across repositories: a stale ancestor-scope worker would serve another app's shell for our paths.
    if (!owned && scope.startsWith(registration.scope)) await registration.unregister();
  }));
  await serviceWorker.register(script);
}