import { describe, expect, it } from 'vitest'
import { DEFAULT_TURN_RULES, TurnMachine, type TurnEvent, type TurnRecord, type VoiceFrame } from './turn-machine'

const FRAME = 0.032

/** Drives a TurnMachine with 32 ms VAD frames, the way the audio window will. */
class Sim {
  readonly m: TurnMachine
  private k = 0
  readonly log: { t: number; e: TurnEvent }[] = []

  constructor(listening = true) {
    this.m = new TurnMachine(DEFAULT_TURN_RULES, listening)
  }

  get t(): number {
    return this.k * FRAME
  }

  private push(events: TurnEvent[]): this {
    for (const e of events) this.log.push({ t: this.t, e })
    return this
  }

  frames(seconds: number, flags: Omit<VoiceFrame, 't' | 'dt'>): this {
    const n = Math.round(seconds / FRAME)
    for (let i = 0; i < n; i++) {
      this.k++
      this.push(this.m.voice({ t: this.t, dt: FRAME, ...flags }))
    }
    return this
  }

  me(s: number): this {
    return this.frames(s, { me: true, far: false })
  }
  silence(s: number): this {
    return this.frames(s, { me: false, far: false })
  }
  far(s: number): this {
    return this.frames(s, { me: false, far: true })
  }
  both(s: number): this {
    return this.frames(s, { me: true, far: true })
  }
  call(fn: (m: TurnMachine, t: number) => TurnEvent[]): this {
    return this.push(fn(this.m, this.t))
  }
  view() {
    return this.m.view(this.t)
  }
  starts() {
    return this.log.flatMap(({ t, e }) => (e.type === 'start' ? [{ ...e, emittedAt: t }] : []))
  }
  ends(): (TurnRecord & { emittedAt: number })[] {
    return this.log.flatMap(({ t, e }) => (e.type === 'end' ? [{ ...e.record, emittedAt: t }] : []))
  }
  only(): TurnRecord & { emittedAt: number } {
    const ends = this.ends()
    expect(ends).toHaveLength(1)
    return ends[0]!
  }
}

const near = (actual: number | null, expected: number, tol = 0.07) => {
  expect(actual).not.toBeNull()
  expect(Math.abs(actual! - expected)).toBeLessThanOrEqual(tol)
}

describe('starting a turn by voice', () => {
  it('ignores speech shorter than 0.7 s (pending, then idle, nothing logged)', () => {
    const s = new Sim().silence(1).me(0.5)
    expect(s.view().phase).toBe('pending')
    s.silence(3)
    expect(s.view().phase).toBe('idle')
    expect(s.log).toEqual([])
  })

  it('starts after 0.7 s of speech, backfilled to where the speech began', () => {
    const s = new Sim().silence(1).me(0.8)
    const [start] = s.starts()
    expect(s.starts()).toHaveLength(1)
    near(start!.at, 1)
    near(start!.emittedAt, 1.7)
    expect(s.view().phase).toBe('talking')
    near(s.view().barS, 0.8)
  })

  it('bridges dips shorter than gapS while counting toward the start', () => {
    const s = new Sim().me(0.4).silence(0.2).me(0.4)
    expect(s.starts()).toHaveLength(1)
    near(s.starts()[0]!.at, 0)
  })

  it('a dip longer than gapS restarts the count', () => {
    const s = new Sim().me(0.5).silence(0.5).me(0.5)
    expect(s.starts()).toHaveLength(0)
    expect(s.view().phase).toBe('pending')
  })

  it('needs one confident frame: unsure speech (echo rest, room noise) stays pending and starts nothing', () => {
    const s = new Sim().silence(1).frames(3, { me: true, far: false, p: 0.85 })
    expect(s.starts()).toHaveLength(0)
    expect(s.view().phase).toBe('pending')
    s.silence(3)
    expect(s.log).toEqual([])
  })

  it('starts at the first confident frame, still backfilled to where the speech began', () => {
    const s = new Sim().silence(1).frames(1, { me: true, far: false, p: 0.9 }).frames(0.1, { me: true, far: false, p: 0.99 })
    expect(s.starts()).toHaveLength(1)
    near(s.starts()[0]!.at, 1)
    near(s.starts()[0]!.emittedAt, 2, 0.04) // the first confident frame
  })

  it('a confident frame early in the run counts once there is enough speech', () => {
    const s = new Sim().frames(0.1, { me: true, far: false, p: 0.99 }).frames(0.8, { me: true, far: false, p: 0.7 })
    expect(s.starts()).toHaveLength(1)
    near(s.starts()[0]!.emittedAt, 0.7)
  })

  it('startConfidence 0 turns the check off', () => {
    const s = new Sim()
    s.m.setRules({ ...DEFAULT_TURN_RULES, startConfidence: 0 })
    s.frames(1, { me: true, far: false, p: 0.6 })
    expect(s.starts()).toHaveLength(1)
  })
})

