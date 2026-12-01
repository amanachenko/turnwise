import { inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import type { TrayIcon } from '../core/tray-look'
import { budgetGlyphPng, drawTrayIcon, menuGlyphPng, trayIconPng, ZONE_RGB } from './tray-icon'

const S = 32
/** [r, g, b, a] at unit coordinates (u, v). */
const at = (px: Uint8Array, u: number, v: number, size = S): number[] => {
  const i = (Math.floor(v * size) * size + Math.floor(u * size)) * 4
  return Array.from(px.subarray(i, i + 4))
}
const marks = [1 / 3, 2 / 3] as const
const talking = (zone: 'green' | 'amber' | 'red', fill: number): TrayIcon => ({ kind: 'talking', zone, fill, marks })
// The bubble's left edge at mid-height, and points inside it.
const EDGE: [number, number] = [0.1, 0.3]
const INSIDE_TOP: [number, number] = [0.5, 0.2]
const INSIDE_LOW: [number, number] = [0.5, 0.62]
const DOT: [number, number] = [0.5, 0.4]

describe('tray icon: bubble', () => {
  it('not listening: an outline in the taskbar colour, empty inside', () => {
    const dark = drawTrayIcon({ kind: 'off' }, 'bubble', true, S)
    expect(at(dark, 0, 0)).toEqual([0, 0, 0, 0])
    expect(at(dark, ...EDGE).slice(0, 3)).toEqual([255, 255, 255])
    expect(at(dark, ...EDGE)[3]).toBeGreaterThan(150)
    expect(at(dark, ...INSIDE_TOP)[3]).toBe(0)
    const light = drawTrayIcon({ kind: 'off' }, 'bubble', false, S)
    expect(at(light, ...EDGE).slice(0, 3)).toEqual([0x1b, 0x1b, 0x1b])
  })

  it('listening: green dots; fainter while listening starts', () => {
    const on = drawTrayIcon({ kind: 'listening', starting: false }, 'bubble', true, S)
    expect(at(on, ...DOT)).toEqual([...ZONE_RGB.green, 255])
    const starting = drawTrayIcon({ kind: 'listening', starting: true }, 'bubble', true, S)
    expect(at(starting, ...DOT)[3]).toBe(128)
  })

  it('talking: dim zone colour inside, solid from the bottom up to the fill', () => {
    const half = drawTrayIcon(talking('amber', 0.5), 'bubble', true, S)
    expect(at(half, ...INSIDE_LOW)).toEqual([...ZONE_RGB.amber, 255])
    expect(at(half, ...INSIDE_TOP).slice(0, 3)).toEqual([...ZONE_RGB.amber])
    expect(at(half, ...INSIDE_TOP)[3]).toBe(Math.round(0.22 * 255))
    expect(at(half, ...EDGE)).toEqual([...ZONE_RGB.amber, 255])
    const full = drawTrayIcon(talking('red', 1), 'bubble', true, S)
    expect(at(full, ...INSIDE_TOP)).toEqual([...ZONE_RGB.red, 255])
  })

  it('over budget: solid red with white dots, dimmed for the pulse', () => {
    const over = drawTrayIcon({ kind: 'over', opacity: 1 }, 'bubble', true, S)
    expect(at(over, ...INSIDE_TOP)).toEqual([...ZONE_RGB.red, 255])
    expect(at(over, ...DOT)).toEqual([255, 255, 255, 255])
    const dim = drawTrayIcon({ kind: 'over', opacity: 0.4 }, 'bubble', true, S)
    expect(at(dim, ...INSIDE_TOP)).toEqual([...ZONE_RGB.red, 102])
  })

  it("can't listen: a faint outline and an amber badge with a gap around it", () => {
    const px = drawTrayIcon({ kind: 'error' }, 'bubble', true, S)
    expect(at(px, 0.88, 0.75)).toEqual([...ZONE_RGB.amber, 255])
    expect(at(px, ...EDGE)[3]).toBeLessThan(140)
    // The outline's right edge stops short of the badge.
    expect(at(px, 0.9, 0.48)[3]).toBe(0)
  })
})

describe('tray icon: ring', () => {
  it('sweeps the zones clockwise from 12 o’clock up to the fill, with the zone in the centre', () => {
    const px = drawTrayIcon(talking('amber', 0.5), 'ring', true, S)
    expect(at(px, 0.84, 0.5)).toEqual([...ZONE_RGB.green, 255]) // 3 o'clock: a quarter in, green
    expect(at(px, 0.6, 0.83)).toEqual([...ZONE_RGB.amber, 255]) // just before 6 o'clock: amber
    expect(at(px, 0.16, 0.5).slice(0, 3)).toEqual([255, 255, 255]) // 9 o'clock: the faint track only
    expect(at(px, 0.16, 0.5)[3]).toBe(Math.round(0.22 * 255))
    expect(at(px, 0.5, 0.5)).toEqual([...ZONE_RGB.amber, 255])
  })

  it('listening: the track and a green centre; over budget: all red', () => {
    expect(at(drawTrayIcon({ kind: 'listening', starting: false }, 'ring', true, S), 0.5, 0.5)).toEqual([...ZONE_RGB.green, 255])
    const over = drawTrayIcon({ kind: 'over', opacity: 1 }, 'ring', true, S)
    expect(at(over, 0.16, 0.5)).toEqual([...ZONE_RGB.red, 255])
    expect(at(over, 0.5, 0.5)).toEqual([...ZONE_RGB.red, 255])
  })
})

describe('menu glyphs', () => {
  it('draws the Listening glyphs in the menu colour and budgets as zone stripes', () => {
    const decode = (png: Buffer, size: number): Uint8Array => {
      const raw = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)))
      const px = new Uint8Array(size * size * 4)
      for (let y = 0; y < size; y++) px.set(raw.subarray(y * (size * 4 + 1) + 1, (y + 1) * (size * 4 + 1)), y * size * 4)
      return px
    }
    const pause = decode(menuGlyphPng('pause', true, 16), 16)
    expect(at(pause, 5 / 16, 0.5, 16)).toEqual([255, 255, 255, 255])
    expect(at(pause, 0.5, 0.5, 16)[3]).toBe(0)
    const stripe = decode(budgetGlyphPng({ green: 30, amber: 10, red: 10 }, 16), 16)
    expect(at(stripe, 0.3, 0.5, 16)).toEqual([...ZONE_RGB.green, 255])
    expect(at(stripe, 0.95, 0.5, 16)).toEqual([...ZONE_RGB.red, 255])
    expect(at(stripe, 0.5, 0.1, 16)[3]).toBe(0)
  })
})

describe('PNG', () => {
  it('encodes a valid PNG that round-trips the pixels', () => {
    const icon = talking('green', 0.3)
    const png = trayIconPng(icon, 'bubble', true, 20)
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    expect(png.subarray(12, 16).toString('ascii')).toBe('IHDR')
    expect(png.readUInt32BE(16)).toBe(20)
    const idatLen = png.readUInt32BE(33)
    expect(png.subarray(37, 41).toString('ascii')).toBe('IDAT')
    const raw = inflateSync(png.subarray(41, 41 + idatLen))
    const px = drawTrayIcon(icon, 'bubble', true, 20)
    const row = 12
    expect(Array.from(raw.subarray(row * 81 + 1, row * 81 + 81))).toEqual(Array.from(px.subarray(row * 80, row * 80 + 80)))
  })
})
