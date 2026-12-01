import { describe, expect, it } from 'vitest'
import { defaultConfig, parseConfig } from './config-schema'
import { DEFAULT_TURN_RULES } from './turn-machine'

describe('config defaults', () => {
  it('matches the settled design', () => {
    const c = defaultConfig()
    expect(c).toMatchObject({
      version: 2,
      activePresetId: 'coach',
      autostart: null,
      welcomeDone: false,
      stripe: { thicknessPx: 6, escalation: 'strong', excludeFromCapture: true },
      audio: {
        micDeviceId: 'meeting',
        echoGuard: 'auto',
        vadThreshold: 0.5,
        echoBelowDb: -40,
        silenceBelowDb: -60,
        speakerSound: true,
        listenToApps: { teams: true, chrome: true, slack: true, zoom: true, telegram: false, teamviewer: false }
      },
      logging: { trace: false },
      notify: { meetingSummary: false },
      tray: { icon: 'bubble' }
    })
    expect(c.rules).toEqual(DEFAULT_TURN_RULES)
    expect(c.presets.map((p) => p.id)).toEqual(['coach', 'lean', 'presenting'])
    expect(c).not.toHaveProperty('mode')
    expect(c).not.toHaveProperty('hotkey')
  })

  it('gives a fresh copy each time', () => {
    const a = defaultConfig()
    a.presets[0]!.zones.green = 99
    expect(defaultConfig().presets[0]!.zones.green).toBe(20)
  })
})

describe("config version 2 (0.4.3): the meeting app's mic", () => {
  it("a version 1 config's 'communications' (the old default) becomes 'meeting', quietly", () => {
    const { config, dropped } = parseConfig({ version: 1, audio: { micDeviceId: 'communications', vadThreshold: 0.4 } })
    expect(dropped).toEqual([])
    expect(config.version).toBe(2)
    expect(config.audio.micDeviceId).toBe('meeting')
    expect(config.audio.vadThreshold).toBe(0.4)
  })

  it('so does one without a version; other choices stay', () => {
    expect(parseConfig({ audio: { micDeviceId: 'communications' } }).config.audio.micDeviceId).toBe('meeting')
    expect(parseConfig({ version: 1, audio: { micDeviceId: 'default' } }).config.audio.micDeviceId).toBe('default')
    expect(parseConfig({ version: 1, audio: { micDeviceId: 'abc123' } }).config.audio.micDeviceId).toBe('abc123')
  })

  it("from version 2 on, 'communications' is a choice and is kept", () => {
    const { config, dropped } = parseConfig({ version: 2, audio: { micDeviceId: 'communications' } })
    expect(dropped).toEqual([])
    expect(config.audio.micDeviceId).toBe('communications')
  })

  it('an unknown version is reset as before', () => {
    const { config, dropped } = parseConfig({ version: 7, audio: { micDeviceId: 'communications' } })
    expect(dropped).toEqual(['version'])
    expect(config.audio.micDeviceId).toBe('communications')
  })
})

