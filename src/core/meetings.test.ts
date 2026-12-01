import { describe, expect, it } from 'vitest'
import { arming, MeetingTracker, meetingLogEntry, newMeetingStats, talkShare, toggleListening, type ArmingState } from './meetings'
import { appsUsingMic } from './meeting-apps'

describe('appsUsingMic', () => {
  it('names known apps once, in a fixed order, skipping our own key and unknown apps', () => {
    const keys = [
      'NonPackaged\\C:#Program Files#Google#Chrome#Application#chrome.exe',
      'MSTeams_8wekyb3d8bbwe',
      'NonPackaged\\C:#Apps#Turnwise.exe',
      'Microsoft.WindowsCamera_8wekyb3d8bbwe',
      'NonPackaged\\C:#Other#Google#Chrome#Application#chrome.exe'
    ]
    expect(appsUsingMic(keys, (k) => k.endsWith('Turnwise.exe'))).toEqual(['teams', 'chrome'])
  })
})

describe('MeetingTracker', () => {
  it('starts when a meeting app takes the mic and ends after the delay without one', () => {
    const m = new MeetingTracker(10)
    expect(m.update(0, [])).toEqual([])
    const [start] = m.update(5, ['teams'])
    expect(start).toMatchObject({ type: 'start', meeting: { apps: ['teams'], start: 5 } })
    expect(m.update(6, ['teams'])).toEqual([])
    expect(m.update(100, [])).toEqual([])
    expect(m.update(109.9, [])).toEqual([])
    expect(m.current).not.toBeNull()
    const [end] = m.update(110, [])
    expect(end).toMatchObject({ type: 'end', end: 100, endedBy: 'released', meeting: { start: 5 } })
    expect(m.current).toBeNull()
  })

  it('a short release (device switch, rejoin) is part of the meeting', () => {
    const m = new MeetingTracker(10)
    m.update(0, ['zoom'])
    expect(m.update(20, [])).toEqual([])
    expect(m.update(25, ['zoom'])).toEqual([])
    expect(m.update(34, [])).toEqual([])
    expect(m.update(43, [])).toEqual([])
    expect(m.update(44, [])).toMatchObject([{ type: 'end', end: 34 }])
  })

  it('collects every meeting app that joins in', () => {
    const m = new MeetingTracker(10)
    m.update(0, ['chrome'])
    m.update(3, ['chrome', 'teams'])
    m.update(4, ['teams'])
    expect(m.current?.apps).toEqual(['chrome', 'teams'])
  })

  it('close() ends a meeting at once, at its release time if it was winding down', () => {
    const m = new MeetingTracker(10)
    expect(m.close(1)).toEqual([])
    m.update(0, ['slack'])
    expect(m.close(30)).toMatchObject([{ type: 'end', end: 30, endedBy: 'quit' }])
    m.update(40, ['slack'])
    m.update(50, [])
    expect(m.close(52)).toMatchObject([{ type: 'end', end: 50, endedBy: 'quit' }])
  })
})

describe('arming', () => {
  const s = (listenNow: boolean, meeting: boolean, skipped = false): ArmingState => ({ listenNow, meeting, skipped })

  it('nothing on: no mic, no stripe', () => {
    expect(arming(s(false, false))).toEqual({ listen: false, reason: null })
  })

  it('a meeting listens', () => {
    expect(arming(s(false, true))).toEqual({ listen: true, reason: 'meeting' })
  })

  it('a skipped meeting neither listens nor shows the stripe', () => {
    expect(arming(s(false, true, true))).toEqual({ listen: false, reason: null })
  })

  it('Listen now listens, in a meeting or not', () => {
    expect(arming(s(true, false))).toEqual({ listen: true, reason: 'listen-now' })
    expect(arming(s(true, true, true))).toEqual({ listen: true, reason: 'listen-now' })
  })
})

describe('toggleListening', () => {
  it('outside a meeting it is Listen now', () => {
    expect(toggleListening({ listenNow: false, meeting: false, skipped: false }, true)).toEqual({ listenNow: true, meeting: false, skipped: false })
    expect(toggleListening({ listenNow: true, meeting: false, skipped: false }, false)).toEqual({ listenNow: false, meeting: false, skipped: false })
  })

  it('in a meeting, off skips the meeting and on listens again without leaving Listen now on', () => {
    const off = toggleListening({ listenNow: false, meeting: true, skipped: false }, false)
    expect(off).toEqual({ listenNow: false, meeting: true, skipped: true })
    expect(arming(off).listen).toBe(false)
    const on = toggleListening(off, true)
    expect(on).toEqual({ listenNow: false, meeting: true, skipped: false })
    expect(arming(on).listen).toBe(true)
  })

  it('off in a meeting also turns off a Listen now from before it', () => {
    expect(toggleListening({ listenNow: true, meeting: true, skipped: false }, false)).toEqual({ listenNow: false, meeting: true, skipped: true })
  })
})

describe('meetingLogEntry', () => {
  it('writes local times, the duration, the turn totals, the talk share and the CPU use', () => {
    const clock = { mono: 1000, wallMs: Date.UTC(2026, 10, 17, 9, 0, 0) }
    const m = { apps: ['teams' as const, 'chrome' as const], start: 400, releasedAt: 980 }
    const stats = { turns: 7, talkS: 123.456, listened: true, speakingS: 100.004, othersS: 299.996, othersOff: false, cpuPct: 7.26 }
    const e = meetingLogEntry(m, 980, 'released', stats, clock, 60)
    expect(e).toEqual({
      v: 3,
      app: 'teams',
      apps: ['teams', 'chrome'],
      start: '2026-11-17T09:50:00.000+01:00',
      end: '2026-11-17T09:59:40.000+01:00',
      durationS: 580,
      turns: 7,
      talkS: 123.46,
      listened: true,
      speakingS: 100,
      othersS: 300,
      talkShare: 0.25,
      cpuPct: 7.3,
      endedBy: 'released'
    })
  })

  it('has no talk share or CPU figure when nothing was heard or measured', () => {
    expect(talkShare(newMeetingStats())).toBeNull()
    const m = { apps: ['zoom' as const], start: 0, releasedAt: 60 }
    const e = meetingLogEntry(m, 60, 'quit', newMeetingStats(), { mono: 60, wallMs: 0 }, 0)
    expect(e).toMatchObject({ speakingS: 0, othersS: 0, talkShare: null, cpuPct: null, listened: false })
  })

  it("has no others' time or share when the speaker sound was off; my own speaking time stays", () => {
    const m = { apps: ['teams' as const], start: 0, releasedAt: 600 }
    const stats = { ...newMeetingStats(), listened: true, turns: 3, talkS: 90, speakingS: 80, othersS: 0, othersOff: true }
    const e = meetingLogEntry(m, 600, 'released', stats, { mono: 600, wallMs: 0 }, 0)
    expect(e).toMatchObject({ v: 3, speakingS: 80, othersS: null, talkShare: null, turns: 3, listened: true })
    expect(talkShare(stats)).toBeNull()
  })
})
