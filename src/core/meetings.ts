// Meetings and arming. A meeting is a stretch of time while an allowlisted app (audio.listenToApps) uses the
// microphone. It arms Turnwise: it listens, and the stripe shows. Pure: the app list comes in from the
// mic watcher (core/mic-watcher.ts; on Windows the consent store), decisions go out.

import type { MeetingApp } from './meeting-apps'
import { r2, wallTime, type ClockPair } from './turn-log'

/** Apps often let go of the mic for a moment (switching devices, rejoining); a meeting ends after this long without. */
export const MEETING_END_DELAY_S = 10

export interface Meeting {
  /** The app that started it first, then any others that used the mic during it. */
  apps: MeetingApp[]
  start: number
  /** When no meeting app was seen any more; null while one holds the mic. */
  releasedAt: number | null
}

/** 'released': the meeting apps let go of the mic; 'quit': Turnwise quit during the meeting. */
export type MeetingEndCause = 'released' | 'quit'

export type MeetingEvent =
  | { type: 'start'; meeting: Meeting }
  | { type: 'end'; meeting: Meeting; end: number; endedBy: MeetingEndCause }

export class MeetingTracker {
  private meeting: Meeting | null = null

  constructor(public endDelayS = MEETING_END_DELAY_S) {}

  get current(): Meeting | null {
    return this.meeting
  }

  /**
   * `apps`: the allowlisted apps using the mic now. Call it when that changes, and every second or so
   * (to end a meeting once the delay has passed).
   */
  update(now: number, apps: readonly MeetingApp[]): MeetingEvent[] {
    const m = this.meeting
    if (apps.length > 0) {
      if (!m) {
        this.meeting = { apps: [...apps], start: now, releasedAt: null }
        return [{ type: 'start', meeting: this.meeting }]
      }
      for (const a of apps) if (!m.apps.includes(a)) m.apps.push(a)
      m.releasedAt = null
      return []
    }
    if (!m) return []
    m.releasedAt ??= now
    if (now - m.releasedAt < this.endDelayS) return []
    this.meeting = null
    return [{ type: 'end', meeting: m, end: m.releasedAt, endedBy: 'released' }]
  }

  /** Ends a meeting in progress now (Turnwise is quitting). */
  close(now: number): MeetingEvent[] {
    const m = this.meeting
    if (!m) return []
    this.meeting = null
    return [{ type: 'end', meeting: m, end: m.releasedAt ?? now, endedBy: 'quit' }]
  }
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

/** 2: speakingS, othersS, talkShare, cpuPct. 3 (0.4.2): othersS and talkShare are null when the speaker sound was off. */
export const MEETING_LOG_VERSION = 3

export interface MeetingStats {
  /** Turns that ended during the meeting. */
  turns: number
  /** Their total length. */
  talkS: number
  /** Voice drove turns at some point during the meeting. */
  listened: boolean
  /** Seconds my voice was heard (after the echo guard), and the others' voices, while listening. */
  speakingS: number
  othersS: number
  /** Timed at some point with the speaker sound off (audio.speakerSound): the others' voices weren't counted, so
   *  othersS and the share are unknown. */
  othersOff: boolean
  /** Turnwise's average CPU use during the meeting, % of one core; null if unknown. */
  cpuPct: number | null
}

export function newMeetingStats(): MeetingStats {
  return { turns: 0, talkS: 0, listened: false, speakingS: 0, othersS: 0, othersOff: false, cpuPct: null }
}

/** My share of the talking: speakingS / (speakingS + othersS); null when no voice was heard, or the others' voices
 *  weren't counted (the speaker sound was off). */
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
  /** null: not counted, the speaker sound was off (v 3). */
  othersS: number | null
  /** My share of the voices heard, 0–1 (null: nothing heard, e.g. listening was off for the meeting, or the speaker
   *  sound was off). */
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
    othersS: stats.othersOff ? null : r2(stats.othersS),
    talkShare: talkShare(stats),
    cpuPct: stats.cpuPct === null ? null : Math.round(stats.cpuPct * 10) / 10,
    endedBy
  }
}
