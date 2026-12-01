// The settings window: one at a time, opened from the tray (the panel, the menu's Settings… and Edit budgets…) or by
// launching the app again. Changes apply as they're made (no Save button); the page gets a fresh snapshot whenever the
// config, the displays, the preview or a notice changes, including hand edits of config.json.

import { app, BrowserWindow, ipcMain, nativeImage, nativeTheme, screen, shell, type IpcMainInvokeEvent } from 'electron'
import { canonicalOrder, pickPlacement, resolvePlacement, setupKey } from '../core/display-rule'
import { applySettingsChange, type SettingsChange } from '../core/settings-change'
import { traceFileName } from '../core/trace'
import { appIconPng } from './app-icon'
import { preloadPath, rendererUrl } from './app-protocol'
import type { ConfigStore } from './config-store'
import type { Controller } from './controller'
import { MEETINGS_LOG, TURNS_LOG, type JsonlLog } from './logger'
import { displayInfos } from './overlay'
import type { SettingsDisplay, SettingsResult, SettingsSnapshot } from '../preload/api'

const PREVIEW_SPEEDS = new Set([1, 4])
/** Level meter updates while listening. */
const LEVEL_MS = 66

/** The app icon at the sizes a window's title bar and taskbar button use (also the welcome window's). */
export function windowIcon(): Electron.NativeImage {
  const img = nativeImage.createEmpty()
  for (const [scale, size] of [
    [1, 32],
    [1.5, 48],
    [2, 64]
  ] as const) {
    img.addRepresentation({ scaleFactor: scale, dataURL: `data:image/png;base64,${appIconPng(size).toString('base64')}` })
  }
  return img
}

export class SettingsWindow {
  private win: BrowserWindow | null = null
  private levelTimer: NodeJS.Timeout | null = null

  constructor(
    private readonly controller: Controller,
    private readonly store: ConfigStore,
    private readonly log: JsonlLog,
    /** False for test runs: the window appears without taking the keyboard from whatever the user is doing. */
    private readonly activate = true
  ) {
    const own = (e: IpcMainInvokeEvent): boolean => this.win !== null && !this.win.isDestroyed() && e.sender === this.win.webContents
    ipcMain.handle('settings:get', (e) => (own(e) ? this.snapshot() : null))
    ipcMain.handle('settings:change', (e, change: SettingsChange): SettingsResult => {
      if (!own(e)) return { ok: false, error: 'Not the settings window' }
      return this.change(change)
    })
    ipcMain.handle('settings:preview', (e, speed: unknown) => {
      if (!own(e)) return
      this.controller.preview(typeof speed === 'number' && PREVIEW_SPEEDS.has(speed) ? speed : null)
    })
    ipcMain.handle('settings:listen', (e, on: unknown) => {
      if (own(e)) this.controller.setListening(on === true)
    })
    ipcMain.handle('settings:open', (e, what: unknown) => {
      if (!own(e)) return
      if (what === 'logs') this.openLogs()
      else if (what === 'config') void shell.openPath(this.store.file)
    })
    store.onChange(() => this.push())
    store.onNotice(() => this.push())
    controller.onPreviewChange = () => this.push()
    controller.onListeningChange = () => this.push()
    // After the controller's 500 ms re-placement, so the snapshot shows where the stripe went.
    const later = (): void => void setTimeout(() => this.push(), 700)
    screen.on('display-added', later)
    screen.on('display-removed', later)
    screen.on('display-metrics-changed', later)
  }

  get window(): BrowserWindow | null {
    return this.win && !this.win.isDestroyed() ? this.win : null
  }

