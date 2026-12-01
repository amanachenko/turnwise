import { describe, expect, it } from 'vitest'
import type { MeetingLogEntry } from './meetings'
import { DayLog, lastMeetingParts, meetingSummaryText, minutes, parseJsonl, turnsLine, type DayTurn } from './today'

const meeting = (start: string, end: string, extra: Partial<MeetingLogEntry> = {}): MeetingLogEntry => ({
  v: 3,
  app: 'teams',
  apps: ['teams'],
  start,
  end,
  durationS: (Date.parse(end) - Date.parse(start)) / 1000,
  turns: 14,
  talkS: 300,
  listened: true,
  speakingS: 100,
  othersS: 300,
  talkShare: 0.25,
  cpuPct: 10,
  endedBy: 'released',
  ...extra
})

const turn = (start: string, overtimeS = 0, app: string | null = 'teams', durationS = 30): DayTurn => ({ start, app, overtimeS, durationS })

describe('DayLog', () => {
  it('counts today: meetings, my share of the voices, turns over budget and talk time (in meetings or not)', () => {
    const day = new DayLog()
    day.addMeeting(meeting('2026-11-18T16:00:00.000+01:00', '2026-11-18T16:30:00.000+01:00'))
    day.addMeeting(meeting('2026-11-19T09:00:00.000+01:00', '2026-11-19T09:30:00.000+01:00'))
    day.addMeeting(meeting('2026-11-19T11:00:00.000+01:00', '2026-11-19T11:10:00.000+01:00', { speakingS: 300, othersS: 100 }))
    day.addTurn(turn('2026-11-18T16:05:00.000+01:00', 5))
    day.addTurn(turn('2026-11-19T09:05:00.000+01:00', 5))
    day.addTurn(turn('2026-11-19T09:06:00.000+01:00', 0))
    day.addTurn(turn('2026-11-19T13:00:00.000+01:00', 12, null, 72.5))
    expect(day.stats('2026-11-19')).toEqual({ meetings: 2, share: 0.5, overBudget: 2, talkS: 132.5 })
  })

  it('counts a meeting in progress, and its voices', () => {
    const day = new DayLog()
    day.addMeeting(meeting('2026-11-19T09:00:00.000+01:00', '2026-11-19T09:30:00.000+01:00'))
    expect(day.stats('2026-11-19', { speakingS: 300, othersS: 100 })).toEqual({ meetings: 2, share: 0.5, overBudget: 0, talkS: 0 })
  })

  it("leaves meetings timed with the speaker sound off out of the share (the others' voices weren't counted)", () => {
    const day = new DayLog()
    day.addMeeting(meeting('2026-11-19T09:00:00.000+01:00', '2026-11-19T09:30:00.000+01:00'))
    day.addMeeting(meeting('2026-11-19T11:00:00.000+01:00', '2026-11-19T11:10:00.000+01:00', { speakingS: 300, othersS: null, talkShare: null }))
    expect(day.stats('2026-11-19')).toMatchObject({ meetings: 2, share: 0.25 })
    expect(day.stats('2026-11-19', { speakingS: 50, othersS: 0, othersOff: true })).toMatchObject({ meetings: 3, share: 0.25 })
    const off = new DayLog()
    off.addMeeting(meeting('2026-11-19T11:00:00.000+01:00', '2026-11-19T11:10:00.000+01:00', { speakingS: 300, othersS: null, talkShare: null }))
    expect(off.stats('2026-11-19')).toMatchObject({ meetings: 1, share: null })
  })

  it('has no share before anything was heard, and nothing on a new day', () => {
    const day = new DayLog()
    expect(day.stats('2026-11-19')).toEqual({ meetings: 0, share: null, overBudget: 0, talkS: 0 })
    day.addMeeting(meeting('2026-11-19T09:00:00.000+01:00', '2026-11-19T09:30:00.000+01:00'))
    expect(day.stats('2026-11-20')).toEqual({ meetings: 0, share: null, overBudget: 0, talkS: 0 })
    expect(day.lastMeeting('2026-11-20')).toBeNull()
  })

  it('finds the last meeting today, with its turns over budget', () => {
    const day = new DayLog()
    day.addMeeting(meeting('2026-11-19T11:42:00.000+01:00', '2026-11-19T11:50:00.000+01:00'))
    day.addMeeting(meeting('2026-11-19T09:00:00.000+01:00', '2026-11-19T09:30:00.000+01:00'))
    day.addTurn(turn('2026-11-19T11:43:00.000+01:00', 3))
    day.addTurn(turn('2026-11-19T11:44:00.000+01:00', 0))
    day.addTurn(turn('2026-11-19T09:10:00.000+01:00', 8))
    day.addTurn(turn('2026-11-19T11:45:00.000+01:00', 8, null))
    const last = day.lastMeeting('2026-11-19')
    expect(last?.entry.start).toBe('2026-11-19T11:42:00.000+01:00')
    expect(last?.overBudget).toBe(1)
  })
})

