// Tray and menu icons, drawn in code and encoded as PNG: no image files, no native modules. Kept free of Electron
// imports so it can be unit-tested; tray.ts wraps the PNGs in nativeImages.
//
// Shapes are in unit coordinates (0..1 across the icon), painted in order like a canvas (each layer covers some
// points with a colour; an erasing layer clears them) and sampled 4×4 per pixel for smooth edges. The geometry is
// the proposal page's (2026-11-19): the bubble is a rounded rectangle with a tail at the lower left.

import { deflateSync } from 'node:zlib'
// Type imports only: `npm run icons` runs app-icon.ts, which uses encodePng, under plain Node.
import type { TrayIcon, TrayIconStyle } from '../core/tray-look'
import type { ZoneDurations, ZoneName } from '../core/zones'

type Rgb = readonly [number, number, number]
type Pt = readonly [number, number]

export const ZONE_RGB: Record<ZoneName, Rgb> = {
  green: [0x2e, 0xcc, 0x71],
  amber: [0xf5, 0xa6, 0x23],
  red: [0xe7, 0x4c, 0x3c]
}
const WHITE: Rgb = [0xff, 0xff, 0xff]
/** Outlines on a light taskbar or menu, and the "!" on the amber badge. */
const INK: Rgb = [0x1b, 0x1b, 0x1b]

/** The icon's opacity while listening starts. */
export const STARTING_OPACITY = 0.5

/** Outlines follow the taskbar (tray icon) or the menu (menu glyphs): white on dark, near-black on light. */
export const foreground = (dark: boolean): Rgb => (dark ? WHITE : INK)

/** Sizes (px) for the scale factors Windows uses for tray and menu icons (100 % … 200 %). */
export const TRAY_SIZES: readonly { scale: number; size: number }[] = [
  { scale: 1, size: 16 },
  { scale: 1.25, size: 20 },
  { scale: 1.5, size: 24 },
  { scale: 1.75, size: 28 },
  { scale: 2, size: 32 }
]

// ---- PNG ----

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

/** Encodes straight (non-premultiplied) RGBA pixels as a PNG. */
export function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8 // bit depth
  header[9] = 6 // RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0 // filter: none
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', new Uint8Array(0))
  ])
}

// ---- shapes ----

/** Whether a point (unit coordinates) is covered. */
type Cover = (x: number, y: number) => boolean

interface Layer {
  cover: Cover
  /** Paint (omitted when erasing). */
  rgb?: Rgb
  alpha?: number
  /** Clears what's under it (canvas `destination-out`). */
  erase?: boolean
}

const circle =
  (cx: number, cy: number, r: number): Cover =>
  (x, y) =>
    (x - cx) ** 2 + (y - cy) ** 2 <= r * r

const rect =
  (x0: number, y0: number, w: number, h: number): Cover =>
  (x, y) =>
    x >= x0 && x <= x0 + w && y >= y0 && y <= y0 + h

function roundRect(x0: number, y0: number, x1: number, y1: number, r: number): Cover {
  return (x, y) => {
    if (x < x0 || x > x1 || y < y0 || y > y1) return false
    const dx = Math.max(x0 + r - x, 0, x - (x1 - r))
    const dy = Math.max(y0 + r - y, 0, y - (y1 - r))
    return dx * dx + dy * dy <= r * r
  }
}

function inPolygon(pts: readonly Pt[], x: number, y: number): boolean {
  let inside = false
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i]!
    const [xj, yj] = pts[j]!
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

/** Squared distance from (x, y) to the segment a–b. */
function segmentDist2(x: number, y: number, a: Pt, b: Pt): number {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const len2 = dx * dx + dy * dy
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / len2))
  return (x - a[0] - t * dx) ** 2 + (y - a[1] - t * dy) ** 2
}

const polygon =
  (pts: readonly Pt[]): Cover =>
  (x, y) =>
    inPolygon(pts, x, y)

