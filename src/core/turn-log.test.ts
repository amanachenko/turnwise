import { describe, expect, it } from 'vitest'
import { DEFAULT_TURN_RULES, type TurnRecord } from './turn-machine'
import { isoLocal, turnLogEntry, type TurnContext } from './turn-log'

const WALL = Date.UTC(2026, 10, 16, 15, 0, 0) // 2026-11-16 15:00:00 UTC

const ctx: TurnContext = {
  presetId: 'coach',
  zones: { green: 20, amber: 20, red: 20 },
  rules: { ...DEFAULT_TURN_RULES },
  app: 'teams',
  clock: { mono: 1000, wallMs: WALL }
}

const record = (over: Partial<TurnRecord> = {}): TurnRecord => ({
  start: 900,
  end: 975.123456,
  durationS: 75.123456,
  speakingS: 61.987654,
  pauses: 4,
  longestPauseS: 1.8333,
  suppressedS: 0.4444,
  endedBy: 'silence',
  short: false,
  ...over
})

describe('isoLocal', () => {
  it('writes local time with the offset', () => {
    expect(isoLocal(WALL, 60)).toBe('2026-11-16T16:00:00.000+01:00')
    expect(isoLocal(WALL + 5, -330)).toBe('2026-11-16T09:30:00.005-05:30')
    expect(isoLocal(WALL, 0)).toBe('2026-11-16T15:00:00.000+00:00')
  })

  it('defaults to this machine’s offset and stays the same instant', () => {
    expect(Date.parse(isoLocal(WALL))).toBe(WALL)
  })
})

describe('turnLogEntry', () => {
  it('dates the turn from the monotonic clock and rounds seconds', () => {
    const e = turnLogEntry(record(), ctx, 60)
    expect(e).toEqual({
      v: 2,
      start: '2026-11-16T15:58:20.000+01:00',
      end: '2026-11-16T15:59:35.123+01:00',
      durationS: 75.12,
      speakingS: 61.99,
      pauses: 4,
      longestPauseS: 1.83,
      peakZone: 'red',
      overtimeS: 15.12,
      startedBy: 'voice',
      endedBy: 'silence',
      suppressedS: 0.44,
      short: false,
      app: 'teams',
      preset: 'coach',
      zones: { green: 20, amber: 20, red: 20 },
      rules: DEFAULT_TURN_RULES
    })
  })

  it('peak zone and overtime follow the duration', () => {
    expect(turnLogEntry(record({ durationS: 12 }), ctx)).toMatchObject({ peakZone: 'green', overtimeS: 0 })
    expect(turnLogEntry(record({ durationS: 40 }), ctx)).toMatchObject({ peakZone: 'amber', overtimeS: 0 })
    expect(turnLogEntry(record({ durationS: 0 }), ctx)).toMatchObject({ peakZone: 'green' })
  })

  it('copies the context', () => {
    const e = turnLogEntry(record({}), ctx)
    expect(e.zones).not.toBe(ctx.zones)
    expect(e.rules).not.toBe(ctx.rules)
  })
})
