// Appends JSON lines to files in %APPDATA%\Turnwise\logs: turns.jsonl, meetings.jsonl and, when switched on,
// trace-YYYY-MM-DD.jsonl. Turn and meeting lines are rare and small, so they're written synchronously: nothing is
// lost on quit and lines never interleave. The trace (ten lines a second) is batched by BufferedLog, and its files
// are deleted after 14 days by TraceCleaner (from 0.4.4).
// No Electron imports (unit-tested). No audio is ever written anywhere.

import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readdirSync, readSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { dayOf } from '../core/today'
import { oldTraceFiles } from '../core/trace'
import { isoLocal } from '../core/turn-log'

export const TURNS_LOG = 'turns.jsonl'
export const MEETINGS_LOG = 'meetings.jsonl'
/** How much of the end of a log readTail reads: a busy day of turns is about 250 KB. */
export const TAIL_BYTES = 1 << 20

export class JsonlLog {
  private failing = false
  /** Called once when writing starts failing (again after a success). */
  onError: (message: string) => void = () => {}

  constructor(readonly dir: string) {}

  file(name: string): string {
    return join(this.dir, name)
  }

  ensureDir(): void {
    try {
      mkdirSync(this.dir, { recursive: true })
    } catch {
      // append() reports write problems
    }
  }

  /** The last `maxBytes` of a log as text ('' if it isn't there); the first line may be cut. */
  readTail(name: string, maxBytes = TAIL_BYTES): string {
    let fd: number | null = null
    try {
      fd = openSync(this.file(name), 'r')
      const size = fstatSync(fd).size
      const length = Math.min(size, maxBytes)
      const buf = Buffer.alloc(length)
      readSync(fd, buf, 0, length, size - length)
      return buf.toString('utf8')
    } catch {
      return ''
    } finally {
      if (fd !== null) closeSync(fd)
    }
  }

  append(name: string, entry: unknown): boolean {
    return this.appendMany(name, [entry])
  }

  appendMany(name: string, entries: readonly unknown[]): boolean {
    if (entries.length === 0) return true
    try {
      mkdirSync(this.dir, { recursive: true })
      appendFileSync(this.file(name), entries.map((e) => `${JSON.stringify(e)}\n`).join(''))
      this.failing = false
      return true
    } catch (e) {
      if (!this.failing) this.onError(`Couldn't write ${this.file(name)}: ${e instanceof Error ? e.message : String(e)}`)
      this.failing = true
      return false
    }
  }
}

/** How often TraceCleaner.tick looks whether the date has changed (ms). */
export const TRACE_CLEAN_EVERY_MS = 60 * 60_000

/**
 * Deletes the voice-trace files older than 14 days (core/trace.ts: oldTraceFiles) once per local day: at start and on
 * the first tick after midnight, whether or not the trace is on now. One file at a time, by its exact name; a file
 * that can't be deleted (open in an editor, say) is reported and skipped, and tried again the next day.
 */
export class TraceCleaner {
  private day: string | null = null
  /** Told about each file that couldn't be deleted. */
  onError: (message: string) => void = (message) => console.warn(message)

  constructor(
    private readonly log: JsonlLog,
    private readonly today: () => string = () => dayOf(isoLocal(Date.now()))
  ) {}

  /** Cleans when the local date differs from the last clean (always on the first call); the names deleted. */
  tick(): string[] {
    const day = this.today()
    if (day === this.day) return []
    this.day = day
    return this.clean(day)
  }

  /** Deletes the trace files past their 14 days on `day`; the names deleted. */
  clean(day = this.today()): string[] {
    let names: string[]
    try {
      names = readdirSync(this.log.dir, { withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => e.name)
    } catch {
      return [] // no logs folder yet
    }
    const removed: string[] = []
    for (const name of oldTraceFiles(names, day)) {
      try {
        unlinkSync(this.log.file(name))
        removed.push(name)
      } catch (e) {
        this.onError(`Couldn't delete ${this.log.file(name)}: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    return removed
  }
}

/** Collects lines and writes them every `everyMs`, one write per file; flush() writes what's waiting now. */
export class BufferedLog {
  private pending = new Map<string, unknown[]>()
  private timer: NodeJS.Timeout | null = null

  constructor(
    private readonly log: JsonlLog,
    private readonly everyMs = 2000
  ) {}

  add(name: string, entry: unknown): void {
    const list = this.pending.get(name)
    if (list) list.push(entry)
    else this.pending.set(name, [entry])
    this.timer ??= setTimeout(() => this.flush(), this.everyMs)
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const batches = this.pending
    this.pending = new Map()
    for (const [name, entries] of batches) this.log.appendMany(name, entries)
  }
}