/** A line of `width` along a closed polygon (round joins). */
function outline(pts: readonly Pt[], width: number): Cover {
  const h2 = (width / 2) ** 2
  const xs = pts.map((p) => p[0])
  const ys = pts.map((p) => p[1])
  const [minX, maxX, minY, maxY] = [Math.min(...xs) - width, Math.max(...xs) + width, Math.min(...ys) - width, Math.max(...ys) + width]
  return (x, y) => {
    if (x < minX || x > maxX || y < minY || y > maxY) return false
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) if (segmentDist2(x, y, pts[j]!, pts[i]!) <= h2) return true
    return false
  }
}

/**
 * A ring of radius `r` and `width` around (0.5, 0.5); with `from`/`to` (0..1, clockwise from 12 o'clock) only that
 * arc, with flat ends.
 */
function ring(r: number, width: number, from = 0, to = 1): Cover {
  return (x, y) => {
    const d = Math.hypot(x - 0.5, y - 0.5)
    if (Math.abs(d - r) > width / 2) return false
    if (from <= 0 && to >= 1) return true
    let f = (Math.atan2(y - 0.5, x - 0.5) + Math.PI / 2) / (2 * Math.PI)
    f -= Math.floor(f)
    return f >= from && f <= to
  }
}

const and =
  (...covers: Cover[]): Cover =>
  (x, y) =>
    covers.every((c) => c(x, y))

/** Appends canvas `arcTo(corner, to, r)` from the last point, as a line and a flattened arc. */
function arcTo(pts: Pt[], corner: Pt, to: Pt, r: number, steps = 10): void {
  const from = pts[pts.length - 1]!
  const unit = (p: Pt): Pt => {
    const l = Math.hypot(p[0] - corner[0], p[1] - corner[1])
    return [(p[0] - corner[0]) / l, (p[1] - corner[1]) / l]
  }
  const u1 = unit(from)
  const u2 = unit(to)
  const theta = Math.acos(Math.max(-1, Math.min(1, u1[0] * u2[0] + u1[1] * u2[1])))
  if (theta < 1e-6 || Math.PI - theta < 1e-6) {
    pts.push(corner)
    return
  }
  const d = r / Math.tan(theta / 2)
  const t1: Pt = [corner[0] + u1[0] * d, corner[1] + u1[1] * d]
  const t2: Pt = [corner[0] + u2[0] * d, corner[1] + u2[1] * d]
  const bl = Math.hypot(u1[0] + u2[0], u1[1] + u2[1])
  const k = r / Math.sin(theta / 2) / bl
  const c: Pt = [corner[0] + (u1[0] + u2[0]) * k, corner[1] + (u1[1] + u2[1]) * k]
  const a1 = Math.atan2(t1[1] - c[1], t1[0] - c[0])
  let da = Math.atan2(t2[1] - c[1], t2[0] - c[0]) - a1
  if (da > Math.PI) da -= 2 * Math.PI
  if (da < -Math.PI) da += 2 * Math.PI
  pts.push(t1)
  for (let i = 1; i <= steps; i++) pts.push([c[0] + r * Math.cos(a1 + (da * i) / steps), c[1] + r * Math.sin(a1 + (da * i) / steps)])
}

/** The bubble's outline as a polygon; `inset` moves it in by inset/2 (so a line of that width stays inside it). */
function bubble(inset: number): Pt[] {
  const i = inset / 2
  const [x0, y0, x1, y1, r] = [0.08 + i, 0.1 + i, 0.92 - i, 0.7 - i, 0.2]
  const pts: Pt[] = [[x0 + r, y0]]
  arcTo(pts, [x1, y0], [x1, y1], r)
  arcTo(pts, [x1, y1], [x0, y1], r)
  pts.push([0.47, y1], [0.2 + i, 0.94 - i], [0.3, y1])
  arcTo(pts, [x0, y1], [x0, y0], r)
  arcTo(pts, [x0, y0], [x1, y0], r)
  return pts
}

/** Outline width: at least 1.15 px, 2 px at 28 px. */
const lineWidth = (size: number): number => Math.max(1.15, size / 14) / size
/** One device pixel (at least 1/16 of the icon). */
const pixel = (size: number): number => Math.max(1, size / 16) / size

// ---- rasterising ----

const SUB = 4

