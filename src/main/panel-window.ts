// The tray panel's window (S14): a small frameless window next to the tray, like Windows' own flyouts. A second click
// on the icon, Esc, or a click elsewhere (the window losing focus) closes it. What it shows comes from core/panel.ts.
//
// From S21 (0.3.13) the window is kept ready, hidden: the controller builds it a few seconds after start, and closing
// hides it. Until then it was built on each click and destroyed on close, and a click took a new renderer process
// starting, the page loading and measuring itself before anything showed: on a slow machine, worse during a call,
// that took long enough that a second click came, and that second click closed the half-built panel. Hidden,
// it costs one renderer process's memory and no CPU (nothing on the page moves while it is hidden, and main sends
// it nothing).
//
// Opening: main sends 'panel:open' with the state; the page draws it and answers 'panel:opened' with its height;
// main places the window against the taskbar and shows it. So it never shows stale content or the wrong size.

import { BrowserWindow, ipcMain, nativeTheme, screen, type IpcMainEvent, type Rectangle } from 'electron'
import { panelPosition, type PanelState } from '../core/panel'
import type { PanelAction } from '../preload/api'
import { preloadPath, rendererUrl } from './app-protocol'
import type { TrayActions } from './tray'

/** CSS px (DIP). */
export const PANEL_WIDTH = 340
/** The page's background before it paints (its --bg). */
const BACKGROUND = { light: '#ffffff', dark: '#262a31' }
/**
 * Clicking the tray icon while the panel is open takes the focus from it first, which closes it; the click that
 * follows mustn't open it again.
 */
const CLICK_AFTER_BLUR_MS = 300
/** Clicks soon after the one that opened the panel are ignored (the second click of a double click). */
const OPENING_MS = 400
/** A page that hasn't answered 'panel:open' by then: show the panel at its last height anyway. */
const SHOW_ANYWAY_MS = 500

const background = (): string => (nativeTheme.shouldUseDarkColors ? BACKGROUND.dark : BACKGROUND.light)

export class PanelWindow {
  private win: BrowserWindow | null = null
  private anchor: Rectangle = { x: 0, y: 0, width: 0, height: 0 }
  private clickedAt = 0
  private closedByBlurAt = 0
  /** A click asked for the panel, and it isn't shown yet. */
  private opening = false
  private shown = false
  private loaded = false
  /** The page still has to be told it is opening (it answers with its height). */
  private openPending = false
  private height = 0
  private showTimer: NodeJS.Timeout | null = null
  private state: PanelState | null = null
  private sent = ''
  /** Milliseconds from the last click that opened the panel to the panel showing (for e2e). */
  lastOpenMs: number | null = null
  /** Called when the panel opens or closes; while open, the controller sends it what to show (update). */
  onChange: (open: boolean) => void = () => {}

  constructor(
    private readonly actions: TrayActions,
    /** False for test runs: the panel opens without taking the keyboard from whatever the user is doing. */
    private readonly activate = true
  ) {
    const own = (e: IpcMainEvent): boolean => this.window !== null && e.sender === this.window.webContents
    const height = (h: unknown): h is number => typeof h === 'number' && Number.isFinite(h) && h > 0
    ipcMain.on('panel:opened', (e, h: unknown) => {
      if (own(e) && height(h)) this.reveal(h)
    })
    ipcMain.on('panel:size', (e, h: unknown) => {
      if (own(e) && height(h) && this.shown) this.fit(h)
    })
    ipcMain.on('panel:act', (e, action: unknown) => {
      if (own(e) && typeof action === 'object' && action !== null) this.act(action as PanelAction)
    })
    nativeTheme.on('updated', () => this.window?.setBackgroundColor(background()))
  }

  get window(): BrowserWindow | null {
    return this.win && !this.win.isDestroyed() ? this.win : null
  }

  /** Shown, or about to be: the controller sends it what to show. */
  get isOpen(): boolean {
    return this.window !== null && (this.shown || this.opening)
  }

  /** A click on the tray icon (`anchor`: the icon's bounds). */
  toggle(anchor: Rectangle): void {
    const now = Date.now()
    // While it opens, and just after, a click is the impatient or double click that asked for it.
    if (this.opening || (this.shown && now - this.clickedAt < OPENING_MS)) return
    if (this.shown) return this.close()
    if (now - this.closedByBlurAt < CLICK_AFTER_BLUR_MS) return
    this.open(anchor)
  }

