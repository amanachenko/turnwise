import { describe, expect, it } from 'vitest'
import { defaultConfig, parseConfig, type Config } from './config-schema'
import { applySettingsChange, type SettingsChange } from './settings-change'

const KEY = '1920x1080@1:0,0'

/** Applies a change the way ConfigStore.update does: on a copy, then validated. */
function apply(change: SettingsChange, from: Config = defaultConfig()): Config {
  const draft = structuredClone(from)
  applySettingsChange(draft, change, KEY)
  const { config, dropped } = parseConfig(draft)
  if (dropped.length > 0) throw new Error(`invalid: ${dropped.join(', ')}`)
  return config
}

describe('applySettingsChange', () => {
  it('switches the active preset, refusing unknown ids', () => {
    expect(apply({ kind: 'activePreset', id: 'lean' }).activePresetId).toBe('lean')
    expect(() => apply({ kind: 'activePreset', id: 'nope' })).toThrow(/nope/)
  })

  it('edits a preset name and zones', () => {
    const c = apply({ kind: 'preset', id: 'coach', name: ' Short ', zones: { green: 15, amber: 10, red: 5 } })
    expect(c.presets[0]).toEqual({ id: 'coach', name: 'Short', zones: { green: 15, amber: 10, red: 5 } })
  })

  it('rejects zones that add up to nothing or exceed the limits', () => {
    expect(() => apply({ kind: 'preset', id: 'coach', zones: { green: 0, amber: 0, red: 0 } })).toThrow()
    expect(() => apply({ kind: 'preset', id: 'coach', zones: { green: 601, amber: 0, red: 0 } })).toThrow()
    expect(() => apply({ kind: 'preset', id: 'coach', name: '   ' })).toThrow()
  })

  it('adds a copy of the active preset under a fresh name and makes it active', () => {
    let c = apply({ kind: 'activePreset', id: 'lean' })
    c = apply({ kind: 'addPreset' }, c)
    expect(c.presets.at(-1)).toEqual({ id: 'my-budget', name: 'My budget', zones: { green: 30, amber: 10, red: 10 } })
    expect(c.activePresetId).toBe('my-budget')
    c = apply({ kind: 'addPreset' }, c)
    expect(c.presets.at(-1)).toMatchObject({ id: 'my-budget-2', name: 'My budget 2' })
  })

  it('removes a preset; removing the active one activates the first; the last one stays', () => {
    let c = apply({ kind: 'activePreset', id: 'lean' })
    c = apply({ kind: 'removePreset', id: 'lean' }, c)
    expect(c.presets.map((p) => p.id)).toEqual(['coach', 'presenting'])
    expect(c.activePresetId).toBe('coach')
    c = apply({ kind: 'removePreset', id: 'coach' }, c)
    expect(() => apply({ kind: 'removePreset', id: 'presenting' }, c)).toThrow(/at least one/)
  })

  it('changes only the stripe fields given', () => {
    const c = apply({ kind: 'stripe', thicknessPx: 10 })
    expect(c.stripe).toEqual({ thicknessPx: 10, escalation: 'strong', excludeFromCapture: true })
    expect(apply({ kind: 'stripe', escalation: 'gentle', excludeFromCapture: false }).stripe).toEqual({
      thicknessPx: 6,
      escalation: 'gentle',
      excludeFromCapture: false
    })
    expect(() => apply({ kind: 'stripe', thicknessPx: 40 })).toThrow()
  })

  it('pins the stripe for this display setup and unpins it', () => {
    let c = apply({ kind: 'placement', pin: { index: 1, edge: 'top' } })
    expect(c.placement.overrides).toEqual({ [KEY]: { index: 1, edge: 'top' } })
    c = apply({ kind: 'placement', pin: null }, c)
    expect(c.placement.overrides).toEqual({})
  })

  it('sets autostart', () => {
    expect(apply({ kind: 'autostart', on: false }).autostart).toBe(false)
    expect(apply({ kind: 'autostart', on: true }).autostart).toBe(true)
  })

  it('turns the speaker sound off and on', () => {
    const off = apply({ kind: 'speakerSound', on: false })
    expect(off.audio).toMatchObject({ speakerSound: false, echoGuard: 'auto' })
    expect(apply({ kind: 'speakerSound', on: true }, off).audio.speakerSound).toBe(true)
  })

  it('changes only the audio fields given; the store rejects out-of-range values', () => {
    const c = apply({ kind: 'audio', vadThreshold: 0.6 })
    expect(c.audio).toMatchObject({ micDeviceId: 'meeting', vadThreshold: 0.6, echoGuard: 'auto' })
    expect(apply({ kind: 'audio', micDeviceId: 'abc123', echoGuard: 'off' }).audio).toMatchObject({ micDeviceId: 'abc123', vadThreshold: 0.5, echoGuard: 'off' })
    expect(() => apply({ kind: 'audio', vadThreshold: 0.01 })).toThrow()
    expect(() => apply({ kind: 'audio', micDeviceId: '' })).toThrow()
  })

  it('switches a meeting app, the voice trace and the meeting summary', () => {
    const c = apply({ kind: 'meetingApp', app: 'telegram', on: true })
    expect(c.audio.listenToApps).toMatchObject({ telegram: true, teams: true, teamviewer: false })
    expect(apply({ kind: 'meetingApp', app: 'chrome', on: false }, c).audio.listenToApps.chrome).toBe(false)
    expect(() => apply({ kind: 'meetingApp', app: 'skype', on: true } as unknown as SettingsChange)).toThrow(/Unknown app/)
    expect(apply({ kind: 'trace', on: true }).logging.trace).toBe(true)
    expect(apply({ kind: 'meetingSummary', on: true }).notify.meetingSummary).toBe(true)
  })

  it('throws on an unknown change', () => {
    expect(() => apply({ kind: 'bogus' } as unknown as SettingsChange)).toThrow(/Unknown/)
  })
})
