// What the app's pages may do beyond showing themselves (G2). The pages are the app's own and it never loads anything
// from the network, so this is a second line: if a page ever misbehaved, it couldn't reach for more.
// - Only the pages registered with allowMedia (the hidden audio page) get the microphone, and only audio. Every other permission (camera, location, notifications, …) is refused for every page.
// - The same pages are the only ones whose speaker-loopback requests are answered (loopback.ts).
// - No window navigates away from its page, opens another window or embeds a <webview>. The settings window opens
//   https links in the browser (settings-window.ts).

import { app, session, webContents as WebContentsApi, type WebContents, type WebFrameMain } from 'electron'

const mediaPages = new WeakSet<WebContents>()

/** Lets this page use the microphone and the speaker loopback (main frame only). */
export function allowMedia(contents: WebContents): void {
  mediaPages.add(contents)
}

export function mayUseMedia(contents: WebContents | null | undefined): boolean {
  return contents != null && !contents.isDestroyed() && mediaPages.has(contents)
}

/** A request from this frame may use the microphone or the loopback: the main frame of an allowed page. */
export function frameMayUseMedia(frame: WebFrameMain | null): boolean {
  if (!frame || frame.parent !== null) return false
  return mayUseMedia(WebContentsApi.fromFrame(frame))
}

/** Must run once the app is ready, before any window opens. */
export function lockDown(): void {
  const ses = session.defaultSession
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    const types = 'mediaTypes' in details ? (details.mediaTypes ?? []) : []
    const audioOnly = types.length > 0 && types.every((t) => t === 'audio')
    // getUserMedia asks for 'media'. getDisplayMedia asks for 'display-capture' first (with audio and video), then
    // loopback.ts decides what it gets: the speaker sound, and a screen track the page stops at once.
    const allowed = (permission === 'media' && audioOnly) || permission === 'display-capture'
    callback(allowed && details.isMainFrame && mayUseMedia(contents))
  })
  // Synchronous checks, e.g. whether enumerateDevices may show device names.
  ses.setPermissionCheckHandler((contents, permission, _origin, details) => {
    return permission === 'media' && details.mediaType !== 'video' && details.isMainFrame && mayUseMedia(contents)
  })
  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-navigate', (e) => e.preventDefault())
    contents.on('will-attach-webview', (e) => e.preventDefault())
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  })
}