describe('parseConfig', () => {
  it('fills missing fields and round-trips', () => {
    const { config, dropped } = parseConfig({ activePresetId: 'lean', rules: { maxPauseS: 4 } })
    expect(dropped).toEqual([])
    expect(config.activePresetId).toBe('lean')
    expect(config.rules.maxPauseS).toBe(4)
    expect(config.rules.startAfterS).toBe(0.7)
    expect(parseConfig(JSON.parse(JSON.stringify(config))).config).toEqual(config)
  })

  it('quietly drops the mode of configs from before 0.3.2', () => {
    for (const mode of ['hybrid', 'auto', 'manual']) {
      const { config, dropped } = parseConfig({ mode, activePresetId: 'lean' })
      expect(dropped).toEqual([])
      expect(config).not.toHaveProperty('mode')
      expect(config.activePresetId).toBe('lean')
    }
  })

  it('takes the ring as the tray icon; anything else falls back to the bubble', () => {
    expect(parseConfig({ tray: { icon: 'ring' } }).config.tray.icon).toBe('ring')
    expect(parseConfig({ tray: { icon: 'dot' } })).toMatchObject({ config: { tray: { icon: 'bubble' } }, dropped: ['tray.icon'] })
  })

  it('treats a missing file or junk as defaults', () => {
    expect(parseConfig(undefined)).toEqual({ config: defaultConfig(), dropped: [] })
    expect(parseConfig('nope')).toEqual({ config: defaultConfig(), dropped: ['(root)'] })
    expect(parseConfig([1, 2]).config).toEqual(defaultConfig())
  })

  it('drops only the bad fields and keeps the rest', () => {
    const { config, dropped } = parseConfig({
      activePresetId: 42,
      rules: { maxPauseS: -1, takeoverS: 2 },
      stripe: { thicknessPx: 100, escalation: 'gentle' },
      unknownKey: true
    })
    expect(config.activePresetId).toBe('coach')
    expect(config.rules.maxPauseS).toBe(2.5)
    expect(config.rules.takeoverS).toBe(2)
    expect(config.stripe).toMatchObject({ thicknessPx: 6, escalation: 'gentle' })
    expect(config).not.toHaveProperty('unknownKey')
    expect(dropped.sort()).toEqual(['activePresetId', 'rules.maxPauseS', 'stripe.thicknessPx'])
  })

  it('a gap as long as the max pause falls back to the default gap', () => {
    const { config, dropped } = parseConfig({ rules: { gapS: 2, maxPauseS: 1 } })
    expect(dropped).toEqual(['rules.gapS'])
    expect(config.rules).toMatchObject({ gapS: 0.3, maxPauseS: 1 })
  })

  it('drops bad or duplicate presets one by one and repoints the active one', () => {
    const good = { id: 'mine', name: 'Mine', zones: { green: 10, amber: 5, red: 5 } }
    const { config, dropped } = parseConfig({
      presets: [
        { id: 'bad', name: 'Bad', zones: { green: 0, amber: 0, red: 0 } },
        { id: 'BAD ID', name: 'x', zones: { green: 1, amber: 1, red: 1 } },
        good,
        { ...good, name: 'Copy' }
      ],
      activePresetId: 'bad'
    })
    expect(config.presets).toEqual([good])
    expect(config.activePresetId).toBe('mine')
    expect(dropped).toEqual(['presets.0', 'presets.1', 'presets.3'])
  })

  it('falls back to the built-in presets when none is valid', () => {
    const { config } = parseConfig({ presets: [{ id: 'x' }] })
    expect(config.presets.map((p) => p.id)).toEqual(['coach', 'lean', 'presenting'])
  })

  it('drops a bad placement override but keeps the good ones', () => {
    const { config, dropped } = parseConfig({
      placement: { overrides: { home: { index: 1, edge: 'bottom' }, broken: { index: 'x', edge: 'top' } } }
    })
    expect(config.placement.overrides).toEqual({ home: { index: 1, edge: 'bottom' } })
    expect(dropped).toEqual(['placement.overrides.broken.index', 'placement.overrides.broken'])
  })

  it('keeps a config from before 0.4.2 as it was: its autostart stays, the welcome is still to come', () => {
    for (const autostart of [true, false]) {
      const { config, dropped } = parseConfig({ autostart, activePresetId: 'lean' })
      expect(dropped).toEqual([])
      expect(config).toMatchObject({ autostart, welcomeDone: false, audio: { speakerSound: true } })
    }
  })

  it('reads autostart as on, off or not chosen yet (null); junk is not chosen', () => {
    expect(parseConfig({ autostart: null }).config.autostart).toBeNull()
    expect(parseConfig({ autostart: 'yes' })).toMatchObject({ config: { autostart: null }, dropped: ['autostart'] })
    expect(parseConfig({ welcomeDone: true }).config.welcomeDone).toBe(true)
  })

  it('quietly drops the shortcut of configs from before 0.3.4', () => {
    const { config, dropped } = parseConfig({ hotkey: 'Ctrl+Alt+Shift+T', activePresetId: 'lean' })
    expect(dropped).toEqual([])
    expect(config).not.toHaveProperty('hotkey')
    expect(config.activePresetId).toBe('lean')
  })
})

describe('audio settings', () => {
  it('reads the early boolean echo guard', () => {
    expect(parseConfig({ audio: { echoGuard: true } })).toMatchObject({ config: { audio: { echoGuard: 'auto' } }, dropped: [] })
    expect(parseConfig({ audio: { echoGuard: false } })).toMatchObject({ config: { audio: { echoGuard: 'off' } }, dropped: [] })
    expect(parseConfig({ audio: { echoGuard: 'gate' } }).config.audio.echoGuard).toBe('gate')
  })

  it('drops an unknown echo guard or an out-of-range threshold, keeping the rest', () => {
    const { config, dropped } = parseConfig({ audio: { echoGuard: 'loud', vadThreshold: 2, micDeviceId: 'abc' } })
    expect(config.audio).toMatchObject({ echoGuard: 'auto', vadThreshold: 0.5, micDeviceId: 'abc' })
    expect(dropped).toEqual(['audio.vadThreshold', 'audio.echoGuard'])
  })

  it('keeps the speaker sound switch; anything but a boolean falls back to on', () => {
    expect(parseConfig({ audio: { speakerSound: false } }).config.audio.speakerSound).toBe(false)
    expect(parseConfig({ audio: { speakerSound: 'no' } })).toMatchObject({ config: { audio: { speakerSound: true } }, dropped: ['audio.speakerSound'] })
  })

  it('keeps the echo and silence levels in dBFS (-100 turns them off), else the defaults', () => {
    expect(parseConfig({ audio: { echoBelowDb: -100, silenceBelowDb: -55 } }).config.audio).toMatchObject({ echoBelowDb: -100, silenceBelowDb: -55 })
    const { config, dropped } = parseConfig({ audio: { echoBelowDb: 5, silenceBelowDb: 'quiet' } })
    expect(config.audio).toMatchObject({ echoBelowDb: -40, silenceBelowDb: -60 })
    expect(dropped).toEqual(['audio.echoBelowDb', 'audio.silenceBelowDb'])
  })
})
