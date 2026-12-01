import { describe, expect, it } from 'vitest'
import { FRAME_MS, formatClock, frameIntervalMs, isAnimating, stripeState, stripeVisible } from './stripe-state'
import type { TurnView } from './turn-machine'

const zones = { green: 20, amber: 20, red: 20 }
const look = { thicknessPx: 6, escalation: 'strong' as const }
const view = (phase: TurnView['phase'], barS: number): TurnView => ({
  phase,
  barS,
  listening: false,
  pending: false
})

describe('stripeState', () => {
  it('within budget: base thickness, full opacity, no pill', () => {
    expect(stripeState(view('talking', 30), zones, look)).toMatchObject({ thicknessPx: 6, opacity: 1, pill: null, barS: 30 })
  })

  it('over budget while talking: grows, pulses, shows the pill', () => {
    const s = stripeState(view('talking', 75.5), zones, look)
    expect(s).toMatchObject({ thicknessPx: 10, pill: '+0:15' })
    expect(s.opacity).toBeCloseTo(1 - 0.6 * (0.5 - 0.5 * Math.cos(2 * Math.PI * (10 + 5.5 * 1.2))))
  })

  it('holding freezes the size and the pill without pulsing', () => {
    expect(stripeState(view('holding', 75.5), zones, look)).toMatchObject({ thicknessPx: 10, opacity: 1, pill: '+0:15' })
  })

  it('draining and idle are plain', () => {
    expect(stripeState(view('draining', 70), zones, look)).toMatchObject({ thicknessPx: 6, opacity: 1, pill: null })
    expect(stripeState(view('idle', 0), zones, look)).toMatchObject({ thicknessPx: 6, opacity: 1, pill: null })
  })

  it('escalation off: no growth or pulse, the pill stays', () => {
    expect(stripeState(view('talking', 90), zones, { thicknessPx: 6, escalation: 'off' })).toMatchObject({
      thicknessPx: 6,
      opacity: 1,
      pill: '+0:30'
    })
  })
})

describe('animation', () => {
  it('animates only while a turn runs or the bar holds/drains', () => {
    expect(isAnimating(view('idle', 0))).toBe(false)
    expect(isAnimating(view('pending', 0))).toBe(false)
    expect(isAnimating(view('talking', 1))).toBe(true)
    expect(isAnimating(view('draining', 1))).toBe(true)
  })

  it('redraws only as often as needed: slowly while filling, faster for the pulse and the drain, never when still', () => {
    expect(frameIntervalMs(view('idle', 0), zones, look)).toBeNull()
    expect(frameIntervalMs(view('pending', 0), zones, look)).toBeNull()
    expect(frameIntervalMs(view('talking', 30), zones, look)).toBe(FRAME_MS.fill)
    expect(frameIntervalMs(view('grace', 59.9), zones, look)).toBe(FRAME_MS.fill)
    expect(frameIntervalMs(view('talking', 61), zones, look)).toBe(FRAME_MS.pulse)
    expect(frameIntervalMs(view('talking', 61), zones, { ...look, escalation: 'off' })).toBe(FRAME_MS.fill)
    expect(frameIntervalMs(view('talking', 61), zones, { ...look, escalation: 'gentle' })).toBe(FRAME_MS.pulse)
    expect(frameIntervalMs(view('talking', 30), zones, look, 4)).toBe(FRAME_MS.fast)
    expect(frameIntervalMs(view('holding', 30), zones, look)).toBe(FRAME_MS.hold)
    expect(frameIntervalMs(view('draining', 30), zones, look)).toBe(FRAME_MS.fast)
    expect(FRAME_MS.fill).toBeGreaterThanOrEqual(100)
  })

  it('shows the stripe while armed, and otherwise only for a turn or a preview until it has drained', () => {
    expect(stripeVisible(view('idle', 0), false, false)).toBe(false)
    expect(stripeVisible(view('idle', 0), true, false)).toBe(true)
    expect(stripeVisible(view('idle', 0), false, true)).toBe(true)
    expect(stripeVisible(view('talking', 3), false, false)).toBe(true)
    expect(stripeVisible(view('draining', 1), false, false)).toBe(true)
  })

  it('formats a clock', () => {
    expect(formatClock(0)).toBe('0:00')
    expect(formatClock(75.9)).toBe('1:15')
  })
})

describe('sped-up preview', () => {
  it('keeps the pulse at its real-time rate', () => {
    // 4×: 75.5 bar seconds were reached after 75.5/4 real seconds, so the phase is a quarter of the 1× one.
    const s = stripeState(view('talking', 75.5), zones, look, 4)
    expect(s.thicknessPx).toBe(10)
    expect(s.opacity).toBeCloseTo(1 - 0.6 * (0.5 - 0.5 * Math.cos((2 * Math.PI * (10 + 5.5 * 1.2)) / 4)))
  })
})
