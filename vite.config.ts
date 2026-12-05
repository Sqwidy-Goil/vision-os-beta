import { defineConfig, type Plugin } from 'vite';

/**
 * Writes dist/version.json and injects the same value into the page as VM_BUILD.
 *
 * A home-screen PWA on iOS can keep running an old bundle for days while the worker in the
 * background downloads a new one. This lets the app compare what it is running with what the
 * server has and offer a single, explicit "reload to update" instead of silently staying stale.
 */
function buildVersion(): Plugin {
  const version = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  return {
    name: 'vision-build-version',
    apply: 'build',
    transformIndexHtml() {
      return [{ tag: 'meta', attrs: { name: 'vision-build', content: version }, injectTo: 'head-prepend' }];
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ version, builtAt: new Date().toISOString() }) });
    },
  };
}

export default defineConfig({
  plugins: [buildVersion()],
  base: process.env.VITE_BASE_PATH || '/VISI0N-OS-BETA/',
  build: {
    target: ['safari16'],
    // Source maps are 5 MB of .map files on Pages and are useless to the device; keep them
    // for local debugging only.
    sourcemap: process.env.VITE_SOURCEMAP === '1',
    assetsInlineLimit: 4096,
    rollupOptions: {
      output: {
        manualChunks: (id) => id.includes('/node_modules/three/') ? 'three' : undefined,
      },
    },
  },
});
