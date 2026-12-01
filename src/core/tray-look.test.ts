import { describe, expect, it } from 'vitest'
import { listeningAction, timingStatus, trayIcon, tooltipStatus, tooltipTurn, type TooltipInput } from './tray-look'
import type { TurnView } from './turn-machine'

const zones = { green: 20, amber: 20, red: 20 }
const view = (phase: TurnView['phase'], barS: number): TurnView => ({ phase, barS, listening: true, pending: false })

describe('tray icon state', () => {
  it('between turns: off, listening (starting), or an error; never green when listening fails', () => {
    expect(trayIcon(view('idle', 0), zones, 'off', 'strong')).toEqual({ kind: 'off' })
    expect(trayIcon(view('idle', 0), zones, 'starting', 'strong')).toEqual({ kind: 'listening', starting: true })
    expect(trayIcon(view('pending', 0), zones, 'on', 'strong')).toEqual({ kind: 'listening', starting: false })
    expect(trayIcon(view('idle', 0), zones, 'error', 'strong')).toEqual({ kind: 'error' })
  })

  it('during a turn: the zone and the fill in steps of 1/20 of the budget, with where amber and red start', () => {
    expect(trayIcon(view('talking', 0.4), zones, 'on', 'strong')).toEqual({ kind: 'talking', zone: 'green', fill: 0, marks: [0.333, 0.667] })
    expect(trayIcon(view('talking', 2.9), zones, 'on', 'strong')).toMatchObject({ zone: 'green', fill: 0 })
    expect(trayIcon(view('grace', 3), zones, 'on', 'strong')).toMatchObject({ zone: 'green', fill: 0.05 })
    expect(trayIcon(view('talking', 31), zones, 'on', 'strong')).toMatchObject({ zone: 'amber', fill: 0.5 })
    expect(trayIcon(view('talking', 59.9), zones, 'on', 'strong')).toMatchObject({ zone: 'red', fill: 0.95 })
    expect(trayIcon(view('talking', 10), { green: 30, amber: 10, red: 10 }, 'on', 'strong')).toMatchObject({ marks: [0.6, 0.8] })
  })

  it('keeps the fill while the bar holds, then goes back to the listening look while it drains', () => {
    expect(trayIcon(view('holding', 45), zones, 'off', 'strong')).toMatchObject({ kind: 'talking', zone: 'red', fill: 0.75 })
    expect(trayIcon(view('draining', 40), zones, 'on', 'strong')).toEqual({ kind: 'listening', starting: false })
    expect(trayIcon(view('draining', 40), zones, 'off', 'strong')).toEqual({ kind: 'off' })
  })

  it('over budget: two-step pulse in time with the stripe, as deep as its escalation', () => {
    // Strong, 5 s over: 1 Hz, so phase 5.1 is the bright half and 5.5 the dark half.
    expect(trayIcon(view('talking', 65.1), zones, 'on', 'strong')).toEqual({ kind: 'over', opacity: 1 })
    expect(trayIcon(view('talking', 65.5), zones, 'on', 'strong')).toEqual({ kind: 'over', opacity: 0.4 })
    expect(trayIcon(view('talking', 65.8), zones, 'on', 'strong')).toEqual({ kind: 'over', opacity: 1 })
    expect(trayIcon(view('talking', 65.5), zones, 'on', 'gentle')).toEqual({ kind: 'over', opacity: 0.65 })
    expect(trayIcon(view('talking', 65.5), zones, 'on', 'off')).toEqual({ kind: 'over', opacity: 1 })
    // Held: solid, like the stripe. Pulse off (perf's comparison): solid.
    expect(trayIcon(view('holding', 65.5), zones, 'on', 'strong')).toEqual({ kind: 'over', opacity: 1 })
    expect(trayIcon(view('talking', 65.5), zones, 'on', 'strong', false)).toEqual({ kind: 'over', opacity: 1 })
  })

  it('the strong pulse speeds up with the stripe: 30 s over it runs at 1.6 Hz', () => {
    const steps = new Set<number>()
    let flips = 0
    let last = 1
    for (let t = 90; t < 91; t += 0.01) {
      const icon = trayIcon(view('talking', t), zones, 'on', 'strong')
      const o = icon.kind === 'over' ? icon.opacity : -1
      steps.add(o)
      if (o !== last) flips++
      last = o
    }
    expect([...steps].sort()).toEqual([0.4, 1])
    expect(flips).toBeGreaterThanOrEqual(3)
    expect(flips).toBeLessThanOrEqual(4)
  })
})

