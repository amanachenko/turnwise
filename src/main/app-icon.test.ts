import { describe, expect, it } from 'vitest'
import { drawAppIcon, encodeIco, ICO_SIZES } from './app-icon'

const pixel = (px: Uint8Array, size: number, x: number, y: number) => Array.from(px.subarray((y * size + x) * 4, (y * size + x) * 4 + 4))

describe('app icon', () => {
  it('draws the rounded bubble over the three zones on a dark rounded square', () => {
    const px = drawAppIcon(100)
    expect(pixel(px, 100, 0, 0)[3]).toBe(0) // rounded corner
    expect(pixel(px, 100, 50, 22)).toEqual([0xf4, 0xf6, 0xf8, 255]) // bubble
    expect(pixel(px, 100, 27, 20)).toEqual([0xf4, 0xf6, 0xf8, 255]) // its square-ish corner (an oval until 0.3.7)
    expect(pixel(px, 100, 50, 33)).toEqual([0x1f, 0x29, 0x33, 255]) // middle dot
    expect(pixel(px, 100, 30, 56)).toEqual([0xf4, 0xf6, 0xf8, 255]) // tail
    expect(pixel(px, 100, 50, 60)).toEqual([0x1f, 0x29, 0x33, 255]) // between the bubble and the stripe
    expect(pixel(px, 100, 25, 76)).toEqual([0x2e, 0xcc, 0x71, 255]) // green zone
    expect(pixel(px, 100, 50, 76)).toEqual([0xf5, 0xa6, 0x23, 255]) // amber zone
    expect(pixel(px, 100, 74, 76)).toEqual([0xe7, 0x4c, 0x3c, 255]) // red zone
  })

  it('encodes an .ico: DIB entries below 256 px, PNG at 256, offsets consistent', () => {
    const ico = encodeIco()
    expect(ico.readUInt16LE(2)).toBe(1)
    expect(ico.readUInt16LE(4)).toBe(ICO_SIZES.length)
    let end = 6 + 16 * ICO_SIZES.length
    ICO_SIZES.forEach((size, i) => {
      const e = 6 + i * 16
      const len = ico.readUInt32LE(e + 8)
      const off = ico.readUInt32LE(e + 12)
      expect(off).toBe(end)
      end = off + len
      expect(ico[e]).toBe(size >= 256 ? 0 : size)
      if (size >= 256) {
        expect(ico.subarray(off, off + 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
      } else {
        expect(ico.readUInt32LE(off)).toBe(40)
        expect(ico.readInt32LE(off + 4)).toBe(size)
        expect(ico.readInt32LE(off + 8)).toBe(size * 2)
        expect(len).toBe(40 + size * size * 4 + Math.ceil(size / 32) * 4 * size)
      }
    })
    expect(end).toBe(ico.length)
  })

  it('stores DIB rows bottom-up in BGRA', () => {
    const ico = encodeIco([32])
    const off = ico.readUInt32LE(6 + 12) + 40
    const rgba = drawAppIcon(32)
    // Top row of the image is the last row in the DIB.
    const topRowDib = ico.subarray(off + 31 * 32 * 4, off + 32 * 32 * 4)
    const x = 16
    expect([topRowDib[x * 4 + 2], topRowDib[x * 4 + 1], topRowDib[x * 4], topRowDib[x * 4 + 3]]).toEqual(pixel(rgba, 32, x, 0))
  })
})
