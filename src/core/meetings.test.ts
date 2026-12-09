import { describe, expect, it } from 'vitest'
import { arming, MeetingTracker, meetingLogEntry, newMeetingStats, OTHERS_OFF_MAX, othersUnknown, talkShare, toggleListening, type ArmingState } from './meetings'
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

  it('collects the meeting apps that use the mic while its own app has it', () => {
    const m = new MeetingTracker(10)
    m.update(0, ['teams'])
    m.update(10, ['teams', 'chrome'])
    m.update(12, ['teams'])
    expect(m.update(100, ['teams'])).toEqual([])
    expect(m.current).toMatchObject({ apps: ['teams', 'chrome'], start: 0, releasedAt: null })
  })

  it('another app taking over is the next meeting, from when it took the mic (a Meet call, then a Teams call)', () => {
    const m = new MeetingTracker(10)
    m.update(0, ['chrome'])
    expect(m.update(1800, [])).toEqual([])
    expect(m.update(1800.04, ['teams'])).toEqual([])
    expect(m.update(1809.9, ['teams'])).toEqual([])
    const events = m.update(1810, ['teams'])
    expect(events).toMatchObject([
      { type: 'end', end: 1800, endedBy: 'released', meeting: { apps: ['chrome'], start: 0 } },
      { type: 'start', meeting: { apps: ['teams'], start: 1800.04, releasedAt: null } }
    ])
    expect(m.current).toBe(events[1]!.meeting)
    expect(m.update(4000, [])).toEqual([])
    expect(m.update(4010, [])).toMatchObject([{ type: 'end', end: 4000, meeting: { apps: ['teams'], start: 1800.04 } }])
  })

  it('joining the next call before leaving the last one: the next meeting starts when the first app lets go', () => {
    const m = new MeetingTracker(10)
    m.update(0, ['chrome'])
    m.update(50, ['teams', 'chrome'])
    expect(m.update(52, ['teams'])).toEqual([])
    expect(m.update(62, ['teams'])).toMatchObject([
      { type: 'end', end: 52, meeting: { apps: ['chrome', 'teams'] } },
      { type: 'start', meeting: { apps: ['teams'], start: 52 } }
    ])
  })

  it("the meeting's app letting go for a moment while another app has the mic is still one meeting", () => {
    const m = new MeetingTracker(10)
    m.update(0, ['teams'])
    m.update(10, ['teams', 'chrome'])
    expect(m.update(20, ['chrome'])).toEqual([])
    expect(m.update(25, ['teams', 'chrome'])).toEqual([])
    expect(m.update(100, ['teams', 'chrome'])).toEqual([])
    // An app that used the mic only during the moment counts as part of the meeting too.
    m.update(200, [])
    m.update(203, ['slack'])
    m.update(204, [])
    expect(m.update(206, ['teams'])).toEqual([])
    expect(m.current).toMatchObject({ apps: ['teams', 'chrome', 'slack'], start: 0, releasedAt: null })
  })

  it('an app that takes the mic during the wait but lets go before it ends starts nothing', () => {
    const m = new MeetingTracker(10)
    m.update(0, ['teams'])
    m.update(20, [])
    m.update(22, ['chrome'])
    m.update(25, [])
    expect(m.update(30, [])).toMatchObject([{ type: 'end', end: 20, meeting: { apps: ['teams'] } }])
    expect(m.current).toBeNull()
  })

  it('two apps taking over: the next meeting is the one that took the mic first', () => {
    const m = new MeetingTracker(10)
    m.update(0, ['teams'])
    m.update(20, [])
    m.update(21, ['zoom'])
    m.update(22, ['chrome', 'zoom'])
    expect(m.update(30, ['chrome', 'zoom'])).toMatchObject([
      { type: 'end', end: 20, meeting: { apps: ['teams'] } },
      { type: 'start', meeting: { apps: ['zoom', 'chrome'], start: 21 } }
    ])
  })

  it('close() ends a meeting at once, at its release time if it was winding down', () => {
    const m = new MeetingTracker(10)
    expect(m.close(1)).toEqual([])
    m.update(0, ['slack'])
    expect(m.close(30)).toMatchObject([{ type: 'end', end: 30, endedBy: 'quit' }])
    m.update(40, ['slack'])
    m.update(50, [])
    expect(m.close(52)).toMatchObject([{ type: 'end', end: 50, endedBy: 'quit' }])
    // Quitting while another app takes over: the meeting ends when its own app let go; nothing new starts.
    m.update(60, ['slack'])
    m.update(70, ['zoom'])
    expect(m.close(72)).toMatchObject([{ type: 'end', end: 70, endedBy: 'quit', meeting: { apps: ['slack'] } }])
    expect(m.current).toBeNull()
    expect(m.update(73, [])).toEqual([])
  })

  it("notes when the meeting's app takes the mic back after a short release (S27)", () => {
    const m = new MeetingTracker(10)
    m.update(0, ['teams'])
    expect(m.retake).toBeNull()
    m.update(1874, [])
    expect(m.retake).toBeNull()
    expect(m.update(1879, ['teams'])).toEqual([])
    expect(m.retake).toEqual({ off: 1874, on: 1879 })
    // Still held a second later: the same retake.
    m.update(1880, ['teams'])
    expect(m.retake).toEqual({ off: 1874, on: 1879 })
  })

  it('split(): the meeting ends when its app let go, the next one in the same app starts when it took the mic back', () => {
    const m = new MeetingTracker(10)
    m.update(0, ['teams'])
    m.update(30, ['teams', 'slack'])
    m.update(40, ['teams'])
    m.update(1874, [])
    m.update(1879, ['teams'])
    const events = m.split()
    expect(events).toMatchObject([
      { type: 'end', end: 1874, endedBy: 'released', meeting: { apps: ['teams', 'slack'], start: 0 } },
      { type: 'start', meeting: { apps: ['teams'], start: 1879, releasedAt: null } }
    ])
    expect(m.current).toBe(events[1]!.meeting)
    expect(m.retake).toBeNull()
    expect(m.split()).toEqual([])
    expect(m.update(3800, [])).toEqual([])
    expect(m.update(3810, [])).toMatchObject([{ type: 'end', end: 3800, meeting: { start: 1879 } }])
  })

  it('settle() keeps one meeting; so does letting go again before a verdict', () => {
    const m = new MeetingTracker(10)
    m.update(0, ['chrome'])
    m.update(100, [])
    m.update(104, ['chrome'])
    m.settle()
    expect(m.retake).toBeNull()
    expect(m.split()).toEqual([])
    m.update(200, [])
    m.update(203, ['chrome'])
    expect(m.retake).toEqual({ off: 200, on: 203 })
    m.update(204, [])
    expect(m.retake).toBeNull()
    expect(m.split()).toEqual([])
    // Nothing is noted when the meeting ends, or for an app that takes over.
    expect(m.update(214, [])).toMatchObject([{ type: 'end', end: 204 }])
    m.update(300, ['zoom'])
    m.update(301, ['teams'])
    expect(m.update(311, ['teams'])).toMatchObject([{ type: 'end' }, { type: 'start', meeting: { apps: ['teams'] } }])
    expect(m.retake).toBeNull()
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
    const stats = { turns: 7, talkS: 123.456, listened: true, speakingS: 100.004, othersS: 299.996, timedS: 560, othersOffS: 0, cpuPct: 7.26 }
    const e = meetingLogEntry(m, 980, 'released', stats, clock, 60)
    expect(e).toEqual({
      v: 4,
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
    const stats = { ...newMeetingStats(), listened: true, turns: 3, talkS: 90, speakingS: 80, othersS: 0, timedS: 590, othersOffS: 590 }
    const e = meetingLogEntry(m, 600, 'released', stats, { mono: 600, wallMs: 0 }, 0)
    expect(e).toMatchObject({ v: 4, speakingS: 80, othersS: null, talkShare: null, turns: 3, listened: true })
    expect(othersUnknown(stats)).toBe(true)
    expect(talkShare({ ...stats, othersOff: true })).toBeNull()
  })

  it("the meeting app on another output for its first 23 s of an hour leaves the others' time and the share", () => {
    expect(OTHERS_OFF_MAX).toBe(0.05)
    const m = { apps: ['chrome' as const], start: 0, releasedAt: 3922 }
    const stats = { ...newMeetingStats(), listened: true, speakingS: 1188, othersS: 1700, timedS: 3900, othersOffS: 23 }
    const e = meetingLogEntry(m, 3922, 'released', stats, { mono: 3922, wallMs: 0 }, 0)
    expect(e).toMatchObject({ othersS: 1700, talkShare: 0.41 })
    // More than 5% of the time: unknown.
    expect(othersUnknown({ timedS: 600, othersOffS: 31 })).toBe(true)
    expect(othersUnknown({ timedS: 600, othersOffS: 30 })).toBe(false)
    expect(othersUnknown(newMeetingStats())).toBe(false)
  })
})
