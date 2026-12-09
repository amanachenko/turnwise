// The voice trace (logs/trace-YYYY-MM-DD.jsonl, off by default, each file kept for 14 days: oldTraceFiles): ten lines
// a second while listening, for tuning the turn rules from real meetings. Each line sums up 100 ms of audio: the highest speech probability and
// level on the mic and on the loopback, whether the mixer counted speech, and the turn phase. Never audio.
// The 100 ms go by the frames' own times, not by when they arrive: they come in bursts (0.3.5), and until then
// a timer cut the lines about every 110 ms (Windows' timer granularity).

import { isoLocal, r2 } from './turn-log'
import type { Phase, VoiceFrame } from './turn-machine'

/** Each line covers this much audio (s), ending on a multiple of it. */
export const TRACE_EVERY_S = 0.1

export interface TraceLine {
  t: string
  /** Highest speech probability, mic and loopback. -1 when that stream sent nothing. */
  me: number
  far: number
  /** Highest level in dBFS (RMS of a 32 ms frame; -100 is digital silence). Null when that stream sent nothing. */
  meDb: number | null
  farDb: number | null
  /** The mixer counted my speech (after the echo guard) / the far end's speech in some frame. */
  meSpeech: boolean
  farSpeech: boolean
  /** The echo guard discarded mic speech in some frame. */
  suppressed: boolean
  phase: Phase
}

/** Something that happened while listening, between the summary lines. */
export type TraceEvent =
  | {
      t: string
      /** The audio page reopened the mic and the loopback (listening paused 1.5–3.5 s). */
      event: 'audio-restart'
      why: string
    }
  | ({ t: string; event: 'devices' } & TraceDevices)
  | {
      t: string
      /** The mic gave no sound for `quietS` (core/meeting-devices.ts MicSilence): "Can't time turns" shows. */
      event: 'mic-silent'
      mic: string | null
      quietS: number
    }
  | {
      t: string
      /** Sound from the mic again (or it was reopened) after being silent. */
      event: 'mic-sound'
      mic: string | null
    }
  | {
      t: string
      /**
       * The meeting's app took the mic back `gapS` after letting go, and its window titles named another meeting
       * (core/meeting-titles.ts): that was the next meeting (S27). The titles themselves are never written.
       */
      event: 'meeting-split'
      app: string
      gapS: number
    }

/** What the devices are (S24), written whenever any of it changes while listening. */
export interface TraceDevices {
  /** The audio page's mic, its saved choice (audio.micDeviceId) and the meeting app's mic it was asked to open. */
  mic: string | null
  requested: string
  follow: string | null
  /** The meeting app seen with streams, the mics it records from and the outputs it plays on right now. */
  app: string | null
  appMics: string[]
  appOutputs: string[]
  /** Windows' default output (what the loopback records); `mismatch`: the app plays only elsewhere. */
  defaultOutput: string | null
  mismatch: boolean
  /** ... and out loud there, so voice doesn't drive turns (S26). */
  outLoud: boolean
}

/** One frame's voice detection on both streams (null: that stream sent nothing). */
export interface TraceVad {
  me: number | null
  far: number | null
  meDb: number | null
  farDb: number | null
}

const maxOf = (a: number | null, b: number | null): number | null => (b === null ? a : a === null ? b : Math.max(a, b))

export class TraceSampler {
  /** Where the open line's 100 ms end (s, the frames' clock); null when no line is open. */
  private end: number | null = null
  private me = -1
  private far = -1
  private meDb: number | null = null
  private farDb: number | null = null
  private meSpeech = false
  private farSpeech = false
  private suppressed = false

  /**
   * The line still open: it ends at this time, and a frame ending later belongs to the next one, so take() it
   * first. Null when none is open.
   */
  get due(): number | null {
    return this.end
  }

  /** One frame's voice detection; `t` is the frame's end. Opens a line if none is open. */
  vad(v: TraceVad, t: number): void {
    this.end ??= Math.ceil(t / TRACE_EVERY_S - 1e-6) * TRACE_EVERY_S
    if (v.me !== null) this.me = Math.max(this.me, v.me)
    if (v.far !== null) this.far = Math.max(this.far, v.far)
    this.meDb = maxOf(this.meDb, v.meDb)
    this.farDb = maxOf(this.farDb, v.farDb)
  }

