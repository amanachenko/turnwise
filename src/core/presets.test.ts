import { describe, expect, it } from 'vitest'
import { activePreset, addPreset, budgetLabel, budgetShort, budgetTotal, BUILTIN_PRESETS, builtinPresets, removePreset, updatePreset } from './presets'

describe('presets', () => {
  it('ships Coach 20/20/20 (default), Lean 30/10/10 and Presenting 60/30/30, labelled by total and switch points', () => {
    expect(BUILTIN_PRESETS.map(budgetLabel)).toEqual([
      'Coach · 1:00 · amber 0:20 · red 0:40',
      'Lean · 0:50 · amber 0:30 · red 0:40',
      'Presenting · 2:00 · amber 1:00 · red 1:30'
    ])
    expect(BUILTIN_PRESETS.map(budgetShort)).toEqual(['Coach · 1:00', 'Lean · 0:50', 'Presenting · 2:00'])
    expect(budgetTotal(BUILTIN_PRESETS[2]!)).toBe('2:00')
  })

  it('labels leave out empty zones and round odd seconds', () => {
    expect(budgetLabel({ id: 'a', name: 'No amber', zones: { green: 30, amber: 0, red: 15 } })).toBe('No amber · 0:45 · red 0:30')
    expect(budgetLabel({ id: 'b', name: 'Green only', zones: { green: 90, amber: 0, red: 0 } })).toBe('Green only · 1:30')
    expect(budgetLabel({ id: 'c', name: 'Quick', zones: { green: 0.5, amber: 0.5, red: 0.5 } })).toBe('Quick · 0:02 · amber 0:01 · red 0:01')
  })

  it('builtinPresets returns copies', () => {
    const ps = builtinPresets()
    ps[0]!.zones.green = 99
    expect(BUILTIN_PRESETS[0]!.zones.green).toBe(20)
  })

  it('activePreset falls back to the first preset', () => {
    const ps = builtinPresets()
    expect(activePreset(ps, 'lean').id).toBe('lean')
    expect(activePreset(ps, 'gone').id).toBe('coach')
    expect(activePreset([], 'gone').id).toBe('coach')
  })

  it('adds a preset with a unique id derived from its name', () => {
    const a = addPreset(builtinPresets(), 'Lean', { green: 25, amber: 10, red: 5 })
    expect(a.id).toBe('lean-2')
    const b = addPreset(a.presets, '  Stand-up! ', { green: 15, amber: 10, red: 5 })
    expect(b.id).toBe('stand-up')
    expect(b.presets.at(-1)).toEqual({ id: 'stand-up', name: 'Stand-up!', zones: { green: 15, amber: 10, red: 5 } })
    expect(addPreset([], '???', { green: 1, amber: 1, red: 1 }).id).toBe('preset')
  })

  it('updates and removes, but keeps at least one preset', () => {
    const ps = updatePreset(builtinPresets(), 'coach', { zones: { green: 25, amber: 20, red: 15 } })
    expect(budgetLabel(ps[0]!)).toBe('Coach · 1:00 · amber 0:25 · red 0:45')
    expect(removePreset(ps, 'lean').map((p) => p.id)).toEqual(['coach', 'presenting'])
    expect(() => removePreset([ps[0]!], 'coach')).toThrow()
  })
})
