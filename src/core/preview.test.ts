import { describe, expect, it } from 'vitest'
import { PREVIEW_DRAIN_S, PREVIEW_HOLD_S, PREVIEW_OVERTIME_S, previewView } from './preview'

const zones = { green: 20, amber: 20, red: 20 }

describe('previewView', () => {
  it('runs the bar at the chosen speed through the budget and past it', () => {
    expect(previewView(zones, 1, 10, false)).toMatchObject({ phase: 'talking', barS: 10 })
    expect(previewView(zones, 4, 10, false)).toMatchObject({ phase: 'talking', barS: 40 })
    expect(previewView(zones, 4, 19.9, false)?.barS).toBeCloseTo(79.6)
  })

  it('then holds, drains and ends', () => {
    const runS = (60 + PREVIEW_OVERTIME_S) / 4 // 20 s at 4×
    expect(previewView(zones, 4, runS + 0.1, false)).toMatchObject({ phase: 'holding', barS: 80 })
    expect(previewView(zones, 4, runS + PREVIEW_HOLD_S + PREVIEW_DRAIN_S / 2, false)).toMatchObject({ phase: 'draining', barS: 40 })
    expect(previewView(zones, 4, runS + PREVIEW_HOLD_S + PREVIEW_DRAIN_S, false)).toBeNull()
  })

  it('can run longer past the budget (npm run perf)', () => {
    expect(previewView(zones, 1, 81, false, 50)).toMatchObject({ phase: 'talking', barS: 81 })
    expect(previewView(zones, 1, 81, false)?.phase).toBe('holding')
  })

  it('reports whether it is listening', () => {
    expect(previewView(zones, 1, 1, true)?.listening).toBe(true)
  })
})
