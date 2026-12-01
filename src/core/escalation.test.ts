import { describe, expect, it } from 'vitest'
import { escalation, formatOvertime, pulseOpacity } from './escalation'

describe('escalation', () => {
  it('stays steady within the budget', () => {
    expect(escalation(0, 'strong', 6)).toEqual({ thicknessPx: 6, pulseHz: 0, pulseDepth: 0, pulsePhase: 0 })
  })

  it('strong: pulses at 1 Hz first, grows 4 px per extra 10 s up to 24 px, speeds up to 2 Hz', () => {
    expect(escalation(5, 'strong', 6)).toMatchObject({ thicknessPx: 6, pulseHz: 1 })
    expect(escalation(15, 'strong', 6)).toMatchObject({ thicknessPx: 10, pulseHz: 1.2 })
    expect(escalation(45, 'strong', 6)).toMatchObject({ thicknessPx: 22, pulseHz: 1.8 })
    expect(escalation(50, 'strong', 6)).toMatchObject({ thicknessPx: 24, pulseHz: 2 })
    expect(escalation(300, 'strong', 6)).toMatchObject({ thicknessPx: 24, pulseHz: 2 })
  })

  it("strong: the pulse phase doesn't jump when the frequency steps up", () => {
    for (const edge of [10, 20, 50, 60]) {
      const before = escalation(edge - 1e-6, 'strong', 6).pulsePhase
      const after = escalation(edge + 1e-6, 'strong', 6).pulsePhase
      expect(after - before).toBeLessThan(1e-4)
      expect(after).toBeGreaterThanOrEqual(before)
    }
    // 10 s at 1, 1.2, 1.4, 1.6, 1.8 Hz, then 5 s at 2 Hz.
    expect(escalation(55, 'strong', 6).pulsePhase).toBeCloseTo(70 + 10)
  })

  it('a thick base stripe never shrinks', () => {
    expect(escalation(30, 'strong', 20).thicknessPx).toBe(24)
    expect(escalation(30, 'strong', 24).thicknessPx).toBe(24)
  })

  it('gentle: 1 Hz, shallower, no growth; off: nothing', () => {
    expect(escalation(100, 'gentle', 6)).toMatchObject({ thicknessPx: 6, pulseHz: 1, pulseDepth: 0.35 })
    expect(escalation(100, 'off', 6)).toEqual({ thicknessPx: 6, pulseHz: 0, pulseDepth: 0, pulsePhase: 0 })
  })

  it('pulseOpacity dips to 1 − depth halfway through a cycle', () => {
    const look = escalation(0.5, 'strong', 6)
    expect(pulseOpacity(look)).toBeCloseTo(0.4)
    expect(pulseOpacity(escalation(1, 'strong', 6))).toBeCloseTo(1)
    expect(pulseOpacity(escalation(1, 'off', 6))).toBe(1)
  })
})

describe('formatOvertime', () => {
  it('shows minutes and seconds', () => {
    expect(formatOvertime(0)).toBe('+0:00')
    expect(formatOvertime(25)).toBe('+0:25')
    expect(formatOvertime(65.9)).toBe('+1:05')
    expect(formatOvertime(600)).toBe('+10:00')
  })
})
