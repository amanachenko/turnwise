// Where the stripe goes. Pure: Electron's `screen` data is mapped to DisplayInfo by the caller.

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface DisplayInfo {
  id: number
  /** DIP bounds, as Electron reports them. */
  bounds: Rect
  scaleFactor: number
  /** True for the laptop's built-in panel. */
  internal: boolean
}

export type Edge = 'top' | 'bottom'

export interface Placement {
  displayId: number
  edge: Edge
}

function physicalArea(d: DisplayInfo): number {
  return d.bounds.width * d.bounds.height * d.scaleFactor ** 2
}

/**
 * - One display only: its top edge (on a laptop that's next to the webcam).
 * - Otherwise: bottom edge of the largest external display (ties go to a non-primary one).
 * - Several displays but none flagged external: largest non-primary display, bottom edge.
 */
export function pickPlacement(displays: readonly DisplayInfo[], primaryId: number): Placement | null {
  const only = displays.length === 1 ? displays[0] : undefined
  if (only) return { displayId: only.id, edge: 'top' }
  const external = displays.filter((d) => !d.internal)
  const pool = external.length > 0 ? external : displays.filter((d) => d.id !== primaryId)
  const best = [...pool].sort(
    (a, b) => physicalArea(b) - physicalArea(a) || Number(a.id === primaryId) - Number(b.id === primaryId)
  )[0]
  return best ? { displayId: best.id, edge: 'bottom' } : null
}

/** Displays in a stable order: left to right, then top to bottom. */
export function canonicalOrder(displays: readonly DisplayInfo[]): DisplayInfo[] {
  return [...displays].sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y)
}

/**
 * Identifies a display arrangement (sizes, scales, positions), so a manual placement can be remembered per
 * setup: the home desk, the office, the laptop alone. Display ids aren't used; they can change on reconnect.
 */
export function setupKey(displays: readonly DisplayInfo[]): string {
  return canonicalOrder(displays)
    .map((d) => `${d.bounds.width}x${d.bounds.height}@${d.scaleFactor}${d.internal ? 'i' : ''}:${d.bounds.x},${d.bounds.y}`)
    .join('|')
}

/** A manual placement for one setup: the display's position in canonicalOrder, and the edge. */
export interface PlacementOverride {
  index: number
  edge: Edge
}

/** The remembered placement for this setup if there is one, else the automatic rule. */
export function resolvePlacement(
  displays: readonly DisplayInfo[],
  primaryId: number,
  overrides: Readonly<Record<string, PlacementOverride>>
): Placement | null {
  const o = overrides[setupKey(displays)]
  const d = o ? canonicalOrder(displays)[o.index] : undefined
  if (o && d) return { displayId: d.id, edge: o.edge }
  return pickPlacement(displays, primaryId)
}

/** The override that pins `placement` for this setup, or null if the display isn't in it. */
export function overrideFor(
  displays: readonly DisplayInfo[],
  placement: Placement
): { key: string; override: PlacementOverride } | null {
  const index = canonicalOrder(displays).findIndex((d) => d.id === placement.displayId)
  return index < 0 ? null : { key: setupKey(displays), override: { index, edge: placement.edge } }
}

/** A full-width band `height` DIP tall, flush with the given edge of `display`. */
export function edgeBand(display: Rect, edge: Edge, height: number): Rect {
  height = Math.max(1, Math.round(height))
  const y = edge === 'top' ? display.y : display.y + display.height - height
  return { x: display.x, y, width: display.width, height }
}

/** Room above the stripe for escalation (up to 24 px) and the overtime pill. */
export const OVERLAY_CONTENT_HEIGHT = 48

/**
 * Height (DIP) of the overlay window. Windows won't let a top-level window be shorter than its minimum
 * tracking height (~37 px at 100%), and computes it at the *primary* display's DPI. A shorter window grows,
 * spills onto the neighbouring display and takes that display's scale (seen in early tests: 6 px asked,
 * 64 physical px on a 175% laptop). So: at least 40 px scaled by primary/target, and never below the content.
 */
export function overlayWindowHeight(primaryScale: number, targetScale: number): number {
  return Math.max(OVERLAY_CONTENT_HEIGHT, Math.ceil((40 * primaryScale) / targetScale))
}
