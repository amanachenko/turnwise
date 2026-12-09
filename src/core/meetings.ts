// Meetings and arming. A meeting is a stretch of time while an allowlisted app (audio.listenToApps) uses the
// microphone; when another such app takes over from it, that's the next meeting, and so is the same app taking the
// mic back after a moment when its window titles name another meeting (core/meeting-titles.ts). It arms Turnwise: it
// listens, and the stripe shows. Pure: the app list comes in from the mic watcher (core/mic-watcher.ts; on Windows
// the consent store), decisions go out.

import type { MeetingApp } from './meeting-apps'
import { r2, wallTime, type ClockPair } from './turn-log'

/**
 * Apps often let go of the mic for a moment (switching devices, rejoining); a meeting ends after its app has been
 * without it this long. If another meeting app has the mic by then, that's the next meeting (a Meet call, then a
 * Teams call straight after). The same app taking it back sooner is the same meeting, unless its titles say it's the
 * next one (`retake`, `split`).
 */
export const MEETING_END_DELAY_S = 10

export interface Meeting {
  /** The meeting's app (the one that started it) first, then any others that used the mic while it was on. */
  apps: MeetingApp[]
  start: number
  /** When the meeting's app let go of the mic; null while it holds it. */
  releasedAt: number | null
}

/** 'released': the meeting apps let go of the mic; 'quit': Turnwise quit during the meeting. */
export type MeetingEndCause = 'released' | 'quit'

export type MeetingEvent =
  | { type: 'start'; meeting: Meeting }
  | { type: 'end'; meeting: Meeting; end: number; endedBy: MeetingEndCause }

export class MeetingTracker {
  private meeting: Meeting | null = null
  /** Other meeting apps seen with the mic since the meeting's app let go, and when each was first seen. */
  private away = new Map<MeetingApp, number>()
  private retake_: Retake | null = null

  constructor(public endDelayS = MEETING_END_DELAY_S) {}

  get current(): Meeting | null {
    return this.meeting
  }

  /**
   * The meeting's app let go of the mic and took it back within the delay (S27), until `split` or `settle` says
   * whether that was the next meeting. Cleared when the app lets go again: that gap stays part of the meeting.
   */
  get retake(): Retake | null {
    return this.retake_
  }

  /**
   * `apps`: the allowlisted apps using the mic now. Call it when that changes, and every second or so
   * (to end a meeting once the delay has passed).
   */
  update(now: number, apps: readonly MeetingApp[]): MeetingEvent[] {
    const m = this.meeting
    if (!m) return apps.length > 0 ? [this.begin(now, [...apps])] : []
    if (apps.includes(m.apps[0]!)) {
      // The meeting's app has the mic (again): whoever used it meanwhile was part of this meeting.
      for (const a of [...this.away.keys(), ...apps]) if (!m.apps.includes(a)) m.apps.push(a)
      this.away.clear()
      if (m.releasedAt !== null) this.retake_ = { off: m.releasedAt, on: now }
      m.releasedAt = null
      return []
    }
    if (m.releasedAt === null) this.retake_ = null
    m.releasedAt ??= now
    for (const a of apps) if (!this.away.has(a)) this.away.set(a, now)
    if (now - m.releasedAt < this.endDelayS) return []
    const end: MeetingEvent = { type: 'end', meeting: m, end: m.releasedAt, endedBy: 'released' }
    // Another app took over: the next meeting, from when it was first seen with the mic.
    const next = [...this.away].filter(([a]) => apps.includes(a))
    this.meeting = null
    this.away.clear()
    if (next.length === 0) return [end]
    return [end, this.begin(next[0]![1], next.map(([a]) => a))]
  }

  /**
   * The retake was the next meeting (its window titles say so): the meeting ends when its app let go, and the next
   * one, in the same app, starts when it took the mic back. Nothing without a retake.
   */
  split(): MeetingEvent[] {
    const m = this.meeting
    const r = this.retake_
    if (!m || !r) return []
    const end: MeetingEvent = { type: 'end', meeting: m, end: r.off, endedBy: 'released' }
    return [end, this.begin(r.on, [m.apps[0]!])]
  }

  /** The retake was the same meeting (a rejoin, a device switch), or the titles can't tell. */
  settle(): void {
    this.retake_ = null
  }

  /** Ends a meeting in progress now (Turnwise is quitting). */
  close(now: number): MeetingEvent[] {
    const m = this.meeting
    if (!m) return []
    this.meeting = null
    this.away.clear()
    this.retake_ = null
    return [{ type: 'end', meeting: m, end: m.releasedAt ?? now, endedBy: 'quit' }]
  }

  private begin(start: number, apps: MeetingApp[]): MeetingEvent {
    this.meeting = { apps, start, releasedAt: null }
    this.retake_ = null
    return { type: 'start', meeting: this.meeting }
  }
}

/** When the meeting's app let go of the mic, and when it took it back. */
export interface Retake {
  off: number
  on: number
}

// ---- arming ----