describe('wording', () => {
  it('minutes', () => {
    expect(minutes(0)).toBe('0 min')
    expect(minutes(10)).toBe('1 min')
    expect(minutes(8 * 60 + 20)).toBe('8 min')
    expect(minutes(60 * 60)).toBe('1 h')
    expect(minutes(65 * 60)).toBe('1 h 5 min')
  })

  it('turns', () => {
    expect(turnsLine(0, 0)).toBe('no turns')
    expect(turnsLine(1, 0)).toBe('1 turn, none over budget')
    expect(turnsLine(14, 2)).toBe('14 turns, 2 over budget')
  })

  it('the last meeting in the panel', () => {
    const m = meeting('2026-11-19T11:42:10.000+01:00', '2026-11-19T11:50:40.000+01:00', { talkShare: 0.26 })
    expect(lastMeetingParts({ entry: m, overBudget: 0 }, 'Teams')).toEqual({ title: 'Teams 11:42–11:50', length: '9 min', share: '26 %', timed: true })
    expect(lastMeetingParts({ entry: { ...m, talkShare: null }, overBudget: 0 }, 'Teams')).toEqual({ title: 'Teams 11:42–11:50', length: '9 min', share: null, timed: true })
    expect(lastMeetingParts({ entry: { ...m, listened: false, talkShare: null, turns: 0 }, overBudget: 0 }, 'Teams')).toEqual({
      title: 'Teams 11:42–11:50',
      length: '9 min',
      share: null,
      timed: false
    })
  })

  it('the summary after a meeting: only for one listened to, at least a minute long, that ended by itself', () => {
    const m = meeting('2026-11-19T10:00:00.000+01:00', '2026-11-19T10:26:00.000+01:00', { talkShare: 0.29 })
    expect(meetingSummaryText({ entry: m, overBudget: 2 }, 'Teams')).toEqual({ title: 'Teams meeting · 26 min', content: 'You talked 29 % · 14 turns, 2 over budget' })
    expect(meetingSummaryText({ entry: { ...m, talkShare: null }, overBudget: 0 }, 'Teams')?.content).toBe('14 turns, none over budget')
    expect(meetingSummaryText({ entry: { ...m, listened: false }, overBudget: 0 }, 'Teams')).toBeNull()
    expect(meetingSummaryText({ entry: { ...m, endedBy: 'quit' }, overBudget: 0 }, 'Teams')).toBeNull()
    expect(meetingSummaryText({ entry: { ...m, durationS: 40 }, overBudget: 0 }, 'Teams')).toBeNull()
    expect(meetingSummaryText({ entry: { ...m, durationS: 40 }, overBudget: 0 }, 'Teams', 0)).not.toBeNull()
  })

  it('parses JSON lines, skipping broken ones', () => {
    expect(parseJsonl<{ a: number }>('t":1}\n{"a":1}\n\n{"a":2}\n{"a":')).toEqual([{ a: 1 }, { a: 2 }])
  })
})
