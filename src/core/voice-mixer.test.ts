import { describe, expect, it } from 'vitest'
import { TurnMachine, type TurnEvent, type VoiceFrame } from './turn-machine'
import { ClockMap, guardMethod, VoiceMixer, voiceParams } from './voice-mixer'

const F = 0.032
const P = voiceParams()

/** Mic and loopback frames interleaved the way they arrive: mic at k·F, loopback 10 ms later. */
function feed(mixer: VoiceMixer, seconds: number, me: (t: number) => number, far: ((t: number) => number) | null): VoiceFrame[] {
  const out: VoiceFrame[] = []
  for (let k = 1; k * F <= seconds + 1e-9; k++) {
    const t = k * F
    out.push(...mixer.me(t, me(t)))
    if (far) out.push(...mixer.far(t + 0.01, far(t + 0.01)))
  }
  return out
}

/** Like feed, with the mic's level in dBFS. */
function feedDb(mixer: VoiceMixer, seconds: number, me: (t: number) => number, db: (t: number) => number, far: (t: number) => number): VoiceFrame[] {
  const out: VoiceFrame[] = []
  for (let k = 1; k * F <= seconds + 1e-9; k++) {
    const t = k * F
    out.push(...mixer.me(t, me(t), db(t)))
    out.push(...mixer.far(t + 0.01, far(t + 0.01)))
  }
  return out
}

const between = (a: number, b: number, p = 0.9) => (t: number) => (t > a && t <= b ? p : 0.02)
const sum = (frames: VoiceFrame[], key: 'me' | 'far' | 'suppressed'): number => frames.filter((f) => f[key]).length * F

describe('guardMethod', () => {
  it('prefers system-wide echo cancellation, then the gate', () => {
    expect(guardMethod('auto', 'all', true)).toBe('aec')
    expect(guardMethod('auto', true, true)).toBe('gate')
    expect(guardMethod('auto', false, false)).toBe('none')
    expect(guardMethod('gate', 'all', true)).toBe('gate')
    expect(guardMethod('gate', 'all', false)).toBe('none')
    expect(guardMethod('off', 'all', true)).toBe('none')
  })
})

