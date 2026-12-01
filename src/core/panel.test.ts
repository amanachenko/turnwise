import { describe, expect, it } from 'vitest'
import type { MeetingLogEntry } from './meetings'
import { panelPosition, panelState, taskbarEdge, type PanelInput } from './panel'
import { builtinPresets } from './presets'
import type { TurnView } from './turn-machine'

const [coach, lean] = builtinPresets() as [ReturnType<typeof builtinPresets>[number], ReturnType<typeof builtinPresets>[number]]
const idle: TurnView = { phase: 'idle', barS: 0, listening: false, pending: false }

const input = (p: Partial<PanelInput> = {}): PanelInput => ({
  listening: 'off',
  arm: { listenNow: false, meeting: false, skipped: false },
  app: null,
  sinceS: null,
  view: idle,
  lastTurnS: null,
  preset: coach,
  iconStyle: 'bubble',
  budgets: [
    { preset: coach, label: 'Coach · 1:00 · amber 0:20 · red 0:40' },
    { preset: lean, label: 'Lean · 0:50 · amber 0:30 · red 0:40' }
  ],
  appsChosen: true,
  problems: [],
  today: { meetings: 0, share: null, overBudget: 0, talkS: 0 },
  last: null,
  lastApp: null,
  ...p
})

const lastMeeting: MeetingLogEntry = {
  v: 2,
  app: 'teams',
  apps: ['teams'],
  start: '2026-11-19T11:42:00.000+01:00',
  end: '2026-11-19T11:50:00.000+01:00',
  durationS: 480,
  turns: 14,
  talkS: 120,
  listened: true,
  speakingS: 26,
  othersS: 74,
  talkShare: 0.26,
  cpuPct: 10,
  endedBy: 'released'
}

const inMeeting = { listening: 'on' as const, arm: { listenNow: false, meeting: true, skipped: false }, app: 'Teams', sinceS: 24 * 60 + 5 }
const talking = (barS: number, phase: TurnView['phase'] = 'talking'): TurnView => ({ phase, barS, listening: true, pending: false })