  /** `section`: scroll to it (the page's element id, e.g. "budgets"). */
  open(section?: string): void {
    const existing = this.window
    if (existing) {
      if (existing.isMinimized()) existing.restore()
      if (section) existing.webContents.send('settings:section', section)
      if (!this.activate) return existing.showInactive()
      existing.show()
      existing.focus()
      return
    }
    const win = new BrowserWindow({
      width: 600,
      height: 760,
      minWidth: 480,
      minHeight: 420,
      show: false,
      title: 'Turnwise settings',
      icon: windowIcon(),
      autoHideMenuBar: true,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1f24' : '#f3f4f6',
      webPreferences: { preload: preloadPath('settings'), sandbox: true, contextIsolation: true }
    })
    win.setMenu(null)
    win.once('ready-to-show', () => (this.activate ? win.show() : win.showInactive()))
    win.on('closed', () => {
      this.win = null
      if (this.levelTimer) clearInterval(this.levelTimer)
      this.levelTimer = null
      // A running preview shouldn't outlive the window.
      this.controller.preview(null)
    })
    // Links and new windows go to the browser, never inside the app (guard.ts keeps every window on its page).
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/.test(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
    this.win = win
    this.levelTimer = setInterval(() => {
      if (this.controller.voiceActive && !win.isDestroyed()) win.webContents.send('settings:level', this.controller.audio.level)
    }, LEVEL_MS)
    if (section) win.webContents.once('did-finish-load', () => win.webContents.send('settings:section', section))
    void win.loadURL(rendererUrl('settings'))
  }

  openLogs(): void {
    // Created up front, so "Open log folder" works before the first turn is logged.
    this.log.ensureDir()
    void shell.openPath(this.log.dir)
  }

  close(): void {
    this.window?.close()
  }

  private change(change: SettingsChange): SettingsResult {
    const { displays } = displayInfos()
    try {
      this.store.update((draft) => applySettingsChange(draft, change, setupKey(displays)))
      return { ok: true }
    } catch (e) {
      // Report the validation problem; the page re-syncs from the snapshot the store didn't change.
      this.push()
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  }

  private push(): void {
    const win = this.window
    if (win) win.webContents.send('settings:snapshot', this.snapshot())
  }

  snapshot(): SettingsSnapshot {
    const c = this.store.config
    const { displays, primaryId } = displayInfos()
    const all = screen.getAllDisplays()
    const ordered = canonicalOrder(displays)
    const key = setupKey(displays)
    const placement = resolvePlacement(displays, primaryId, c.placement.overrides)
    const list: SettingsDisplay[] = ordered.map((d, index) => {
      const e = all.find((x) => x.id === d.id)
      const physical = `${Math.round(d.bounds.width * d.scaleFactor)}×${Math.round(d.bounds.height * d.scaleFactor)}`
      const label = e?.label || (d.internal ? 'Built-in display' : `Display ${index + 1}`)
      return {
        index,
        label,
        detail: [physical, `${Math.round(d.scaleFactor * 100)}%`, d.internal ? 'built-in' : null, d.id === primaryId ? 'main display' : null]
          .filter(Boolean)
          .join(' · ')
      }
    })
    const at = placement ? ordered.findIndex((d) => d.id === placement.displayId) : -1
    const auto = pickPlacement(displays, primaryId)
    const autoAt = auto ? ordered.findIndex((d) => d.id === auto.displayId) : -1
    return {
      platform: process.platform,
      config: c,
      displays: list,
      placement: placement && at >= 0 ? { index: at, edge: placement.edge, pinned: (c.placement.overrides[key]?.index ?? Infinity) < ordered.length } : null,
      automatic: auto && autoAt >= 0 ? { index: autoAt, edge: auto.edge } : null,
      listening: this.controller.listeningInfo(),
      meeting: this.controller.meetingInfo(),
      devices: this.controller.audio.devices,
      autostart: this.controller.autostart.status(),
      preview: this.controller.previewSpeed,
      notice: this.controller.configNotice,
      paths: {
        config: this.store.file,
        logs: this.log.dir,
        turns: this.log.file(TURNS_LOG),
        meetings: this.log.file(MEETINGS_LOG),
        trace: this.log.file(traceFileName(Date.now()))
      },
      version: app.getVersion()
    }
  }
}
