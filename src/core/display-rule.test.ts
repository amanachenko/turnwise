import { describe, expect, it } from 'vitest'
import {
  edgeBand,
  overlayWindowHeight,
  overrideFor,
  pickPlacement,
  resolvePlacement,
  setupKey,
  type DisplayInfo
} from './display-rule'

const laptop: DisplayInfo = { id: 1, bounds: { x: 0, y: 0, width: 1646, height: 1029 }, scaleFactor: 1.75, internal: true }
const above: DisplayInfo = { id: 2, bounds: { x: -137, y: -1080, width: 1920, height: 1080 }, scaleFactor: 1, internal: false }
const big: DisplayInfo = { id: 3, bounds: { x: 1646, y: 0, width: 1920, height: 1080 }, scaleFactor: 2, internal: false }

describe('pickPlacement', () => {
  it('laptop only: top edge of the laptop', () => {
    expect(pickPlacement([laptop], 1)).toEqual({ displayId: 1, edge: 'top' })
  })

  it('laptop + external above it: bottom edge of the external', () => {
    expect(pickPlacement([laptop, above], 1)).toEqual({ displayId: 2, edge: 'bottom' })
  })

  it('two externals: the one with more physical pixels', () => {
    expect(pickPlacement([laptop, above, big], 1)).toEqual({ displayId: 3, edge: 'bottom' })
  })

  it('equal externals: prefers the non-primary one', () => {
    const twin = { ...above, id: 4 }
    expect(pickPlacement([twin, above], 4)).toEqual({ displayId: 2, edge: 'bottom' })
  })

  it('external set as primary still wins over the laptop', () => {
    expect(pickPlacement([laptop, above], 2)).toEqual({ displayId: 2, edge: 'bottom' })
  })

  it('no external flag anywhere: largest non-primary', () => {
    const a = { ...laptop, id: 5 }
    const b = { ...laptop, id: 6 }
    expect(pickPlacement([a, b], 5)).toEqual({ displayId: 6, edge: 'bottom' })
  })

  it('no displays: null', () => {
    expect(pickPlacement([], 1)).toBeNull()
  })
})

describe('edgeBand', () => {
  it('bottom edge sits flush with the display bottom', () => {
    expect(edgeBand(above.bounds, 'bottom', 6)).toEqual({ x: -137, y: -6, width: 1920, height: 6 })
  })

  it('top edge sits at the display top', () => {
    expect(edgeBand(laptop.bounds, 'top', 6)).toEqual({ x: 0, y: 0, width: 1646, height: 6 })
  })

  it('never thinner than 1 px', () => {
    expect(edgeBand(laptop.bounds, 'top', 0).height).toBe(1)
  })
})

describe('overlayWindowHeight', () => {
  it('external at 100% next to a 175% primary: 70 DIP', () => {
    expect(overlayWindowHeight(1.75, 1)).toBe(70)
  })

  it('same scale: the content height', () => {
    expect(overlayWindowHeight(1.75, 1.75)).toBe(48)
    expect(overlayWindowHeight(1, 1)).toBe(48)
  })
})

describe('per-setup placement overrides', () => {
  it('setupKey ignores display order and ids, but not arrangement', () => {
    expect(setupKey([laptop, above])).toBe(setupKey([{ ...above, id: 9 }, laptop]))
    expect(setupKey([laptop, above])).toBe('1920x1080@1:-137,-1080|1646x1029@1.75i:0,0')
    const beside = { ...above, bounds: { ...above.bounds, x: 1646, y: 0 } }
    expect(setupKey([laptop, beside])).not.toBe(setupKey([laptop, above]))
  })

  it('a remembered placement wins for the same setup, even after the ids change', () => {
    const pinned = overrideFor([laptop, above], { displayId: 1, edge: 'bottom' })!
    expect(pinned.override).toEqual({ index: 1, edge: 'bottom' })
    const overrides = { [pinned.key]: pinned.override }
    const reconnected = [{ ...laptop, id: 11 }, { ...above, id: 12 }]
    expect(resolvePlacement(reconnected, 11, overrides)).toEqual({ displayId: 11, edge: 'bottom' })
  })

  it('another setup falls back to the automatic rule', () => {
    const pinned = overrideFor([laptop, above], { displayId: 1, edge: 'bottom' })!
    const overrides = { [pinned.key]: pinned.override }
    expect(resolvePlacement([laptop], 1, overrides)).toEqual({ displayId: 1, edge: 'top' })
    expect(resolvePlacement([laptop, above], 1, { [pinned.key]: { index: 5, edge: 'top' } })).toEqual({ displayId: 2, edge: 'bottom' })
  })

  it('overrideFor returns null for a display that is not connected', () => {
    expect(overrideFor([laptop], { displayId: 2, edge: 'top' })).toBeNull()
  })
})
