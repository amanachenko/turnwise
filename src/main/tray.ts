// The tray icon, its tooltip and its right-click menu (S13, from the 2026-11-19 redesign). The icon is drawn in
// code (tray-icon.ts) and cached, so a pulse or a fill step that comes back costs no drawing. Outlines follow the
// taskbar's light or dark theme, menu glyphs the menu's. The menu is rebuilt only when what it shows changes.
// A left click opens the panel (panel-window.ts, S14); there is no double- or middle-click action.

import { Menu, nativeImage, nativeTheme, Tray, type MenuItemConstructorOptions, type NativeImage, type Rectangle } from 'electron'
import type { ListeningAction, TrayIcon, TrayIconStyle } from '../core/tray-look'
import type { ZoneDurations } from '../core/zones'
import { appIconPng } from './app-icon'
import { budgetGlyphPng, menuGlyphPng, TRAY_SIZES, trayIconPng, type MenuGlyph } from './tray-icon'

export interface TrayBudget {
  id: string
  /** "Coach · 1:00 · amber 0:20 · red 0:40" */
  label: string
  /** "Coach · 1:00" */
  short: string
  zones: ZoneDurations
  active: boolean
}

export interface TrayModel {
  icon: TrayIcon
  style: TrayIconStyle
  /** Tooltip, first line: "Listening to Teams · 24 min". */
  status: string
  /** Tooltip, second line: "Last turn 0:45 · Coach 1:00". */
  turn: string
  /** The Listening item, and a problem with listening to show in the menu. */
  listening: { action: ListeningAction; problem: string | null }
  budgets: TrayBudget[]
  /** A settings problem to show in the menu. */
  notice: string | null
}

export interface TrayActions {
  setPreset(id: string): void
  setListening(on: boolean): void
  /** Settings, at the Turn budgets section. */
  editBudgets(): void
  openSettings(): void
  openLogs(): void
  quit(): void
}

/** Menu icons; e2e builds the menu without them. */
export interface MenuIcons {
  glyph(g: MenuGlyph): NativeImage
  budget(zones: ZoneDurations): NativeImage
}