/** Straight RGBA pixels for the layers; `opacity` fades the whole image. */
function raster(size: number, layers: readonly Layer[], opacity = 1): Uint8Array {
  const px = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let ra = 0
      let ga = 0
      let ba = 0
      let aa = 0
      for (let sy = 0; sy < SUB; sy++) {
        for (let sx = 0; sx < SUB; sx++) {
          const u = (x + (sx + 0.5) / SUB) / size
          const v = (y + (sy + 0.5) / SUB) / size
          // Premultiplied colour of this sample, painted layer by layer.
          let r = 0
          let g = 0
          let b = 0
          let a = 0
          for (const layer of layers) {
            if (!layer.cover(u, v)) continue
            if (layer.erase) {
              r = g = b = a = 0
              continue
            }
            const la = layer.alpha ?? 1
            const [lr, lg, lb] = layer.rgb!
            r = lr * la + r * (1 - la)
            g = lg * la + g * (1 - la)
            b = lb * la + b * (1 - la)
            a = la + a * (1 - la)
          }
          ra += r
          ga += g
          ba += b
          aa += a
        }
      }
      if (aa === 0) continue
      const i = (y * size + x) * 4
      px[i] = Math.round(ra / aa)
      px[i + 1] = Math.round(ga / aa)
      px[i + 2] = Math.round(ba / aa)
      px[i + 3] = Math.round((aa / (SUB * SUB)) * 255 * opacity)
    }
  }
  return px
}

// ---- the tray icon ----

/** A small round badge at the lower right with a gap around it, and a "!" in it. */
function badge(size: number, rgb: Rgb, r = 0.25): Layer[] {
  const [bx, by] = [1 - r, 1 - r]
  const mw = Math.max(1.2, size / 12) / size
  return [
    { cover: circle(bx, by, r + pixel(size) * 1.2), erase: true },
    { cover: circle(bx, by, r), rgb },
    { cover: rect(bx - mw / 2, by - r * 0.62, mw, r * 0.78), rgb: INK },
    { cover: circle(bx, by + r * 0.44, mw * 0.62), rgb: INK }
  ]
}

const dots = (rgb: Rgb): Layer[] => [0.31, 0.5, 0.69].map((x) => ({ cover: circle(x, 0.4, 0.072), rgb }))

function bubbleLayers(icon: TrayIcon, fg: Rgb, size: number): Layer[] {
  const lw = lineWidth(size)
  const body = polygon(bubble(0))
  const edge = outline(bubble(lw), lw)
  switch (icon.kind) {
    case 'off':
      return [{ cover: edge, rgb: fg, alpha: 0.7 }]
    case 'listening':
      return [{ cover: edge, rgb: fg }, ...dots(ZONE_RGB.green)]
    case 'talking': {
      // Dim zone colour inside, solid from the bottom up as the budget goes (the body spans y 0.1–0.7).
      const z = ZONE_RGB[icon.zone]
      const top = 0.7 - 0.6 * icon.fill
      return [
        { cover: body, rgb: z, alpha: 0.22 },
        { cover: and(body, (_x, y) => y >= top), rgb: z },
        { cover: edge, rgb: z }
      ]
    }
    case 'over':
      return [{ cover: body, rgb: ZONE_RGB.red }, ...dots(WHITE)]
    case 'error':
      return [{ cover: edge, rgb: fg, alpha: 0.45 }, ...badge(size, ZONE_RGB.amber)]
  }
}

function ringLayers(icon: TrayIcon, fg: Rgb, size: number): Layer[] {
  const lw = lineWidth(size)
  const [R, W] = [0.35, 0.19]
  const track: Layer = { cover: ring(R, W), rgb: fg, alpha: 0.22 }
  const centre = (rgb: Rgb): Layer => ({ cover: circle(0.5, 0.5, 0.12), rgb })
  switch (icon.kind) {
    case 'off':
      return [{ cover: ring(0.4, lw * 1.15), rgb: fg, alpha: 0.7 }]
    case 'listening':
      return [track, centre(ZONE_RGB.green)]
    case 'talking': {
      // Each zone's arc, clockwise from 12 o'clock, up to the fill.
      const [amberAt, redAt] = icon.marks
      const arcs: Layer[] = (
        [
          ['green', 0, amberAt],
          ['amber', amberAt, redAt],
          ['red', redAt, 1]
        ] as const
      )
        .filter(([, from]) => icon.fill > from)
        .map(([zone, from, to]) => ({ cover: ring(R, W, from, Math.min(to, icon.fill)), rgb: ZONE_RGB[zone] }))
      return [track, ...arcs, centre(ZONE_RGB[icon.zone])]
    }
    case 'over':
      return [{ cover: ring(0.36, 0.24), rgb: ZONE_RGB.red }, centre(ZONE_RGB.red)]
    case 'error':
      return [{ cover: ring(0.4, lw * 1.15), rgb: fg, alpha: 0.45 }, ...badge(size, ZONE_RGB.amber)]
  }
}

