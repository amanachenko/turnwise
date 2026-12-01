// The welcome window (from 0.4.2; core/welcome.ts): what Turnwise does and what it uses, Start with Windows and the
// speaker sound. index.ts opens it at start until it is answered. Its button saves both choices; closing it saves
// nothing, so it comes back at the next start, and timing works meanwhile. The page sizes the window to fit, then
// main shows it, centred.

import { BrowserWindow, ipcMain, nativeTheme, screen, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { platformWords } from '../core/platform-words'
import { answerWelcome, welcomeAppsLine, welcomeChoices, type WelcomeChoices, type WelcomeInfo } from '../core/welcome'
import { preloadPath, rendererUrl } from './app-protocol'
import type { ConfigStore } from './config-store'
import { windowIcon } from './settings-window'

/** Content width (CSS px); the height comes from the page, up to what the screen has room for (the page scrolls
 *  beyond that). */
export const WELCOME_WIDTH = 560
/** Room left for the title bar and a margin (px). */
const SCREEN_MARGIN = 80

const isChoices = (v: unknown): v is WelcomeChoices => {
  const c = v as WelcomeChoices | null
  return typeof c === 'object' && c !== null && typeof c.autostart === 'boolean' && typeof c.speakerSound === 'boolean'
}

export class WelcomeWindow {
  private win: BrowserWindow | null = null
  /** False when e2e opens it: loaded, never shown. */
  private visible = true

  constructor(private readonly store: ConfigStore) {
    const own = (e: IpcMainEvent | IpcMainInvokeEvent): boolean => this.win !== null && !this.win.isDestroyed() && e.sender === this.win.webContents
    ipcMain.handle('welcome:get', (e) => (own(e) ? this.info() : null))
    ipcMain.on('welcome:ready', (e, height: unknown) => {
      if (own(e) && typeof height === 'number' && Number.isFinite(height)) this.fit(height)
    })
    ipcMain.on('welcome:answer', (e, choices: unknown) => {
      if (!own(e) || !isChoices(choices)) return
      this.store.update((draft) => answerWelcome(draft, { autostart: choices.autostart, speakerSound: choices.speakerSound }))
      this.close()
    })
  }

  get window(): BrowserWindow | null {
    return this.win && !this.win.isDestroyed() ? this.win : null
  }

  /** `visible` false: load the page without ever showing the window (e2e). */
  open(visible = true): void {
    if (this.window) return
    this.visible = visible
    const win = new BrowserWindow({
      width: WELCOME_WIDTH,
      height: 600,
      useContentSize: true,
      resizable: false,
      maximizable: false,
      fullscreenable: false,
      show: false,
      title: 'Welcome to Turnwise',
      icon: windowIcon(),
      autoHideMenuBar: true,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1f24' : '#f3f4f6',
      webPreferences: { preload: preloadPath('welcome'), sandbox: true, contextIsolation: true }
    })
    win.setMenu(null)
    win.on('closed', () => {
      if (this.win === win) this.win = null
    })
    this.win = win
    void win.loadURL(rendererUrl('welcome'))
  }

  close(): void {
    this.window?.close()
  }

  private info(): WelcomeInfo {
    const c = this.store.config
    return { apps: welcomeAppsLine(c), autostartLabel: platformWords(process.platform).autostart, choices: welcomeChoices(c) }
  }

  private fit(height: number): void {
    const win = this.window
    if (!win) return
    const room = screen.getDisplayMatching(win.getBounds()).workArea.height - SCREEN_MARGIN
    win.setContentSize(WELCOME_WIDTH, Math.max(200, Math.min(room, Math.ceil(height))))
    win.center()
    if (this.visible && !win.isVisible()) win.show()
  }
}