/** Menu items are one line; keep long messages readable. */
function shorten(text: string, max = 90): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`
}

function image(png: (size: number) => Buffer): NativeImage {
  const img = nativeImage.createEmpty()
  for (const { scale, size } of TRAY_SIZES) {
    img.addRepresentation({ scaleFactor: scale, dataURL: `data:image/png;base64,${png(size).toString('base64')}` })
  }
  return img
}

/**
 * Problems first (greyed out), then: the Listening action · Turn budget ▸ · Settings… · Open log folder · Quit.
 * Start with Windows is in Settings only (from 0.3.6).
 */
export function trayMenu(m: TrayModel, a: TrayActions, icons?: MenuIcons): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = []
  if (m.listening.problem) items.push({ label: shorten(m.listening.problem), enabled: false })
  if (m.notice) items.push({ label: m.notice, enabled: false })
  if (items.length > 0) items.push({ type: 'separator' })
  const { action } = m.listening
  const active = m.budgets.find((b) => b.active)
  items.push(
    { label: action.label, icon: icons?.glyph(action.glyph), click: () => a.setListening(action.on) },
    { type: 'separator' },
    {
      label: active ? `Turn budget: ${active.short}` : 'Turn budget',
      icon: active && icons?.budget(active.zones),
      submenu: [
        ...m.budgets.map(
          (b): MenuItemConstructorOptions => ({
            label: b.label,
            type: 'radio',
            checked: b.active,
            icon: icons?.budget(b.zones),
            click: () => a.setPreset(b.id)
          })
        ),
        { type: 'separator' },
        { label: 'Edit budgets…', click: () => a.editBudgets() }
      ]
    },
    { type: 'separator' },
    { label: 'Settings…', icon: icons?.glyph('gear'), click: () => a.openSettings() },
    { label: 'Open log folder', click: () => a.openLogs() },
    { type: 'separator' },
    { label: 'Quit Turnwise', click: () => a.quit() }
  )
  return items
}

/** Images by key, dropping the oldest past `max` (a turn's fill steps and the two pulse steps stay in). */
class ImageCache {
  private readonly map = new Map<string, NativeImage>()

  constructor(private readonly max: number) {}

  get(key: string, make: () => NativeImage): NativeImage {
    let img = this.map.get(key)
    if (!img) {
      img = make()
      this.map.set(key, img)
      if (this.map.size > this.max) this.map.delete(this.map.keys().next().value!)
    }
    return img
  }
}

export class TrayUi {
  private readonly tray: Tray
  private readonly icons = new ImageCache(64)
  private readonly glyphs = new ImageCache(32)
  private last: TrayModel | null = null
  private iconKey = ''
  private menuKey = ''
  private tooltip = ''

  private summaryIcon: NativeImage | null = null

  constructor(
    private readonly actions: TrayActions,
    /** A left click (the icon's bounds): opens or closes the panel. Right click shows the menu. */
    onClick: (bounds: Rectangle) => void
  ) {
    this.tray = new Tray(this.trayImage({ kind: 'off' }, 'bubble', this.taskbarDark()))
    this.tray.on('click', (_e, bounds) => onClick(bounds))
    nativeTheme.on('updated', () => this.last && this.update(this.last))
  }

  /** Where the icon is (DIP); empty when Windows can't tell. */
  get bounds(): Rectangle {
    return this.tray.getBounds()
  }

  /** The taskbar's theme, which can differ from the apps' (Windows: "Choose your default Windows mode"). */
  private taskbarDark(): boolean {
    return nativeTheme.shouldUseDarkColorsForSystemIntegratedUI
  }

  private trayImage(icon: TrayIcon, style: TrayIconStyle, dark: boolean): NativeImage {
    const key = JSON.stringify([icon, style, dark])
    return this.icons.get(key, () => image((size) => trayIconPng(icon, style, dark, size)))
  }

  private menuIcons(dark: boolean): MenuIcons {
    return {
      glyph: (g) => this.glyphs.get(`${g}:${dark}`, () => image((size) => menuGlyphPng(g, dark, size))),
      budget: (z) => this.glyphs.get(`budget:${z.green}/${z.amber}/${z.red}`, () => image((size) => budgetGlyphPng(z, size)))
    }
  }

  update(m: TrayModel): void {
    this.last = m
    const dark = this.taskbarDark()
    const iconKey = JSON.stringify([m.icon, m.style, dark])
    if (iconKey !== this.iconKey) {
      this.iconKey = iconKey
      this.tray.setImage(this.trayImage(m.icon, m.style, dark))
    }
    const tooltip = `${m.status}\n${m.turn}`
    if (tooltip !== this.tooltip) {
      this.tooltip = tooltip
      this.tray.setToolTip(tooltip)
    }
    const menuDark = nativeTheme.shouldUseDarkColors
    const menuKey = JSON.stringify([m.listening, m.budgets, m.notice, menuDark])
    if (menuKey !== this.menuKey) {
      this.menuKey = menuKey
      this.tray.setContextMenu(Menu.buildFromTemplate(trayMenu(m, this.actions, this.menuIcons(menuDark))))
    }
  }

  /** A Windows notification. `summary`: the quiet one after a meeting, with the app icon. */
  notify(title: string, content: string, summary = false): void {
    if (!summary) {
      this.tray.displayBalloon({ title, content, iconType: 'info', respectQuietTime: true })
      return
    }
    this.summaryIcon ??= nativeImage.createFromBuffer(appIconPng(64))
    this.tray.displayBalloon({ title, content, icon: this.summaryIcon, noSound: true, respectQuietTime: true })
  }

  destroy(): void {
    this.tray.destroy()
  }
}