describe('pauses and the silence ending', () => {
  it('keeps pauses up to 2.5 s inside the turn while the bar keeps moving', () => {
    const s = new Sim().silence(1).me(5).silence(1)
    expect(s.view().phase).toBe('grace')
    near(s.view().barS, 6)
    s.silence(1).me(3).silence(3)
    const r = s.only()
    near(r.start, 1)
    near(r.end, 11)
    near(r.durationS, 10)
    near(r.speakingS, 8)
    expect(r.pauses).toBe(1)
    near(r.longestPauseS, 2)
    expect(r.endedBy).toBe('silence')
    expect(r.short).toBe(false)
    near(r.emittedAt, 13.5)
  })

  it('splits turns at a pause of 2.5 s or more', () => {
    const s = new Sim().me(3).silence(3).me(3).silence(3)
    expect(s.ends().map((r) => r.endedBy)).toEqual(['silence', 'silence'])
    expect(s.starts()).toHaveLength(2)
  })

  it("doesn't let short blips (a cough, a click) extend the turn", () => {
    const s = new Sim().me(4)
    for (let i = 0; i < 3; i++) s.silence(0.5).me(0.064)
    s.silence(3)
    const r = s.only()
    near(r.end, 4)
    near(r.emittedAt, 6.5)
    expect(r.pauses).toBe(0)
  })

  it('flags turns under 3 s as short', () => {
    const s = new Sim().me(1.5).silence(3).me(4).silence(3)
    expect(s.ends().map((r) => r.short)).toEqual([true, false])
  })

  it('ends the turn on a tick when no frames arrive', () => {
    const s = new Sim().me(3)
    const events = s.m.tick(s.t + 2.6)
    expect(events).toEqual([expect.objectContaining({ type: 'end', record: expect.objectContaining({ endedBy: 'silence' }) })])
  })
})

describe('far-end takeover', () => {
  it('ends the turn once the far end talks 1.5 s while I am silent', () => {
    const s = new Sim().me(5).far(2)
    const r = s.only()
    expect(r.endedBy).toBe('takeover')
    near(r.end, 5)
    near(r.emittedAt, 6.5)
  })

  it('a short backchannel during my pause does not end the turn', () => {
    const s = new Sim().me(3).far(1).me(3).silence(3)
    const r = s.only()
    expect(r.endedBy).toBe('silence')
    expect(r.pauses).toBe(1)
  })

  it('backchannels in separate pauses do not add up to a takeover', () => {
    const s = new Sim().me(3).far(1).me(2).far(1).silence(3)
    const r = s.only()
    expect(r.endedBy).toBe('silence')
    expect(r.pauses).toBe(1)
  })

  it('far-end speech while I keep talking (double talk) does not end my turn', () => {
    const s = new Sim().me(2).both(4).far(0.2).both(2).silence(3)
    const r = s.only()
    expect(r.endedBy).toBe('silence')
    near(r.durationS, 8.2)
    expect(r.pauses).toBe(0)
  })

  it('counts speech the echo guard suppressed', () => {
    const s = new Sim().me(3).frames(1, { me: false, far: true, suppressed: true }).me(2).silence(3)
    near(s.only().suppressedS, 1)
  })
})

describe('hold and drain', () => {
  it('holds the turn length, drains, then goes idle', () => {
    const s = new Sim().me(5).silence(2.6)
    const r = s.only()
    const at = r.emittedAt
    expect(s.m.view(at + 1)).toMatchObject({ phase: 'holding' })
    near(s.m.view(at + 1).barS, 5)
    const draining = s.m.view(at + 3.5)
    expect(draining.phase).toBe('draining')
    near(draining.barS, 2.5, 0.1)
    expect(s.m.view(at + 4.1)).toMatchObject({ phase: 'idle', barS: 0 })
  })

  it('speech during the hold is pending; once confirmed it replaces the hold with a new turn', () => {
    const s = new Sim().me(3).silence(2.6).me(0.3)
    expect(s.view()).toMatchObject({ phase: 'holding', pending: true })
    s.me(0.5)
    expect(s.starts()).toHaveLength(2)
    expect(s.view().phase).toBe('talking')
    near(s.view().barS, 0.8)
  })
})

describe('listening on and off', () => {
  it('not listening: voice is ignored', () => {
    const s = new Sim(false).me(3).silence(3)
    expect(s.log).toEqual([])
    expect(s.view()).toMatchObject({ phase: 'idle', listening: false, pending: false })
  })

  it('listening stopping mid-turn ends it at once (listen-off), at my last speech if I was silent; the bar holds', () => {
    const s = new Sim().silence(1).me(4).silence(1).call((m, t) => m.setListening(t, false))
    const r = s.only()
    expect(r.endedBy).toBe('listen-off')
    near(r.end, 5)
    near(r.durationS, 4)
    expect(s.view()).toMatchObject({ phase: 'holding', listening: false })
    s.me(3)
    expect(s.starts()).toHaveLength(1)
  })

  it('listening stopping while I talk ends the turn now', () => {
    const s = new Sim().me(4).call((m, t) => m.setListening(t, false))
    near(s.only().end, 4)
  })

  it('listening again: voice starts turns again', () => {
    const s = new Sim(false).me(2).call((m, t) => m.setListening(t, true)).me(1).silence(3)
    near(s.only().durationS, 1)
  })
})

describe('stop', () => {
  it('stop (meeting ended) ends the turn and lets it hold', () => {
    const s = new Sim().me(5).call((m, t) => m.stop(t, 'meeting-ended'))
    expect(s.only().endedBy).toBe('meeting-ended')
    expect(s.view().phase).toBe('holding')
  })

  it('stop with no turn running does nothing', () => {
    const s = new Sim().silence(2).call((m, t) => m.stop(t))
    expect(s.log).toEqual([])
  })
})