describe('panelState', () => {
  it('between meetings: Off and when it starts, no bar or button, today with the last meeting', () => {
    const s = panelState(
      input({ last: { entry: lastMeeting, overBudget: 0 }, lastApp: 'Teams', today: { meetings: 5, share: 0.3, overBudget: 4, talkS: 42 * 60 + 10 } })
    )
    expect(s.icon).toEqual({ kind: 'off' })
    expect(s.status).toEqual({ word: 'Off', detail: 'starts with your next call' })
    expect(s.action).toBeNull()
    expect(s.turn).toBeNull()
    expect(s.budgets.map((b) => [b.name, b.total, b.active])).toEqual([
      ['Coach', '1:00', true],
      ['Lean', '0:50', false]
    ])
    expect(s.today).toEqual({
      meetings: '5 meetings',
      tiles: { talk: '42 min', share: '30 %', over: 4, overWords: 'turns over budget' },
      last: { title: 'Teams 11:42–11:50', length: '8 min', share: '26 %', timed: true }
    })
    // A long day.
    expect(panelState(input({ today: { meetings: 9, share: 0.41, overBudget: 13, talkS: 112 * 60 } })).today.tiles).toEqual({
      talk: '1 h 52 min',
      share: '41 %',
      over: 13,
      overWords: 'turns over budget'
    })
  })

  it('before the first meeting of the day, and singular counts', () => {
    expect(panelState(input()).today).toEqual({ meetings: null, tiles: null, last: null })
    expect(panelState(input({ today: { meetings: 1, share: null, overBudget: 1, talkS: 0 } })).today).toEqual({
      meetings: '1 meeting',
      tiles: { talk: '0 min', share: null, over: 1, overWords: 'turn over budget' },
      last: null
    })
    expect(panelState(input({ today: { meetings: 2, share: 0.2, overBudget: 0, talkS: 300 } })).today.tiles).toMatchObject({ over: 0, overWords: 'turns over budget' })
    // Timing by hand before any meeting.
    expect(panelState(input({ today: { meetings: 0, share: null, overBudget: 1, talkS: 90 } })).today).toEqual({
      meetings: 'no meetings yet',
      tiles: { talk: '2 min', share: null, over: 1, overWords: 'turn over budget' },
      last: null
    })
    expect(panelState(input({ today: { meetings: 0, share: null, overBudget: 0, talkS: 20 } })).today.tiles).toMatchObject({ talk: '1 min', over: 0 })
  })

  it('the last meeting, not timed', () => {
    const skipped = { ...lastMeeting, listened: false, speakingS: 0, othersS: 0, talkShare: null, turns: 0, talkS: 0 }
    const s = panelState(input({ last: { entry: skipped, overBudget: 0 }, lastApp: 'Teams', today: { meetings: 1, share: null, overBudget: 0, talkS: 0 } }))
    expect(s.today.last).toEqual({ title: 'Teams 11:42–11:50', length: '8 min', share: null, timed: false })
  })

  it('no meeting apps ticked', () => {
    expect(panelState(input({ appsChosen: false })).status).toEqual({ word: 'Off', detail: 'no meeting apps chosen' })
  })

  it('in a meeting, not talking: On with the app and minutes, a grey 0:00, no last meeting', () => {
    const s = panelState(input({ ...inMeeting, view: { ...idle, listening: true }, last: { entry: lastMeeting, overBudget: 0 } }))
    expect(s.icon).toEqual({ kind: 'listening', starting: false })
    expect(s.status).toEqual({ word: 'On', detail: 'Teams · 24 min' })
    expect(s.action).toBeNull()
    expect(s.turn).toMatchObject({ clock: '0:00', tone: null, fill: { green: 0, amber: 0, red: 0 } })
    expect(s.today.last).toBeNull()
  })

  it('talking: the clock in the zone colour, over budget the overtime in red; the icon fills', () => {
    const amber = panelState(input({ ...inMeeting, view: talking(30.5) }))
    expect(amber.turn).toMatchObject({ clock: '0:30', tone: 'amber', fill: { green: 1, amber: 0.525, red: 0 } })
    expect(amber.icon).toMatchObject({ kind: 'talking', zone: 'amber' })
    expect(panelState(input({ ...inMeeting, view: talking(5) })).turn).toMatchObject({ clock: '0:05', tone: 'green' })
    const over = panelState(input({ ...inMeeting, view: talking(75, 'grace') }))
    expect(over.turn).toMatchObject({ clock: '+0:15', tone: 'red', fill: { green: 1, amber: 1, red: 1 } })
    // The panel's icon doesn't pulse.
    expect(over.icon).toEqual({ kind: 'over', opacity: 1 })
  })

  it("after a turn: the bar holds the turn's length, and keeps it while it drains", () => {
    expect(panelState(input({ ...inMeeting, view: talking(35, 'holding') })).turn).toMatchObject({ clock: '0:35', tone: 'amber' })
    expect(panelState(input({ ...inMeeting, view: talking(70, 'holding') })).turn).toMatchObject({ clock: '+0:10', tone: 'red' })
    expect(panelState(input({ ...inMeeting, view: talking(20, 'draining'), lastTurnS: 50 })).turn).toMatchObject({ clock: '0:50', tone: 'red' })
    // A turn draining after timing stopped still shows its bar.
    const off = panelState(input({ view: { phase: 'draining', barS: 20, listening: false, pending: false }, lastTurnS: 30 }))
    expect(off.turn).toMatchObject({ clock: '0:30', tone: 'amber' })
  })

  it('timing started by hand: On until you stop it, with Stop', () => {
    const byHand = { arm: { listenNow: true, meeting: false, skipped: false } }
    const s = panelState(input({ ...byHand, listening: 'on', sinceS: 12 * 60, view: { ...idle, listening: true } }))
    expect(s.status).toEqual({ word: 'On', detail: 'until you stop it' })
    expect(s.action).toBe('stop')
    expect(s.turn).toMatchObject({ clock: '0:00', tone: null })
    // Stop stays while it starts, and if it fails.
    expect(panelState(input({ ...byHand, listening: 'starting' })).action).toBe('stop')
    expect(panelState(input({ ...byHand, listening: 'error' })).action).toBe('stop')
  })

  it('a skipped meeting: Paused with Resume, no bar', () => {
    const s = panelState(input({ arm: { listenNow: false, meeting: true, skipped: true }, app: 'Teams', sinceS: 600 }))
    expect(s.icon).toEqual({ kind: 'off' })
    expect(s.status).toEqual({ word: 'Paused', detail: 'this Teams meeting' })
    expect(s.action).toBe('resume')
    expect(s.turn).toBeNull()
    expect(s.today.last).toBeNull()
  })

  it("starting, and can't time turns (the reason in the problems)", () => {
    const starting = panelState(input({ ...inMeeting, listening: 'starting' }))
    expect([starting.status, starting.icon, starting.turn]).toEqual([{ word: 'Starting…', detail: null }, { kind: 'listening', starting: true }, null])
    const error = panelState(input({ ...inMeeting, listening: 'error', problems: ['No microphone found'] }))
    expect([error.status, error.icon, error.turn, error.problems]).toEqual([
      { word: "Can't time turns", detail: null },
      { kind: 'error' },
      null,
      ['No microphone found']
    ])
  })

  it('the icon style follows the tray', () => {
    expect(panelState(input({ iconStyle: 'ring' })).iconStyle).toBe('ring')
  })
})