describe('the Timing item', () => {
  it('says what choosing it does', () => {
    expect(listeningAction({ listenNow: false, meeting: false, skipped: false })).toEqual({ label: 'Start timing', on: true, glyph: 'play' })
    expect(listeningAction({ listenNow: true, meeting: false, skipped: false })).toEqual({ label: 'Stop timing', on: false, glyph: 'stop' })
    expect(listeningAction({ listenNow: false, meeting: true, skipped: false })).toMatchObject({ label: 'Skip the rest of this meeting', on: false })
    expect(listeningAction({ listenNow: true, meeting: true, skipped: false })).toMatchObject({ label: 'Skip the rest of this meeting', on: false })
    expect(listeningAction({ listenNow: false, meeting: true, skipped: true })).toMatchObject({ label: 'Resume timing this meeting', on: true })
  })
})

describe('tooltip', () => {
  const base: TooltipInput = {
    listening: 'on',
    error: null,
    app: 'Teams',
    skipped: false,
    sinceS: 24 * 60 + 30,
    appsChosen: true,
    view: view('idle', 0),
    zones,
    lastTurnS: null,
    budget: 'Coach 1:00'
  }

  it('the state line: on or off first, then what for', () => {
    expect(timingStatus(base)).toEqual({ word: 'On', detail: 'Teams · 24 min' })
    expect(timingStatus({ ...base, sinceS: 40 })).toEqual({ word: 'On', detail: 'Teams' })
    expect(timingStatus({ ...base, app: null, sinceS: 125 })).toEqual({ word: 'On', detail: 'until you stop it' })
    expect(timingStatus({ ...base, listening: 'starting' })).toEqual({ word: 'Starting…', detail: null })
    expect(timingStatus({ ...base, listening: 'off', app: null, sinceS: null })).toEqual({ word: 'Off', detail: 'starts with your next call' })
    expect(timingStatus({ ...base, listening: 'off', app: null, sinceS: null, appsChosen: false })).toEqual({ word: 'Off', detail: 'no meeting apps chosen' })
    expect(timingStatus({ ...base, listening: 'off', skipped: true })).toEqual({ word: 'Paused', detail: 'this Teams meeting' })
    expect(timingStatus({ ...base, listening: 'error' })).toEqual({ word: "Can't time turns", detail: null })
  })

  it('first line: the state line; a failure says why', () => {
    expect(tooltipStatus(base)).toBe('On · Teams · 24 min')
    expect(tooltipStatus({ ...base, listening: 'starting' })).toBe('Starting…')
    expect(tooltipStatus({ ...base, listening: 'off', app: null })).toBe('Off · starts with your next call')
    expect(tooltipStatus({ ...base, listening: 'off', skipped: true })).toBe('Paused · this Teams meeting')
    expect(tooltipStatus({ ...base, listening: 'error', app: null, error: 'No microphone found' })).toBe("Can't time turns: No microphone found")
    expect(tooltipStatus({ ...base, listening: 'error', error: 'x'.repeat(200) }).length).toBe(80)
  })

  it('second line: the turn and the budget', () => {
    expect(tooltipTurn(base)).toBe('Turn budget: Coach 1:00')
    expect(tooltipTurn({ ...base, view: view('talking', 30.4) })).toBe('Talking 0:30 · Coach 1:00')
    expect(tooltipTurn({ ...base, view: view('grace', 75) })).toBe('Talking 1:15 (+0:15) · Coach 1:00')
    expect(tooltipTurn({ ...base, view: view('holding', 45), lastTurnS: 45 })).toBe('Last turn 0:45 · Coach 1:00')
    expect(tooltipTurn({ ...base, view: view('draining', 20), lastTurnS: 45 })).toBe('Last turn 0:45 · Coach 1:00')
    expect(tooltipTurn({ ...base, lastTurnS: 45 })).toBe('Last turn 0:45 · Coach 1:00')
  })
})
