// The app icon (exe, installer, settings window, the panel's header), drawn in code like the tray icons: the tray's
// rounded speech bubble over a green|amber|red stripe on a dark rounded square (from 0.3.7; until then the bubble
// was an oval). `npm run icons` writes build/icon.ico and build/icon.png. No Electron imports (unit-tested, and the
// icon script runs it under plain Node). The geometry is the 2026-11-19 proposal's, on a 32-unit grid.

import { encodePng } from './tray-icon.ts'

type Rgb = readonly [number, number, number]

const BG: Rgb = [0x1f, 0x29, 0x33]
const WHITE: Rgb = [0xf4, 0xf6, 0xf8]
const ZONES: readonly Rgb[] = [
  [0x2e, 0xcc, 0x71],
  [0xf5, 0xa6, 0x23],
  [0xe7, 0x4c, 0x3c]
]
const SUB = 4

function inRoundRect(x: number, y: number, x0: number, y0: number, x1: number, y1: number, r: number): boolean {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false
  const dx = Math.max(x0 + r - x, 0, x - (x1 - r))
  const dy = Math.max(y0 + r - y, 0, y - (y1 - r))
  return dx * dx + dy * dy <= r * r
}

/** Grid units (the proposal drew it on 32 × 32). */
const g = (n: number): number => n / 32

/** Whether (u, v) is inside the triangle a–b–c. */
function inTriangle(u: number, v: number, a: readonly [number, number], b: readonly [number, number], c: readonly [number, number]): boolean {
  const side = (p: readonly [number, number], q: readonly [number, number]): number => (q[0] - p[0]) * (v - p[1]) - (q[1] - p[1]) * (u - p[0])
  const s1 = side(a, b)
  const s2 = side(b, c)
  const s3 = side(c, a)
  return (s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0)
}

const STRIPE_X: readonly (readonly [number, number])[] = [
  [5, 11.6],
  [12.7, 19.3],
  [20.4, 27]
]
const TAIL = [
  [g(10.2), g(15.8)],
  [g(8.6), g(20.6)],
  [g(14.6), g(16.3)]
] as const

/** Colour at (u, v) in unit coordinates, or null outside the icon. */
function shade(u: number, v: number): Rgb | null {
  if (!inRoundRect(u, v, g(1), g(1), g(31), g(31), g(7))) return null
  // Stripe: three zones with small gaps, rounded ends.
  for (let i = 0; i < 3; i++) {
    const [x0, x1] = STRIPE_X[i]!
    if (inRoundRect(u, v, g(x0), g(22.5), g(x1), g(26.3), g(1.4))) return ZONES[i]!
  }
  // The speech bubble: a rounded rectangle with a tail at the lower left, three dots inside.
  if (inRoundRect(u, v, g(6.5), g(4.5), g(25.5), g(16.5), g(4)) || inTriangle(u, v, ...TAIL)) {
    for (const x of [12, 16, 20]) if ((u - g(x)) ** 2 + (v - g(10.5)) ** 2 <= g(1.3) ** 2) return BG
    return WHITE
  }
  return BG
}

/** Straight RGBA pixels of the icon at `size` px. */
export function drawAppIcon(size: number): Uint8Array {
  const px = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let a = 0
      let r = 0
      let g = 0
      let b = 0
      for (let sy = 0; sy < SUB; sy++) {
        for (let sx = 0; sx < SUB; sx++) {
          const c = shade((x + (sx + 0.5) / SUB) / size, (y + (sy + 0.5) / SUB) / size)
          if (!c) continue
          a++
          r += c[0]
          g += c[1]
          b += c[2]
        }
      }
      const i = (y * size + x) * 4
      if (a > 0) {
        px[i] = Math.round(r / a)
        px[i + 1] = Math.round(g / a)
        px[i + 2] = Math.round(b / a)
        px[i + 3] = Math.round((a / (SUB * SUB)) * 255)
      }
    }
  }
  return px
}

export const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256] as const

/** A classic DIB icon entry (32-bit BGRA, bottom-up, plus the 1-bit AND mask Windows still expects). */
function dibEntry(size: number, rgba: Uint8Array): Buffer {
  const header = Buffer.alloc(40)
  header.writeUInt32LE(40, 0)
  header.writeInt32LE(size, 4)
  header.writeInt32LE(size * 2, 8) // XOR image + AND mask
  header.writeUInt16LE(1, 12)
  header.writeUInt16LE(32, 14)
  const pixels = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const src = (y * size + x) * 4
      const dst = ((size - 1 - y) * size + x) * 4
      pixels[dst] = rgba[src + 2]!
      pixels[dst + 1] = rgba[src + 1]!
      pixels[dst + 2] = rgba[src]!
      pixels[dst + 3] = rgba[src + 3]!
    }
  }
  const maskRow = Math.ceil(size / 32) * 4
  return Buffer.concat([header, pixels, Buffer.alloc(maskRow * size)])
}

/** An .ico with one entry per size: DIB below 256 px (what every tool reads), PNG at 256. */
export function encodeIco(sizes: readonly number[] = ICO_SIZES): Buffer {
  const images = sizes.map((size) => {
    const rgba = drawAppIcon(size)
    return { size, data: size >= 256 ? encodePng(size, size, rgba) : dibEntry(size, rgba) }
  })
  const head = Buffer.alloc(6)
  head.writeUInt16LE(0, 0)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(images.length, 4)
  const dir = Buffer.alloc(16 * images.length)
  let offset = head.length + dir.length
  images.forEach(({ size, data }, i) => {
    const e = i * 16
    dir[e] = size >= 256 ? 0 : size
    dir[e + 1] = size >= 256 ? 0 : size
    dir.writeUInt16LE(1, e + 4) // planes
    dir.writeUInt16LE(32, e + 6) // bits per pixel
    dir.writeUInt32LE(data.length, e + 8)
    dir.writeUInt32LE(offset, e + 12)
    offset += data.length
  })
  return Buffer.concat([head, dir, ...images.map((i) => i.data)])
}

export function appIconPng(size: number): Buffer {
  return encodePng(size, size, drawAppIcon(size))
}