describe('VoiceMixer', () => {
  it('without a loopback, mic frames go out at once with hysteresis', () => {
    const m = new VoiceMixer(P, 'aec', false)
    expect(m.me(0.032, 0.6)).toEqual([{ t: 0.032, dt: F, me: true, far: false, suppressed: false, p: 0.6 }])
    expect(m.me(0.064, 0.4)[0]!.me).toBe(true) // stays on above 0.35
    expect(m.me(0.096, 0.3)[0]!.me).toBe(false)
    expect(m.me(0.128, 0.4)[0]!.me).toBe(false) // needs 0.5 to start again
    expect(m.level).toMatchObject({ me: 0.4, meSpeech: false })
  })

  it('a mic frame waits until the loopback has caught up, and takes the nearest far frame', () => {
    const m = new VoiceMixer(P, 'aec', true)
    expect(m.me(1.0, 0.9)).toEqual([])
    expect(m.me(1.032, 0.9)).toEqual([])
    const out = m.far(1.04, 0.9)
    expect(out.map((f) => f.t)).toEqual([1.0, 1.032])
    expect(out.map((f) => f.far)).toEqual([false, true]) // 1.0 is more than a frame from 1.04
    expect(out.every((f) => f.me && !f.suppressed)).toBe(true)
  })

  it('goes on without the loopback if it stalls', () => {
    const m = new VoiceMixer(P, 'aec', true)
    const out: VoiceFrame[] = []
    for (let k = 1; k <= 20; k++) out.push(...m.me(k * F, 0.9))
    // The first frames leave once they're maxWaitS old.
    expect(out.length).toBe(Math.floor(20 - P.maxWaitS / F))
    expect(out[0]!.t).toBeCloseTo(F)
  })

  it('aec: my speech counts even while the far end talks', () => {
    const m = new VoiceMixer(P, 'aec', true)
    const frames = feed(m, 6, between(1, 4), between(2, 5))
    expect(sum(frames, 'me')).toBeCloseTo(3, 1)
    expect(sum(frames, 'suppressed')).toBe(0)
    expect(sum(frames, 'far')).toBeCloseTo(3, 1)
  })

  it('gate: mic speech while the far end talks is suppressed, with lead and hangover', () => {
    const m = new VoiceMixer(P, 'gate', true)
    // Echo: the mic hears the far end one frame later. Nothing of it may count.
    const echo = feed(m, 6, between(2.03, 5.03), between(2, 5))
    expect(sum(echo, 'me')).toBe(0)
    expect(sum(echo, 'suppressed')).toBeCloseTo(3, 1)

    // My speech 1–3 s, far end 2–5 s: counted only before the far end starts (minus the lead).
    const m2 = new VoiceMixer(P, 'gate', true)
    const talk = feed(m2, 6, between(1, 3), between(2, 5))
    expect(sum(talk, 'me')).toBeCloseTo(1 - P.leadS, 1)
    const counted = talk.filter((f) => f.me)
    expect(counted[counted.length - 1]!.t).toBeLessThanOrEqual(2 - P.leadS + 0.02)

    // Speech starting right after the far end stops is suppressed for the hangover only.
    const m3 = new VoiceMixer(P, 'gate', true)
    const after = feed(m3, 6, between(3, 5), between(1, 3))
    expect(sum(after, 'suppressed')).toBeCloseTo(P.hangoverS, 1)
    expect(sum(after, 'me')).toBeCloseTo(2 - P.hangoverS, 1)
  })

  it('aec: faint mic speech while the far end talks is echo; loud speech, or faint speech alone, counts', () => {
    // Echo: the far end 2–5 s, the mic hears it faintly (−50 dBFS).
    const level = (db: number) => (_t: number) => db
    const echo = feedDb(new VoiceMixer(P, 'aec', true), 6, between(2.03, 5.03), level(-50), between(2, 5))
    expect(sum(echo, 'me')).toBe(0)
    expect(sum(echo, 'suppressed')).toBeCloseTo(3, 1)

    // My voice at −25 dBFS over the far end counts in full.
    const loud = feedDb(new VoiceMixer(P, 'aec', true), 6, between(1, 4), level(-25), between(2, 5))
    expect(sum(loud, 'me')).toBeCloseTo(3, 1)
    expect(sum(loud, 'suppressed')).toBe(0)

    // Faint speech with the far end silent counts (a quiet room, a soft voice).
    const alone = feedDb(new VoiceMixer(P, 'aec', true), 6, between(1, 4), level(-50), between(5, 6))
    expect(sum(alone, 'me')).toBeCloseTo(3, 1)

    // The far end's tail: faint speech is echo for echoHoldS after it stops, then counts again.
    const tail = feedDb(new VoiceMixer(P, 'aec', true), 6, between(2, 4), level(-50), between(1, 3))
    expect(sum(tail, 'suppressed')).toBeCloseTo(1 + P.echoHoldS, 1)
    expect(sum(tail, 'me')).toBeCloseTo(1 - P.echoHoldS, 1)

    // Off at -100, and only with echo cancellation.
    const off = feedDb(new VoiceMixer(voiceParams(0.5, -100), 'aec', true), 6, between(2.03, 5.03), level(-50), between(2, 5))
    expect(sum(off, 'me')).toBeCloseTo(3, 1)
    const none = feedDb(new VoiceMixer(P, 'none', true), 6, between(2.03, 5.03), level(-50), between(2, 5))
    expect(sum(none, 'me')).toBeCloseTo(3, 1)
  })

  it('aec: the level is the loudest frame of the last 0.2 s, so dips inside words still count', () => {
    // My voice over the far end, every third frame dipping to −55 dBFS.
    let k = 0
    const dips = (_t: number): number => (k++ % 3 === 2 ? -55 : -25)
    const frames = feedDb(new VoiceMixer(P, 'aec', true), 6, between(1, 4), dips, between(1, 5))
    expect(sum(frames, 'suppressed')).toBe(0)
    expect(sum(frames, 'me')).toBeCloseTo(3, 1)
  })

  it('gate mode holds mic frames for the look-ahead', () => {
    const m = new VoiceMixer(P, 'gate', true)
    expect(m.me(1.0, 0.9)).toEqual([])
    expect(m.far(1.05, 0.02)).toEqual([])
    expect(m.far(1.1, 0.02)).toHaveLength(1)
  })

  it('switching to no loopback releases what was waiting', () => {
    const m = new VoiceMixer(P, 'gate', true)
    m.me(1.0, 0.9)
    m.me(1.032, 0.9)
    expect(m.configure(P, 'none', false)).toHaveLength(2)
  })
})

