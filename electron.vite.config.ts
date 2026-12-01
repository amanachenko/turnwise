import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'

// `npm run dist` builds with TT_DIST=1: the installed app leaves out the developer harnesses (e2e and perf). Every
// other build keeps them, since `npm run e2e` and `perf` run on out/.
const harness = process.env.TT_DIST !== '1'
const define = { __TT_HARNESS__: JSON.stringify(harness) }

// One preload per page, each exposing only that page's part of window.tt (src/preload/api.d.ts). Sandboxed preloads
// can't load other files, so each is built standalone.
const pages = ['overlay', 'settings', 'panel', 'audio', 'welcome']

export default defineConfig({
  main: { define },
  preload: {
    define,
    build: {
      isolatedEntries: true,
      rolldownOptions: { input: Object.fromEntries(pages.map((p) => [p, resolve(`src/preload/${p}.ts`)])) }
    }
  },
  renderer: {
    root: resolve('src/renderer'),
    // onnxruntime-web locates its .wasm via import.meta.url; pre-bundling would break that in dev.
    optimizeDeps: { exclude: ['onnxruntime-web'] },
    worker: { format: 'es' },
    build: {
      // The ONNX Runtime bundle is big by nature; it loads from disk, not the network.
      chunkSizeWarningLimit: 2000,
      rolldownOptions: {
        input: Object.fromEntries(pages.map((p) => [p, resolve(`src/renderer/${p}/index.html`)]))
      }
    }
  }
})
