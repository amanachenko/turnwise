// The stripe: a frameless, transparent, always-on-top, click-through window that never takes focus
// and is excluded from screen capture. The window is a band along one display edge (taller than the stripe,
// see overlayWindowHeight); the page paints the stripe flush with that edge and leaves the rest transparent.

import { BrowserWindow } from 'electron'
import { edgeBand, type Edge, type Rect } from '../core/display-rule'
import { preloadPath, rendererUrl } from './app-protocol'

export interface OverlayOptions {
  /** DIP bounds of the display to sit on. */
  display: Rect
  edge: Edge
  /** Window height in DIP (see overlayWindowHeight). */
  height: number
  contentProtection: boolean
  /** Extra query for the overlay page (e.g. `mode=demo`). */
  query?: string
}

export function createOverlayWindow(opts: OverlayOptions): BrowserWindow {
  const bounds = edgeBand(opts.display, opts.edge, opts.height)
  const win = new BrowserWindow({
    ...bounds,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    thickFrame: false,
    // WS_EX_TOOLWINDOW: never in Alt+Tab or the taskbar.
    type: 'toolbar',
    title: 'Turnwise stripe',
    webPreferences: {
      preload: preloadPath('overlay'),
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false
    }
  })
  win.setAlwaysOnTop(true, 'screen-saver')
  win.setIgnoreMouseEvents(true)
  win.setContentProtection(opts.contentProtection)
  win.once('ready-to-show', () => {
    win.showInactive()
    win.setBounds(bounds)
    // If Windows still enforced a taller minimum, stay flush with the edge at the height we got.
    const actual = win.getBounds()
    if (actual.height !== bounds.height) win.setBounds(edgeBand(opts.display, opts.edge, actual.height))
  })
  const query = [`edge=${opts.edge}`, opts.query].filter(Boolean).join('&')
  void win.loadURL(rendererUrl('overlay', query))
  return win
}
