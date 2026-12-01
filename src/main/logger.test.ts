import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BufferedLog, JsonlLog, TraceCleaner } from './logger'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tt-log-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('JsonlLog', () => {
  it('creates the folder and appends one line per entry', () => {
    const log = new JsonlLog(join(dir, 'logs'))
    expect(log.append('turns.jsonl', { a: 1 })).toBe(true)
    expect(log.append('turns.jsonl', { b: 'x\ny' })).toBe(true)
    const lines = readFileSync(join(dir, 'logs', 'turns.jsonl'), 'utf8').split('\n')
    expect(lines).toEqual(['{"a":1}', String.raw`{"b":"x\ny"}`, ''])
  })

  it('reads the end of a log, or nothing when it is missing', () => {
    const log = new JsonlLog(join(dir, 'logs'))
    expect(log.readTail('turns.jsonl')).toBe('')
    log.append('turns.jsonl', { a: 1 })
    log.append('turns.jsonl', { b: 2 })
    expect(log.readTail('turns.jsonl')).toBe('{"a":1}\n{"b":2}\n')
    expect(log.readTail('turns.jsonl', 8)).toBe('{"b":2}\n')
  })

  it('BufferedLog writes nothing until flushed, then each file in one go', () => {
    const log = new JsonlLog(join(dir, 'logs'))
    const buffered = new BufferedLog(log, 60_000)
    buffered.add('trace-a.jsonl', { n: 1 })
    buffered.add('trace-b.jsonl', { n: 2 })
    buffered.add('trace-a.jsonl', { n: 3 })
    expect(() => readFileSync(join(dir, 'logs', 'trace-a.jsonl'))).toThrow()
    buffered.flush()
    expect(readFileSync(join(dir, 'logs', 'trace-a.jsonl'), 'utf8')).toBe('{"n":1}\n{"n":3}\n')
    expect(readFileSync(join(dir, 'logs', 'trace-b.jsonl'), 'utf8')).toBe('{"n":2}\n')
    buffered.flush()
    expect(readFileSync(join(dir, 'logs', 'trace-a.jsonl'), 'utf8')).toBe('{"n":1}\n{"n":3}\n')
  })

  it('reports a failure once until a write succeeds again', () => {
    writeFileSync(join(dir, 'blocked'), '')
    const errors: string[] = []
    const log = new JsonlLog(join(dir, 'blocked')) // a file where the folder should be
    log.onError = (m) => errors.push(m)
    expect(log.append('turns.jsonl', {})).toBe(false)
    expect(log.append('turns.jsonl', {})).toBe(false)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('turns.jsonl')
  })
})

describe('TraceCleaner', () => {
  const names = [
    'trace-2026-12-01.jsonl',
    'trace-2026-11-17.jsonl',
    'trace-2026-11-16.jsonl',
    'trace-2026-10-01.jsonl',
    'turns.jsonl',
    'meetings.jsonl',
    'trace-2020-01-01.jsonl.bak'
  ]
  const setup = (log: JsonlLog): void => {
    log.ensureDir()
    for (const name of names) writeFileSync(log.file(name), '{}\n')
  }
  const left = (log: JsonlLog): string[] => readdirSync(log.dir).sort()

  it('deletes the trace files older than 14 days once a day, and nothing else', () => {
    const log = new JsonlLog(join(dir, 'logs'))
    setup(log)
    let today = '2026-12-01'
    const cleaner = new TraceCleaner(log, () => today)
    expect(cleaner.tick().sort()).toEqual(['trace-2026-10-01.jsonl', 'trace-2026-11-16.jsonl'])
    expect(left(log)).toEqual(['meetings.jsonl', 'trace-2020-01-01.jsonl.bak', 'trace-2026-11-17.jsonl', 'trace-2026-12-01.jsonl', 'turns.jsonl'])
    // The same day: nothing to do; the next: 2026-11-17 is now 15 days old.
    expect(cleaner.tick()).toEqual([])
    today = '2026-12-02'
    expect(cleaner.tick()).toEqual(['trace-2026-11-17.jsonl'])
    expect(left(log)).toEqual(['meetings.jsonl', 'trace-2020-01-01.jsonl.bak', 'trace-2026-12-01.jsonl', 'turns.jsonl'])
  })

  it('does nothing without a logs folder', () => {
    expect(new TraceCleaner(new JsonlLog(join(dir, 'none')), () => '2026-12-01').tick()).toEqual([])
  })

  it('skips a file it cannot delete, says so, and deletes the rest', () => {
    class Flaky extends JsonlLog {
      override file(name: string): string {
        return name === 'trace-2026-10-01.jsonl' ? join(this.dir, 'gone', name) : super.file(name)
      }
    }
    const log = new Flaky(join(dir, 'logs'))
    log.ensureDir()
    for (const name of ['trace-2026-10-01.jsonl', 'trace-2026-11-16.jsonl']) writeFileSync(join(log.dir, name), '{}\n')
    const errors: string[] = []
    const cleaner = new TraceCleaner(log, () => '2026-12-01')
    cleaner.onError = (m) => errors.push(m)
    expect(cleaner.tick()).toEqual(['trace-2026-11-16.jsonl'])
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('trace-2026-10-01.jsonl')
  })
})
