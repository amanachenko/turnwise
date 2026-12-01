import { describe, expect, it } from 'vitest'
import { oldTraceFiles, parseDay, shiftDay, TRACE_KEEP_DAYS, TraceSampler, traceDay, traceFileName } from './trace'

const at = Date.UTC(2026, 10, 17, 23, 30, 0, 250)

describe('TraceSampler', () => {
  it('nothing heard: no line', () => {
    expect(new TraceSampler().take(at, 'idle', 0)).toBeNull()
  })

  it('sums up the frames of its 100 ms: highest probabilities and levels, any speech, the phase', () => {
    const s = new TraceSampler()
    s.vad({ me: 0.2, far: 0.05, meDb: -61, farDb: -100 }, 10.032)
    s.vad({ me: 0.91234, far: null, meDb: -24, farDb: null }, 10.064)
    s.vad({ me: 0.4, far: 0.01, meDb: -40, farDb: -90 }, 10.096)
    s.frame({ t: 1, dt: 0.032, me: false, far: false })
    s.frame({ t: 1.032, dt: 0.032, me: true, far: false, suppressed: false })
    expect(s.take(at, 'talking', 0)).toEqual({
      t: '2026-11-17T23:30:00.250+00:00',
      me: 0.91,
      far: 0.05,
      meDb: -24,
      farDb: -90,
      meSpeech: true,
      farSpeech: false,
      suppressed: false,
      phase: 'talking'
    })
    expect(s.take(at + 100, 'talking', 0)).toBeNull()
  })

  it("goes by the frames' own time: each line covers 100 ms ending on a multiple of 0.1 s", () => {
    const s = new TraceSampler()
    expect(s.due).toBeNull()
    s.vad({ me: 0.1, far: 0.1, meDb: -50, farDb: -50 }, 10.032)
    expect(s.due).toBeCloseTo(10.1, 9)
    // A frame ending on the line's end still belongs to it.
    s.vad({ me: 0.1, far: 0.1, meDb: -50, farDb: -50 }, 10.1)
    expect(s.due).toBeCloseTo(10.1, 9)
    s.take(at, 'idle', 0)
    expect(s.due).toBeNull()
    s.vad({ me: 0.1, far: 0.1, meDb: -50, farDb: -50 }, 10.128)
    expect(s.due).toBeCloseTo(10.2, 9)
  })

  it('closes a line with nothing heard too', () => {
    const s = new TraceSampler()
    s.vad({ me: null, far: null, meDb: null, farDb: null }, 3.05)
    expect(s.take(at, 'idle', 0)).toBeNull()
    expect(s.due).toBeNull()
  })

  it('marks a stream that sent nothing with -1 (level null) and keeps the guard flag', () => {
    const s = new TraceSampler()
    s.vad({ me: null, far: 0.8, meDb: null, farDb: -20 }, 1)
    s.frame({ t: 1, dt: 0.032, me: false, far: true, suppressed: true })
    expect(s.take(at, 'idle', 0)).toMatchObject({ me: -1, far: 0.8, meDb: null, farDb: -20, farSpeech: true, suppressed: true })
  })
})

describe('traceFileName', () => {
  it('uses the local date', () => {
    expect(traceFileName(at, 0)).toBe('trace-2026-11-17.jsonl')
    expect(traceFileName(at, 60)).toBe('trace-2026-11-18.jsonl')
  })
})

describe('trace dates', () => {
  it('reads the date from an exact trace file name, and only from a real date', () => {
    expect(traceDay('trace-2026-11-17.jsonl')).toBe(parseDay('2026-11-17'))
    expect(traceDay('trace-2024-02-29.jsonl')).not.toBeNull()
    for (const name of [
      'trace-2026-02-30.jsonl',
      'trace-2026-13-01.jsonl',
      'trace-2026-11-7.jsonl',
      'trace-2026-11-17.jsonl.bak',
      'trace-2026-11-17.json',
      'trace-2026-11-17.jsonl ',
      'Trace-2026-11-17.jsonl',
      'old-trace-2026-11-17.jsonl',
      'trace-2026-11-17-2.jsonl',
      'turns.jsonl',
      'meetings.jsonl',
      'config.json'
    ]) {
      expect(traceDay(name), name).toBeNull()
    }
  })

  it('moves a day across months and years', () => {
    expect(shiftDay('2026-12-01', -14)).toBe('2026-11-17')
    expect(shiftDay('2026-03-01', -1)).toBe('2026-02-28')
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01')
    expect(() => shiftDay('yesterday', 1)).toThrow()
  })
})

describe('oldTraceFiles', () => {
  const today = '2026-12-01'
  const trace = (day: string): string => `trace-${day}.jsonl`

  it(`keeps today's file and the ${TRACE_KEEP_DAYS} days before it; older ones go`, () => {
    const names = [
      trace('2026-12-01'),
      trace('2026-11-30'),
      trace('2026-11-17'), // 14 days before: kept
      trace('2026-11-16'), // 15 days before: deleted
      trace('2026-10-01'),
      trace('2025-12-01')
    ]
    expect(oldTraceFiles(names, today)).toEqual([trace('2026-11-16'), trace('2026-10-01'), trace('2025-12-01')])
  })

  it('the boundary moves with the day', () => {
    expect(oldTraceFiles([trace('2026-11-17')], '2026-12-01')).toEqual([])
    expect(oldTraceFiles([trace('2026-11-17')], '2026-12-02')).toEqual([trace('2026-11-17')])
    // Across a year end.
    expect(oldTraceFiles([trace('2025-12-17'), trace('2025-12-18')], '2026-01-01')).toEqual([trace('2025-12-17')])
  })

  it('never touches anything but exact trace files, however old they look', () => {
    const others = [
      'turns.jsonl',
      'meetings.jsonl',
      'config.json',
      'config.json.bak',
      'trace-2020-01-01.jsonl.bak',
      'trace-2020-01-01.txt',
      'old-trace-2020-01-01.jsonl',
      'trace-2020-1-1.jsonl',
      'trace-2020-02-30.jsonl',
      'e2e-report.json'
    ]
    expect(oldTraceFiles(others, today)).toEqual([])
    expect(oldTraceFiles([...others, trace('2020-01-01')], today)).toEqual([trace('2020-01-01')])
  })

  it('deletes nothing while a trace file is dated after today (the clock looks set back)', () => {
    expect(oldTraceFiles([trace('2026-10-01'), trace('2026-12-02')], today)).toEqual([])
    // A flat CMOS battery: the clock says 2019, the files are from 2026.
    expect(oldTraceFiles([trace('2026-11-17'), trace('2026-12-01')], '2019-01-01')).toEqual([])
  })

  it('deletes nothing when today is not a date', () => {
    expect(oldTraceFiles([trace('2020-01-01')], '')).toEqual([])
    expect(oldTraceFiles([trace('2020-01-01')], '2026-12-1')).toEqual([])
  })
})
