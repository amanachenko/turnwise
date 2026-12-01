import { describe, expect, it } from 'vitest'
import { fillFractions, layoutZones, overtimeS, totalBudget, zoneAt } from './zones'

describe('layoutZones', () => {
  it('splits 20/20/20 into thirds', () => {
    const zones = layoutZones({ green: 20, amber: 20, red: 20 })
    expect(zones.map((z) => z.name)).toEqual(['green', 'amber', 'red'])
    for (const z of zones) expect(z.width).toBeCloseTo(1 / 3)
    expect(zones[2]!.start).toBeCloseTo(2 / 3)
  })

  it('splits 30/10/10 into 60/20/20', () => {
    const zones = layoutZones({ green: 30, amber: 10, red: 10 })
    expect(zones.map((z) => z.width)).toEqual([0.6, 0.2, 0.2])
    expect(zones[1]!.start).toBeCloseTo(0.6)
  })

  it('rejects an empty budget', () => {
    expect(() => layoutZones({ green: 0, amber: 0, red: 0 })).toThrow()
  })
})

describe('zoneAt', () => {
  const d = { green: 30, amber: 10, red: 10 }
  it('maps elapsed time to zones', () => {
    expect(totalBudget(d)).toBe(50)
    expect(zoneAt(d, 0)).toBeNull()
    expect(zoneAt(d, 30)).toBe('green')
    expect(zoneAt(d, 30.1)).toBe('amber')
    expect(zoneAt(d, 45)).toBe('red')
    expect(zoneAt(d, 120)).toBe('red')
  })
})

describe('fillFractions and overtimeS', () => {
  const d = { green: 30, amber: 10, red: 10 }
  it('fills the zones in order', () => {
    expect(fillFractions(d, 0)).toEqual({ green: 0, amber: 0, red: 0 })
    expect(fillFractions(d, 15)).toEqual({ green: 0.5, amber: 0, red: 0 })
    expect(fillFractions(d, 35)).toEqual({ green: 1, amber: 0.5, red: 0 })
    expect(fillFractions(d, 80)).toEqual({ green: 1, amber: 1, red: 1 })
  })

  it('a zero-length zone counts as full once passed', () => {
    const noAmber = { green: 20, amber: 0, red: 20 }
    expect(fillFractions(noAmber, 20)).toMatchObject({ amber: 0 })
    expect(fillFractions(noAmber, 21)).toMatchObject({ amber: 1, red: 0.05 })
  })

  it('overtime starts after the whole budget', () => {
    expect(overtimeS(d, 50)).toBe(0)
    expect(overtimeS(d, 75)).toBe(25)
  })
})
