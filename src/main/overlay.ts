// Owns the stripe window: picks the display and edge, recreates the window when the display setup changes,
// forwards stripe states to the page, and keeps it above the taskbar.

import { BrowserWindow, screen, type Display, type Rectangle } from 'electron'
import {
  overlayWindowHeight,
  resolvePlacement,
  type DisplayInfo,
  type Placement,
  type PlacementOverride
} from '../core/display-rule'
import type { StripeState } from '../core/stripe-state'
import { createOverlayWindow } from './overlay-window'

export interface OverlayTarget {
  display: Display
  placement: Placement
  /** Window height in DIP (see overlayWindowHeight). */
  windowHeight: number
  /** Changes whenever the window has to be rebuilt. */
  key: string
}

export function displayInfos(): { displays: DisplayInfo[]; primaryId: number } {
  return {
    displays: screen.getAllDisplays().map((d) => ({ id: d.id, bounds: d.bounds, scaleFactor: d.scaleFactor, internal: d.internal })),
    primaryId: screen.getPrimaryDisplay().id
  }
}

export function findTarget(overrides: Readonly<Record<string, PlacementOverride>>): OverlayTarget | null {
  const all = screen.getAllDisplays()
  const primary = screen.getPrimaryDisplay()
  const { displays, primaryId } = displayInfos()
  const placement = resolvePlacement(displays, primaryId, overrides)
  const display = placement && all.find((d) => d.id === placement.displayId)
  if (!placement || !display) return null
  const windowHeight = overlayWindowHeight(primary.scaleFactor, display.scaleFactor)
  const key = JSON.stringify([display.id, display.bounds, display.scaleFactor, primary.scaleFactor, placement.edge, windowHeight])
  return { display, placement, windowHeight, key }
}

const sameRect = (a: Rectangle, b: Rectangle): boolean =>
  Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 && Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1

export class Overlay {
  private win: BrowserWindow | null = null
  private loaded = false
  private state: StripeState | null = null
  private sentKey = ''
  private anchored: Rectangle | null = null
  target: OverlayTarget | null = null

  get window(): BrowserWindow | null {
    return this.win && !this.win.isDestroyed() ? this.win : null
  }

  /** (Re)places the window. Returns true if it was rebuilt. */
  place(overrides: Readonly<Record<string, PlacementOverride>>, contentProtection: boolean): boolean {
    const target = findTarget(overrides)
    const win = this.window
    if (win && target && target.key === this.target?.key) {
      win.setContentProtection(contentProtection)
      return false
    }
    this.destroy()
    this.target = target
    if (!target) return true
    const created = createOverlayWindow({
      display: target.display.bounds,
      edge: target.placement.edge,
      height: target.windowHeight,
      contentProtection,
      query: 'mode=live'
    })
    created.webContents.on('did-finish-load', () => {
      this.loaded = true
      if (this.state) created.webContents.send('overlay:state', this.state)
    })
    this.win = created
    return true
  }

  /** The page shows the stripe (it fades it out when hidden). */
  get shown(): boolean {
    return this.state?.visible === true
  }

  /** Passes a state to the page; a repeat of the last one is dropped (no message, no repaint). */
  send(state: StripeState): void {
    const key = JSON.stringify(state)
    if (key === this.sentKey) return
    const appears = state.visible && !this.shown
    this.sentKey = key
    this.state = state
    const win = this.window
    if (win && this.loaded) win.webContents.send('overlay:state', state)
    if (appears) this.reassertTopmost()
  }

  /**
   * Puts the stripe back on top. A taskbar under the stripe is also topmost, and clicking it raises it above
   * us (seen in early tests). If Windows moved or resized the window on the way, re-anchor it.
   */
  reassertTopmost(): void {
    const win = this.window
    if (!win || !win.isVisible()) return
    this.anchored ??= win.getBounds()
    win.moveTop()
    if (!sameRect(win.getBounds(), this.anchored)) win.setBounds(this.anchored)
  }

  destroy(): void {
    const win = this.window
    this.win = null
    this.loaded = false
    this.anchored = null
    win?.destroy()
  }
}