describe('panelPosition', () => {
  const display = { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1032 } }
  const size = { width: 340, height: 500 }

  it('sits on a bottom taskbar, centred on the icon, kept inside the work area', () => {
    expect(taskbarEdge(display.bounds, display.workArea, { x: 1700, y: 1040, width: 32, height: 40 })).toBe('bottom')
    expect(panelPosition(display, { x: 1500, y: 1040, width: 32, height: 40 }, size)).toEqual({ x: 1346, y: 520 })
    // Near the right edge it stops 12 px short of it.
    expect(panelPosition(display, { x: 1850, y: 1040, width: 32, height: 40 }, size)).toEqual({ x: 1568, y: 520 })
  })

  it('a top, left or right taskbar', () => {
    const top = { bounds: display.bounds, workArea: { x: 0, y: 48, width: 1920, height: 1032 } }
    expect(panelPosition(top, { x: 1800, y: 4, width: 32, height: 40 }, size)).toEqual({ x: 1568, y: 60 })
    const left = { bounds: display.bounds, workArea: { x: 60, y: 0, width: 1860, height: 1080 } }
    expect(panelPosition(left, { x: 10, y: 900, width: 40, height: 32 }, size)).toEqual({ x: 72, y: 568 })
    const right = { bounds: display.bounds, workArea: { x: 0, y: 0, width: 1860, height: 1080 } }
    expect(panelPosition(right, { x: 1870, y: 100, width: 40, height: 32 }, size)).toEqual({ x: 1508, y: 12 })
  })

  it('a taskbar that hides itself: the edge the icon is on, clearing the icon', () => {
    const auto = { bounds: display.bounds, workArea: display.bounds }
    const icon = { x: 1700, y: 1040, width: 32, height: 40 }
    expect(taskbarEdge(auto.bounds, auto.workArea, icon)).toBe('bottom')
    expect(panelPosition(auto, icon, size)).toEqual({ x: 1546, y: 528 })
  })

  it('a second display to the left, above', () => {
    const second = { bounds: { x: -1920, y: -200, width: 1920, height: 1080 }, workArea: { x: -1920, y: -200, width: 1920, height: 1032 } }
    expect(panelPosition(second, { x: -300, y: 840, width: 32, height: 40 }, size)).toEqual({ x: -454, y: 320 })
  })
})
