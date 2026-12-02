// Today's numbers for the tray panel (S14) and the summary after a meeting: meetings, my share of the talking,
// turns over budget, and (from S22) how long I talked: the total length of today's turns. Pure: main seeds it from the tail of logs/meetings.jsonl and logs/turns.jsonl at start, and
// adds each turn and meeting as it is logged. "Today" is the local date the log lines carry.

import type { MeetingLogEntry } from './meetings'
import type { TurnLogEntry } from './turn-log'

/** What a turn needs to count here. */
export type DayTurn = Pick<TurnLogEntry, 'start' | 'app' | 'overtimeS' | 'durationS'>

/** The local date of a log time ("2026-11-19T11:42:05.123+01:00" → "2026-11-19"). */
export const dayOf = (iso: string): string => iso.slice(0, 10)

/** "11:42" from a log time. */
export const clockOf = (iso: string): string => iso.slice(11, 16)

/** A meeting in progress: it counts as one of today's, and its voices count towards the share (unless the others'
 *  voices weren't counted for too much of it: meetings.ts othersUnknown). */
export interface LiveMeeting {
  speakingS: number
  othersS: number
  othersOff?: boolean
}

export interface DayStats {
  /** Meetings today, the one in progress included. */
  meetings: number
  /** My share of the voices heard in them, 0–1; null when none were heard. */
  share: number | null
  /** Turns today that ran past their budget, in meetings or not. */
  overBudget: number
  /** Today's turns added up (seconds), in meetings or not: what the stripe counted. A running turn counts once it ends. */
  talkS: number
}

export interface MeetingSummary {
  entry: MeetingLogEntry
  /** Its turns that ran past their budget. */
  overBudget: number
}

export class DayLog {
  private meetings: MeetingLogEntry[] = []
  private turns: DayTurn[] = []

  /** Keeps only `day`'s entries (called as the date may have changed). */
  private keep(day: string): void {
    if (this.meetings.some((m) => dayOf(m.start) !== day)) this.meetings = this.meetings.filter((m) => dayOf(m.start) === day)
    if (this.turns.some((t) => dayOf(t.start) !== day)) this.turns = this.turns.filter((t) => dayOf(t.start) === day)
  }

  addMeeting(entry: MeetingLogEntry): void {
    this.meetings.push(entry)
  }

  addTurn(turn: DayTurn): void {
    this.turns.push({ start: turn.start, app: turn.app, overtimeS: turn.overtimeS, durationS: turn.durationS ?? 0 })
  }

  stats(day: string, live: LiveMeeting | null = null): DayStats {
    this.keep(day)
    let speaking = 0
    let all = 0
    // Only meetings where the others' voices were counted: one with the speaker sound off would read as all mine.
    // (A meeting log line has othersS null then; a live meeting says othersOff.)
    for (const m of [...this.meetings, ...(live && !live.othersOff ? [live] : [])]) {
      if (m.othersS === null) continue
      speaking += m.speakingS ?? 0
      all += (m.speakingS ?? 0) + (m.othersS ?? 0)
    }
    return {
      meetings: this.meetings.length + (live ? 1 : 0),
      share: all > 0 ? speaking / all : null,
      overBudget: this.turns.filter((t) => t.overtimeS > 0).length,
      talkS: this.turns.reduce((sum, t) => sum + t.durationS, 0)
    }
  }

  /** The meeting that ended last today, or null before the first one. */
  lastMeeting(day: string): MeetingSummary | null {
    this.keep(day)
    const entry = this.meetings.reduce<MeetingLogEntry | null>((a, m) => (!a || Date.parse(m.end) >= Date.parse(a.end) ? m : a), null)
    return entry ? this.summary(entry) : null
  }

  /** `entry` with the count of its turns over budget (turns in a meeting carry its app and start inside it). */
  summary(entry: MeetingLogEntry): MeetingSummary {
    const from = Date.parse(entry.start)
    const to = Date.parse(entry.end)
    const overBudget = this.turns.filter((t) => {
      const at = Date.parse(t.start)
      return t.app !== null && t.overtimeS > 0 && at >= from && at <= to
    }).length
    return { entry, overBudget }
  }
}

/** Parses JSON lines, skipping broken ones (a line cut by a crash, the partial first line of a file's tail). */
export function parseJsonl<T>(text: string): T[] {
  const out: T[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      out.push(JSON.parse(line) as T)
    } catch {
      // skipped
    }
  }
  return out
}

// ---- wording ----

/** "8 min", "1 h 5 min"; under a minute rounds up to "1 min", and none is "0 min". */
export function minutes(s: number): string {
  if (s <= 0) return '0 min'
  const m = Math.max(1, Math.round(s / 60))
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
}

/** "26 %" */
export const percent = (share: number): string => `${Math.round(share * 100)} %`

/** "14 turns, 2 over budget", "1 turn, none over budget", "no turns". */
export function turnsLine(turns: number, overBudget: number): string {
  if (turns === 0) return 'no turns'
  const over = overBudget === 0 ? 'none' : String(overBudget)
  return `${turns} turn${turns === 1 ? '' : 's'}, ${over} over budget`
}

/** The panel's last meeting (S23): "Teams 11:42–11:50" on the left; "8 min · you 26 %" or "8 min · not timed" on the right. */
export interface LastMeetingParts {
  /** "Teams 11:42–11:50" */
  title: string
  /** "8 min" */
  length: string
  /** "26 %"; null when it wasn't timed or no voices were heard. */
  share: string | null
  timed: boolean
}

export function lastMeetingParts(s: MeetingSummary, appLabel: string): LastMeetingParts {
  const e = s.entry
  return {
    title: `${appLabel} ${clockOf(e.start)}–${clockOf(e.end)}`,
    length: minutes(e.durationS),
    share: e.listened && e.talkShare !== null ? percent(e.talkShare) : null,
    timed: e.listened
  }
}

/** Meetings shorter than this get no summary (a sound check, a call that didn't connect). */
export const SUMMARY_MIN_S = 60

/**
 * The notification after a meeting (opt-in): "Teams meeting · 26 min" / "You talked 29 % · 14 turns, 2 over budget".
 * Null for a meeting that wasn't listened to or was very short, or one cut off by quitting.
 */
export function meetingSummaryText(s: MeetingSummary, appLabel: string, minS = SUMMARY_MIN_S): { title: string; content: string } | null {
  const e = s.entry
  if (!e.listened || e.endedBy !== 'released' || e.durationS < minS) return null
  const turns = turnsLine(e.turns, s.overBudget)
  const content = e.talkShare !== null ? `You talked ${percent(e.talkShare)} · ${turns}` : turns.charAt(0).toUpperCase() + turns.slice(1)
  return { title: `${appLabel} meeting · ${minutes(e.durationS)}`, content }
}
