// One line of logs/turns.jsonl per finished turn. Pure: the record from the turn machine plus what was in
// effect, out comes a plain object for JSON. Times are local with their UTC offset; seconds are rounded to 10 ms.

import type { EndCause, TurnRecord, TurnRules } from './turn-machine'
import { overtimeS, zoneAt, type ZoneDurations, type ZoneName } from './zones'

/** Bump when a field changes meaning or goes away (adding fields doesn't need it). 2: no `mode` (0.3.2). */
export const TURN_LOG_VERSION = 2

export interface TurnContext {
  presetId: string
  zones: ZoneDurations
  rules: TurnRules
  /** The app of the meeting the turn was in; null outside meetings. */
  app: string | null
  clock: ClockPair
}

/** One moment on both clocks: the turn machine's (seconds) and the wall clock (ms since the epoch). */
export interface ClockPair {
  mono: number
  wallMs: number
}

export interface TurnLogEntry {
  v: number
  start: string
  end: string
  durationS: number
  speakingS: number
  pauses: number
  longestPauseS: number
  /** The furthest zone the turn reached. */
  peakZone: ZoneName
  /** Seconds past the whole budget (0 within it). */
  overtimeS: number
  /** Always 'voice' from 0.3.4. Older lines may say 'hotkey' (with null speech stats when it ran while not
   *  listening), and end by 'hotkey', 'reset' or 'pause' too. */
  startedBy: 'voice'
  endedBy: EndCause
  suppressedS: number
  short: boolean
  app: string | null
  preset: string
  zones: ZoneDurations
  rules: TurnRules
}

export const r2 = (s: number): number => Math.round(s * 100) / 100
const pad = (n: number, w = 2): string => String(n).padStart(w, '0')

/** "2026-11-16T16:42:05.123+01:00": the local time at `ms` with its UTC offset (minutes east of UTC). */
export function isoLocal(ms: number, offsetMin = -new Date(ms).getTimezoneOffset()): string {
  const d = new Date(ms + offsetMin * 60_000)
  const sign = offsetMin >= 0 ? '+' : '-'
  const off = Math.abs(offsetMin)
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}.${pad(d.getUTCMilliseconds(), 3)}` +
    `${sign}${pad(Math.floor(off / 60))}:${pad(off % 60)}`
  )
}

/** The local time (isoLocal) of `t` on the turn machine's clock. */
export function wallTime(clock: ClockPair, t: number, offsetMin?: number): string {
  return isoLocal(Math.round(clock.wallMs - (clock.mono - t) * 1000), offsetMin)
}

export function turnLogEntry(record: TurnRecord, ctx: TurnContext, offsetMin?: number): TurnLogEntry {
  const wall = (t: number): string => wallTime(ctx.clock, t, offsetMin)
  return {
    v: TURN_LOG_VERSION,
    start: wall(record.start),
    end: wall(record.end),
    durationS: r2(record.durationS),
    speakingS: r2(record.speakingS),
    pauses: record.pauses,
    longestPauseS: r2(record.longestPauseS),
    peakZone: zoneAt(ctx.zones, record.durationS) ?? 'green',
    overtimeS: r2(overtimeS(ctx.zones, record.durationS)),
    startedBy: 'voice',
    endedBy: record.endedBy,
    suppressedS: r2(record.suppressedS),
    short: record.short,
    app: ctx.app,
    preset: ctx.presetId,
    zones: { ...ctx.zones },
    rules: { ...ctx.rules }
  }
}