  /** Builds the window, hidden, so that a click only has to show it. */
  prepare(): void {
    if (this.window) return
    this.loaded = false
    this.shown = false
    this.opening = false
    this.openPending = false
    this.height = 0
    this.sent = ''
    const win = new BrowserWindow({
      width: PANEL_WIDTH,
      height: 480,
      useContentSize: true,
      show: false,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      // WS_EX_TOOLWINDOW: not in Alt+Tab.
      type: 'toolbar',
      title: 'Turnwise',
      backgroundColor: background(),
      webPreferences: {
        preload: preloadPath('panel'),
        sandbox: true,
        contextIsolation: true,
        // A hidden page still lays out and answers 'panel:open' at once.
        backgroundThrottling: false
      }
    })
    win.setMenu(null)
    win.on('blur', () => {
      if (!this.shown) return
      this.closedByBlurAt = Date.now()
      this.close()
    })
    win.on('closed', () => {
      if (this.win !== win) return
      this.win = null
      const wasOpen = this.shown || this.opening
      this.shown = this.opening = this.openPending = false
      this.clearShowTimer()
      if (wasOpen) this.onChange(false)
    })
    // A crashed or killed page: drop the window; the next click builds a new one.
    win.webContents.on('render-process-gone', () => {
      if (!win.isDestroyed()) win.destroy()
    })
    win.webContents.once('did-finish-load', () => {
      this.loaded = true
      this.send()
    })
    this.win = win
    void win.loadURL(rendererUrl('panel'))
  }

  open(anchor: Rectangle): void {
    if (this.shown || this.opening) return
    // A tray that can't tell where its icon is: open where the click was.
    if (anchor.width <= 0 || anchor.height <= 0) {
      const p = screen.getCursorScreenPoint()
      anchor = { x: p.x, y: p.y, width: 1, height: 1 }
    }
    this.anchor = anchor
    this.clickedAt = Date.now()
    this.prepare()
    this.opening = true
    this.openPending = true
    this.sent = ''
    // The controller sends the state now (update), which tells the page to open.
    this.onChange(true)
    this.send()
  }

  /** Hides the panel; it stays ready for the next click. */
  close(): void {
    const win = this.window
    if (!win || !(this.shown || this.opening)) return
    this.shown = this.opening = this.openPending = false
    this.clearShowTimer()
    win.hide()
    this.onChange(false)
  }

  /** Gone for good (quitting). */
  destroy(): void {
    this.window?.destroy()
  }

  /** What to show; sent when it changes, while the panel is open. */
  update(state: PanelState): void {
    this.state = state
    this.send()
  }

  private send(): void {
    const win = this.window
    if (!win || !this.loaded || !this.state || !(this.shown || this.opening)) return
    const json = JSON.stringify(this.state)
    if (this.openPending) {
      this.openPending = false
      this.sent = json
      win.webContents.send('panel:open', this.state)
      this.clearShowTimer()
      this.showTimer = setTimeout(() => {
        this.showTimer = null
        if (this.opening && this.height > 0) this.reveal(this.height)
      }, SHOW_ANYWAY_MS)
      return
    }
    if (json === this.sent) return
    this.sent = json
    win.webContents.send('panel:state', this.state)
  }

  private clearShowTimer(): void {
    if (this.showTimer) clearTimeout(this.showTimer)
    this.showTimer = null
  }

  /** Sizes the window to the page and places it against the taskbar. */
  private fit(height: number): void {
    const win = this.window
    if (!win) return
    this.height = Math.ceil(height)
    const size = { width: PANEL_WIDTH, height: this.height }
    const display = screen.getDisplayMatching(this.anchor)
    const { x, y } = panelPosition(display, this.anchor, size)
    win.setContentBounds({ x, y, ...size })
  }

  /** The page has drawn what it is opening with: fit and show. */
  private reveal(height: number): void {
    const win = this.window
    if (!win || !this.opening) return
    this.clearShowTimer()
    this.fit(height)
    this.opening = false
    this.shown = true
    this.lastOpenMs = Date.now() - this.clickedAt
    if (this.activate) {
      win.show()
      win.focus()
    } else win.showInactive()
  }

  private act(a: PanelAction): void {
    switch (a.kind) {
      case 'listen':
        this.actions.setListening(a.on === true)
        return
      case 'preset':
        if (typeof a.id === 'string') this.actions.setPreset(a.id)
        return
      case 'settings':
        this.close()
        this.actions.openSettings()
        return
      case 'close':
        this.close()
        return
    }
  }
}
