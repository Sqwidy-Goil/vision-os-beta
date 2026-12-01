import { describe, expect, it, vi } from 'vitest';
import { registerAppServiceWorker } from '../src/core/serviceWorkerRegistration';

const LOCATION = 'https://sqwidy-goil.github.io/vision-os-beta/';
const BASE = '/vision-os-beta/';
const SCRIPT = 'https://sqwidy-goil.github.io/vision-os-beta/service-worker.js';

function registration(scope: string, scriptURL: string | null, waitingURL: string | null = null) {
  return {
    scope,
    active: scriptURL ? { scriptURL } : null,
    waiting: waitingURL ? { scriptURL: waitingURL } : null,
    installing: null,
    unregister: vi.fn(async () => true),
  };
}

function container(registrations: ReturnType<typeof registration>[]) {
  return {
    getRegistrations: vi.fn(async () => registrations),
    register: vi.fn(async () => undefined),
  } as unknown as ServiceWorkerContainer & {
    getRegistrations: ReturnType<typeof vi.fn>;
    register: ReturnType<typeof vi.fn>;
  };
}

describe('service worker registration on a shared Pages origin', () => {
  it('unregisters a stale ancestor-scope worker from another app', async () => {
    const stale = registration('https://sqwidy-goil.github.io/', 'https://sqwidy-goil.github.io/old-app-sw.js');
    const own = registration('https://sqwidy-goil.github.io/vision-os-beta/', SCRIPT);
    const serviceWorker = container([stale, own]);

    await registerAppServiceWorker(BASE, LOCATION, serviceWorker);

    expect(stale.unregister).toHaveBeenCalledOnce();
    expect(own.unregister).not.toHaveBeenCalled();
    expect(serviceWorker.register).toHaveBeenCalledWith(SCRIPT);
  });

  it('unregisters a foreign worker claiming our exact scope', async () => {
    const foreign = registration('https://sqwidy-goil.github.io/vision-os-beta/', 'https://sqwidy-goil.github.io/vision-os-beta/foreign.js');
    const serviceWorker = container([foreign]);

    await registerAppServiceWorker(BASE, LOCATION, serviceWorker);

    expect(foreign.unregister).toHaveBeenCalledOnce();
    expect(serviceWorker.register).toHaveBeenCalledWith(SCRIPT);
  });

  it('keeps sibling repository workers and our own pending worker', async () => {
    const sibling = registration('https://sqwidy-goil.github.io/other-app/', 'https://sqwidy-goil.github.io/other-app/sw.js');
    const own = registration('https://sqwidy-goil.github.io/vision-os-beta/', null, SCRIPT);
    const serviceWorker = container([sibling, own]);

    await registerAppServiceWorker(BASE, LOCATION, serviceWorker);

    expect(sibling.unregister).not.toHaveBeenCalled();
    expect(own.unregister).not.toHaveBeenCalled();
    expect(serviceWorker.register).toHaveBeenCalledWith(SCRIPT);
  });
});