  frame(f: VoiceFrame): void {
    this.meSpeech ||= f.me
    this.farSpeech ||= f.far
    this.suppressed ||= f.suppressed === true
  }

  /** The open line (`wallMs`: when its 100 ms end), and closes it; null if no voice detection ran in it. */
  take(wallMs: number, phase: Phase, offsetMin?: number): TraceLine | null {
    if (this.me < 0 && this.far < 0) {
      this.reset()
      return null
    }
    const line: TraceLine = {
      t: isoLocal(wallMs, offsetMin),
      me: this.me < 0 ? -1 : r2(this.me),
      far: this.far < 0 ? -1 : r2(this.far),
      meDb: this.meDb,
      farDb: this.farDb,
      meSpeech: this.meSpeech,
      farSpeech: this.farSpeech,
      suppressed: this.suppressed,
      phase
    }
    this.reset()
    return line
  }

  reset(): void {
    this.end = null
    this.me = this.far = -1
    this.meDb = this.farDb = null
    this.meSpeech = this.farSpeech = this.suppressed = false
  }
}

/** "trace-2026-11-17.jsonl", by the local date at `wallMs`. */
export function traceFileName(wallMs: number, offsetMin?: number): string {
  return `trace-${isoLocal(wallMs, offsetMin).slice(0, 10)}.jsonl`
}

// ---- Keeping the trace for 14 days (G4, 0.4.4) ----

/** A voice-trace file is deleted once it is older than this many days: today's and the 14 days before it stay. */
export const TRACE_KEEP_DAYS = 14

const DAY_MS = 86_400_000
const TRACE_NAME = /^trace-(\d{4})-(\d{2})-(\d{2})\.jsonl$/
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/

/** Days since 1970-01-01 for a real calendar date; null for one like 2026-02-30. */
function dayNumber(y: string, m: string, d: string): number | null {
  const [year, month, date] = [Number(y), Number(m), Number(d)]
  const ms = Date.UTC(year, month - 1, date)
  const back = new Date(ms)
  return back.getUTCFullYear() === year && back.getUTCMonth() === month - 1 && back.getUTCDate() === date ? ms / DAY_MS : null
}

/** "2026-11-17" as a day number; null for anything else. */
export function parseDay(day: string): number | null {
  const m = DAY.exec(day)
  return m ? dayNumber(m[1]!, m[2]!, m[3]!) : null
}

/** The date of a voice-trace file from its name ("trace-2026-11-17.jsonl"), as a day number; null for any other file. */
export function traceDay(name: string): number | null {
  const m = TRACE_NAME.exec(name)
  return m ? dayNumber(m[1]!, m[2]!, m[3]!) : null
}

/** "2026-12-01" moved by `days` ("2026-11-17" for -14). */
export function shiftDay(day: string, days: number): string {
  const n = parseDay(day)
  if (n === null) throw new Error(`Not a date: ${day}`)
  return new Date((n + days) * DAY_MS).toISOString().slice(0, 10)
}

/**
 * Which of a log folder's files to delete on `today` (the local date, "2026-12-01"): the voice-trace files dated more
 * than TRACE_KEEP_DAYS days before it, so on 2026-12-01 the ones from 2026-11-16 and earlier go and 2026-11-17 stays.
 * Only exact trace-YYYY-MM-DD.jsonl names with a real date count; turns.jsonl, meetings.jsonl and anything else are
 * never touched. The date comes from the name, not the file's time.
 * If any trace file is dated after today, the clock looks set back (a flat CMOS battery resets it to an old date) or
 * the files came from another clock, so nothing is deleted until today catches up.
 */
export function oldTraceFiles(names: readonly string[], today: string): string[] {
  const now = parseDay(today)
  if (now === null) return []
  const dated = names.flatMap((name) => {
    const day = traceDay(name)
    return day === null ? [] : [{ name, day }]
  })
  if (dated.some((f) => f.day > now)) return []
  return dated.filter((f) => f.day < now - TRACE_KEEP_DAYS).map((f) => f.name)
}
