import { describe, expect, it } from 'vitest'
import { defaultConfig, parseConfig } from './config-schema'
import { answerWelcome, autostartEntry, listOr, welcomeAppsLine, welcomeChoices, welcomeDue } from './welcome'

describe('welcome', () => {
  it('shows to a fresh install and to a config from before it, until answered', () => {
    expect(welcomeDue(defaultConfig())).toBe(true)
    expect(welcomeDue(parseConfig({ autostart: true, activePresetId: 'lean' }).config)).toBe(true)
    expect(welcomeDue(parseConfig({ welcomeDone: true }).config)).toBe(false)
  })

  it('opens with both boxes ticked on a fresh install', () => {
    expect(welcomeChoices(defaultConfig())).toEqual({ autostart: true, speakerSound: true })
  })

  it('opens with the current settings for a config from before it', () => {
    expect(welcomeChoices(parseConfig({ autostart: true }).config)).toEqual({ autostart: true, speakerSound: true })
    expect(welcomeChoices(parseConfig({ autostart: false, audio: { speakerSound: false } }).config)).toEqual({
      autostart: false,
      speakerSound: false
    })
  })

  it('saves both answers and stops showing', () => {
    const c = defaultConfig()
    answerWelcome(c, { autostart: false, speakerSound: false })
    expect(c).toMatchObject({ autostart: false, welcomeDone: true, audio: { speakerSound: false } })
    expect(welcomeDue(c)).toBe(false)
    answerWelcome(c, { autostart: true, speakerSound: true })
    expect(c).toMatchObject({ autostart: true, welcomeDone: true, audio: { speakerSound: true } })
  })
})

describe('Start with Windows', () => {
  it("leaves Windows' entry alone until it's chosen, so a fresh install doesn't register itself", () => {
    expect(autostartEntry(defaultConfig())).toBeNull()
  })

  it('keeps what a config has: on stays on, off stays off', () => {
    expect(autostartEntry(parseConfig({ autostart: true }).config)).toBe(true)
    expect(autostartEntry(parseConfig({ autostart: false }).config)).toBe(false)
  })

  it('follows the welcome answer', () => {
    const c = defaultConfig()
    answerWelcome(c, { autostart: true, speakerSound: true })
    expect(autostartEntry(c)).toBe(true)
    answerWelcome(c, { autostart: false, speakerSound: true })
    expect(autostartEntry(c)).toBe(false)
  })
})

describe('wording', () => {
  it('lists with "or"', () => {
    expect(listOr([])).toBeNull()
    expect(listOr(['Teams'])).toBe('Teams')
    expect(listOr(['Teams', 'Zoom'])).toBe('Teams or Zoom')
    expect(listOr(['Teams', 'Chrome', 'Zoom'])).toBe('Teams, Chrome or Zoom')
  })

  it('names the meeting apps chosen in Settings', () => {
    expect(welcomeAppsLine(defaultConfig())).toBe(
      'By itself while Teams, Chrome, Edge, Slack or Zoom uses your microphone, and it stops after the meeting. You can change the apps in Settings.'
    )
    const none = parseConfig({
      audio: { listenToApps: { teams: false, chrome: false, edge: false, slack: false, zoom: false } }
    }).config
    expect(welcomeAppsLine(none)).toBe('No meeting apps are chosen yet: pick them in Settings, or start timing from the tray menu.')
  })
})