export interface ArmingState {
  /** Listen now is on; it stays on until turned off. */
  listenNow: boolean
  /** A meeting is in progress. */
  meeting: boolean
  /** Listening was turned off during this meeting; cleared when the meeting ends. */
  skipped: boolean
}

export interface Arming {
  /** The microphone is open; the stripe shows and the tray icon is green. */
  listen: boolean
  /** Why it listens. */
  reason: 'listen-now' | 'meeting' | null
}

export function arming(s: ArmingState): Arming {
  const meetingListens = s.meeting && !s.skipped
  return {
    listen: s.listenNow || meetingListens,
    reason: s.listenNow ? 'listen-now' : meetingListens ? 'meeting' : null
  }
}

/**
 * Listen now switched on or off (tray, settings). During a meeting, off skips the rest of the meeting and on
 * listens to it again; it doesn't leave Listen now on after the meeting.
 */
export function toggleListening(s: ArmingState, on: boolean): ArmingState {
  if (on) return s.meeting ? { ...s, skipped: false } : { ...s, listenNow: true, skipped: false }
  return { ...s, listenNow: false, skipped: s.meeting || s.skipped }
}

// ---- logs/meetings.jsonl ----

/**
 * 2: speakingS, othersS, talkShare, cpuPct. 3 (0.4.2): othersS and talkShare are null when the speaker sound was off.
 * 4 (1.0.2): ... null only when the others' voices weren't counted for more than OTHERS_OFF_MAX of the time timed
 * (the speaker sound off, the meeting app on another output, no loopback); before, any moment of that made them null.
 */
export const MEETING_LOG_VERSION = 4

/**
 * The others' time and the share are unknown when the others' voices weren't counted for more than this part of the
 * time timed. Less (the meeting app on another output for the first 20 s of an hour) leaves them a little low.
 */
export const OTHERS_OFF_MAX = 0.05

export interface MeetingStats {
  /** Turns that ended during the meeting. */
  turns: number
  /** Their total length. */
  talkS: number
  /** Voice drove turns at some point during the meeting. */
  listened: boolean
  /** Seconds my voice was heard (after the echo guard), and the others' voices, while voice drove turns. */
  speakingS: number
  othersS: number
  /** Seconds voice drove turns, and of those, the seconds the others' voices weren't counted (see OTHERS_OFF_MAX). */
  timedS: number
  othersOffS: number
  /** Turnwise's average CPU use during the meeting, % of one core; null if unknown. */
  cpuPct: number | null
}

export function newMeetingStats(): MeetingStats {
  return { turns: 0, talkS: 0, listened: false, speakingS: 0, othersS: 0, timedS: 0, othersOffS: 0, cpuPct: null }
}

/** The others' voices weren't counted for too much of the meeting: their time and the share are unknown. */
export function othersUnknown(stats: Pick<MeetingStats, 'timedS' | 'othersOffS'>): boolean {
  return stats.othersOffS > OTHERS_OFF_MAX * stats.timedS
}

/** My share of the talking: speakingS / (speakingS + othersS); null when no voice was heard, or the others' voices
 *  weren't counted (othersUnknown). */
export function talkShare(stats: Pick<MeetingStats, 'speakingS' | 'othersS'> & { othersOff?: boolean }): number | null {
  if (stats.othersOff) return null
  const all = stats.speakingS + stats.othersS
  return all > 0 ? Math.round((stats.speakingS / all) * 100) / 100 : null
}

export interface MeetingLogEntry {
  v: number
  /** The app that started the meeting. */
  app: MeetingApp
  /** All meeting apps that used the mic during it. */
  apps: MeetingApp[]
  start: string
  end: string
  durationS: number
  turns: number
  talkS: number
  listened: boolean
  speakingS: number
  /** null: not counted, e.g. the speaker sound was off (v 3; see othersUnknown). */
  othersS: number | null
  /** My share of the voices heard, 0–1 (null: nothing heard, e.g. listening was off for the meeting, or the others'
   *  voices weren't counted). */
  talkShare: number | null
  cpuPct: number | null
  endedBy: MeetingEndCause
}

export function meetingLogEntry(
  m: Meeting,
  end: number,
  endedBy: MeetingEndCause,
  stats: MeetingStats,
  clock: ClockPair,
  offsetMin?: number
): MeetingLogEntry {
  const othersOff = othersUnknown(stats)
  return {
    v: MEETING_LOG_VERSION,
    app: m.apps[0]!,
    apps: [...m.apps],
    start: wallTime(clock, m.start, offsetMin),
    end: wallTime(clock, end, offsetMin),
    durationS: r2(Math.max(0, end - m.start)),
    turns: stats.turns,
    talkS: r2(stats.talkS),
    listened: stats.listened,
    speakingS: r2(stats.speakingS),
    othersS: othersOff ? null : r2(stats.othersS),
    talkShare: talkShare({ ...stats, othersOff }),
    cpuPct: stats.cpuPct === null ? null : Math.round(stats.cpuPct * 10) / 10,
    endedBy
  }
}