/** RGBA pixels of the tray icon. `dark`: the taskbar is dark (outlines white). */
export function drawTrayIcon(icon: TrayIcon, style: TrayIconStyle, dark: boolean, size: number): Uint8Array {
  const fg = foreground(dark)
  const layers = style === 'ring' ? ringLayers(icon, fg, size) : bubbleLayers(icon, fg, size)
  const opacity = icon.kind === 'over' ? icon.opacity : icon.kind === 'listening' && icon.starting ? STARTING_OPACITY : 1
  return raster(size, layers, opacity)
}

export function trayIconPng(icon: TrayIcon, style: TrayIconStyle, dark: boolean, size: number): Buffer {
  return encodePng(size, size, drawTrayIcon(icon, style, dark, size))
}

// ---- menu glyphs (16-unit designs, as on the proposal page) ----

export type MenuGlyph = 'play' | 'pause' | 'stop' | 'gear'

const u = (n: number): number => n / 16

function glyphLayers(glyph: MenuGlyph, fg: Rgb): Layer[] {
  switch (glyph) {
    case 'play':
      return [{ cover: polygon([[u(5), u(3)], [u(13), u(8)], [u(5), u(13)]]), rgb: fg }]
    case 'pause':
      return [
        { cover: roundRect(u(4), u(3), u(6.6), u(13), u(1)), rgb: fg },
        { cover: roundRect(u(9.4), u(3), u(12), u(13), u(1)), rgb: fg }
      ]
    case 'stop':
      return [{ cover: roundRect(u(4), u(4), u(12), u(12), u(1.5)), rgb: fg }]
    case 'gear': {
      // A cog (S22; the panel's, renderer/panel/index.html): a solid body, 8 short wide teeth, a round hole. Until
      // 0.3.13 a ring with 8 thin spokes, which the user took for a sun ("to turn on a light theme").
      const [rIn, rOut, half] = [u(5.4), u(7.2), Math.PI / 8]
      const at = (a: number, r: number): Pt => [0.5 + r * Math.cos(a), 0.5 + r * Math.sin(a)]
      const teeth: Layer[] = []
      for (let k = 0; k < 8; k++) {
        const a = (k * Math.PI) / 4 - Math.PI / 2
        const tooth = [[0.5, 0.5], at(a - half * 0.95, rIn), at(a - half * 0.5, rOut), at(a + half * 0.5, rOut), at(a + half * 0.95, rIn)] as const
        teeth.push({ cover: polygon(tooth), rgb: fg })
      }
      return [{ cover: circle(0.5, 0.5, rIn), rgb: fg }, ...teeth, { cover: circle(0.5, 0.5, u(2.4)), erase: true }]
    }
  }
}

export function menuGlyphPng(glyph: MenuGlyph, dark: boolean, size: number): Buffer {
  return encodePng(size, size, raster(size, glyphLayers(glyph, foreground(dark))))
}

/** A small stripe for a turn budget: its three zones side by side, as wide as their durations. */
export function budgetGlyphPng(zones: ZoneDurations, size: number): Buffer {
  const total = zones.green + zones.amber + zones.red
  const shown = (['green', 'amber', 'red'] as const).filter((z) => zones[z] > 0)
  const gap = u(1)
  const width = 1 - (shown.length - 1) * gap
  const layers: Layer[] = []
  let x = 0
  for (const zone of shown) {
    const w = (width * zones[zone]) / total
    layers.push({ cover: roundRect(x, u(5.5), x + w, u(10.5), u(1.2)), rgb: ZONE_RGB[zone] })
    x += w + gap
  }
  return encodePng(size, size, raster(size, layers))
}