describe('VoiceMixer into the turn machine', () => {
  const run = (method: 'aec' | 'gate', me: (t: number) => number, far: (t: number) => number): TurnEvent[] => {
    const mixer = new VoiceMixer(P, method, true)
    const machine = new TurnMachine()
    const events: TurnEvent[] = []
    for (const f of feed(mixer, 12, me, far)) events.push(...machine.voice(f))
    events.push(...machine.tick(20))
    return events
  }

  it('gate: speaker echo starts no turn', () => {
    expect(run('gate', between(2.03, 8.03), between(2, 8))).toEqual([])
  })

  it('aec: faint echo of the far end starts no turn', () => {
    const mixer = new VoiceMixer(P, 'aec', true)
    const machine = new TurnMachine()
    const events: TurnEvent[] = []
    for (const f of feedDb(mixer, 12, between(2.03, 8.03), () => -48, between(2, 8))) events.push(...machine.voice(f))
    events.push(...machine.tick(20))
    expect(events).toEqual([])
  })

  it('aec: echo or noise loud enough to pass the level rule, but never confident, starts no turn', () => {
    // Seen in use: the mic's gain had crept up; the far end's rest came through at about −35 dBFS, p 0.6–0.9.
    const mixer = new VoiceMixer(P, 'aec', true)
    const machine = new TurnMachine()
    const events: TurnEvent[] = []
    for (const f of feedDb(mixer, 12, between(2.03, 8.03, 0.85), () => -35, between(2, 8))) events.push(...machine.voice(f))
    events.push(...machine.tick(20))
    expect(events).toEqual([])
  })

  it('aec: talking over the far end keeps my turn; once I stop, the far end takes over', () => {
    const events = run('aec', between(1, 6, 1), between(3, 10))
    const ends = events.filter((e) => e.type === 'end')
    expect(ends).toHaveLength(1)
    const end = ends[0]!
    if (end.type !== 'end') throw new Error('unreachable')
    expect(end.record.durationS).toBeCloseTo(5, 1)
    expect(end.record.endedBy).toBe('takeover') // far end kept talking 1.5 s after I stopped
  })
})

describe('ClockMap', () => {
  it('uses the least-delayed arrival as the offset', () => {
    const c = new ClockMap()
    expect(c.offset).toBeNull()
    c.observe(10, 110.05)
    c.observe(10.032, 110.04)
    c.observe(10.064, 110.2)
    expect(c.offset).toBeCloseTo(100.008)
    expect(c.toLocal(11)).toBeCloseTo(111.008)
  })

  it('forgets old arrivals, so slow drift is followed', () => {
    const c = new ClockMap(10, 1)
    c.observe(0, 100) // offset 100
    for (let t = 1; t <= 20; t++) c.observe(t, 100.5 + t) // offset now 100.5
    expect(c.offset).toBeCloseTo(100.5)
  })

  it('starts over when the source clock jumps back', () => {
    const c = new ClockMap()
    c.observe(500, 600)
    c.observe(0.1, 601)
    expect(c.offset).toBeCloseTo(600.9)
    c.reset()
    expect(c.offset).toBeNull()
  })
})
