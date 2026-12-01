// Serves the built renderer from app://renderer/… instead of file://, so pages get a proper secure origin
// (fetch, AudioWorklet modules and WASM all work, and CSP 'self' means something).

import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, net, protocol } from 'electron'

const SCHEME = 'app'
const HOST = 'renderer'

/** Must run before the app is ready. */
export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }
  ])
}

export function handleAppProtocol(): void {
  const root = resolve(join(__dirname, '../renderer'))
  protocol.handle(SCHEME, (request) => {
    const url = new URL(request.url)
    if (url.host !== HOST) return new Response('not found', { status: 404 })
    const file = resolve(root, `.${decodeURIComponent(url.pathname)}`)
    if (!file.startsWith(root + sep)) return new Response('forbidden', { status: 403 })
    return net.fetch(pathToFileURL(file).toString())
  })
}

export type PreloadPage = 'overlay' | 'settings' | 'panel' | 'audio' | 'welcome'

/** A page's own preload script (src/preload/<page>.ts): it exposes only that page's part of window.tt. */
export function preloadPath(page: PreloadPage): string {
  return join(__dirname, '../preload', `${page}.js`)
}

/** URL of a renderer page: the Vite dev server in `npm run dev`, app://renderer/ otherwise. */
export function rendererUrl(page: string, query = ''): string {
  const devUrl = process.env.ELECTRON_RENDERER_URL
  const base = !app.isPackaged && devUrl ? devUrl : `${SCHEME}://${HOST}`
  return `${base}/${page}/index.html${query ? `?${query}` : ''}`
}
