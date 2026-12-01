// Turns per-frame voice-detection results for the mic and the system loopback into the turn machine's voice
// frames, applying the echo guard. Pure: speech probabilities in, flags out; never audio.
//
// Both streams come from one AudioContext, so their times share a clock, but each is cut into frames on its
// own (at a different phase) and the two arrive interleaved. A mic frame goes out once the loopback has caught
// up with it (plus the gate's look-ahead), or after maxWaitS if the loopback stalls.
//
// Echo guard (DESIGN.md, "The audio path"):
//   'aec'  – the mic was opened with system-wide echo cancellation, which removes what the speakers play and
//            keeps my voice during double talk. On loud passages a faint rest of the far end gets through, and
//            voice detection may call it speech: in real meetings that started about one turn in nine, at
//            −41 to −64 dBFS against a voice at ~−22. So while the far end talks (or just did), mic speech
//            counts only if the mic was at least echoBelowDb loud (its loudest frame in the last levelWindowS).
//            Replayed on a voice trace, nearly all of those echo turns go and no real turn is split.
//   'gate' – fallback: mic speech doesn't count while the far end talks (from leadS before to hangoverS after).
//            Removes the echo, but also most of my speech while we talk at once.
//   'none' – headsets, or no loopback to gate with.

import type { VoiceFrame } from './turn-machine'

export const ECHO_GUARDS = ['auto', 'gate', 'off'] as const
/** The setting. */
export type EchoGuard = (typeof ECHO_GUARDS)[number]
/** What is in effect. */
export type GuardMethod = 'aec' | 'gate' | 'none'

/** `micEchoCancellation` is what the mic track reports in getSettings().echoCancellation. */
export function guardMethod(guard: EchoGuard, micEchoCancellation: unknown, loopback: boolean): GuardMethod {
  if (guard === 'off') return 'none'
  if (guard === 'auto' && micEchoCancellation === 'all') return 'aec'
  return loopback ? 'gate' : 'none'
}

export interface VoiceParams {
  /** Mic speech starts at p >= threshold and continues while p >= negThreshold. */
  threshold: number
  negThreshold: number
  /** The same for the far end (loopback). */
  farThreshold: number
  farNegThreshold: number
  /** Gate: mic frames this long after far-end speech still don't count (echo tail, device latency). */
  hangoverS: number
  /** Gate: nor do mic frames this long before far-end speech is detected (the far VAD's onset delay). */
  leadS: number
  /** Echo cancellation: while the far end talks, mic speech quieter than this (dBFS) is echo. -100: off. */
  echoBelowDb: number
  /** ... and for this long after the far end stops (the echo's tail). */
  echoHoldS: number
  /** The mic's level is its loudest frame in this window (single frames dip inside words). */
  levelWindowS: number
  /** 512 samples at 16 kHz. */
  frameS: number
  /** The longest a mic frame waits for the loopback to catch up. */
  maxWaitS: number
}

export const DEFAULT_ECHO_BELOW_DB = -40

/** Defaults from echo tests and real meetings; `threshold` is the sensitivity setting
 *  (audio.vadThreshold), `echoBelowDb` is audio.echoBelowDb. */
export function voiceParams(threshold = 0.5, echoBelowDb = DEFAULT_ECHO_BELOW_DB): VoiceParams {
  return {
    threshold,
    negThreshold: Math.max(0.05, threshold - 0.15),
    farThreshold: 0.5,
    farNegThreshold: 0.35,
    hangoverS: 0.4,
    leadS: 0.1,
    echoBelowDb,
    echoHoldS: 0.3,
    levelWindowS: 0.2,
    frameS: 0.032,
    maxWaitS: 0.5
  }
}

/** The latest values, for a level meter. */
export interface VoiceLevel {
  me: number
  far: number
  meSpeech: boolean
  farSpeech: boolean
  /** The last mic frame out was speech the echo guard discarded. */
  suppressed: boolean
}

interface MicFrame {
  t: number
  speech: boolean
  /** Speech probability (mic frames only). */
  p?: number
  /** The mic's loudest frame in the level window up to this one (dBFS); null if levels aren't known. */
  loudDb?: number | null
}

export class VoiceMixer {
  private queue: MicFrame[] = []
  private farFrames: MicFrame[] = []
  private recentDb: { t: number; db: number }[] = []
  private meOn = false
  private farOn = false
  private meLatest = -Infinity
  private farLatest = -Infinity
  readonly level: VoiceLevel = { me: 0, far: 0, meSpeech: false, farSpeech: false, suppressed: false }

  constructor(
    private params: VoiceParams,
    private method: GuardMethod,
    /** A loopback stream is running; without one, mic frames go out at once and the far end is silent. */
    private hasFar: boolean
  ) {}

  get guard(): GuardMethod {
    return this.method
  }

  /** New settings; frames already heard are kept. Returns frames this releases. */
  configure(params: VoiceParams, method: GuardMethod, hasFar: boolean): VoiceFrame[] {
    this.params = params
    this.method = method
    this.hasFar = hasFar
    return this.release()
  }

  /** A mic frame: its speech probability and, if known, its level in dBFS. */
  me(t: number, p: number, db: number | null = null): VoiceFrame[] {
    const { threshold, negThreshold, levelWindowS } = this.params
    this.meOn = this.meOn ? p >= negThreshold : p >= threshold
    let loudDb: number | null = null
    if (db !== null) {
      this.recentDb.push({ t, db })
      while (this.recentDb[0]!.t <= t - levelWindowS) this.recentDb.shift()
      loudDb = Math.max(...this.recentDb.map((x) => x.db))
    }
    this.queue.push({ t, speech: this.meOn, p, loudDb })
    this.meLatest = Math.max(this.meLatest, t)
    this.level.me = p
    this.level.meSpeech = this.meOn
    return this.release()
  }

  far(t: number, p: number): VoiceFrame[] {
    const { farThreshold, farNegThreshold, hangoverS, maxWaitS } = this.params
    this.farOn = this.farOn ? p >= farNegThreshold : p >= farThreshold
    this.farFrames.push({ t, speech: this.farOn })
    this.farLatest = Math.max(this.farLatest, t)
    const keepFrom = this.farLatest - hangoverS - maxWaitS - 1
    while (this.farFrames.length > 0 && this.farFrames[0]!.t < keepFrom) this.farFrames.shift()
    this.level.far = p
    this.level.farSpeech = this.farOn
    return this.release()
  }

  private release(): VoiceFrame[] {
    const lookAhead = this.method === 'gate' ? this.params.leadS : 0
    const out: VoiceFrame[] = []
    while (this.queue.length > 0) {
      const f = this.queue[0]!
      const ready = !this.hasFar || f.t + lookAhead <= this.farLatest || this.meLatest - f.t >= this.params.maxWaitS
      if (!ready) break
      this.queue.shift()
      out.push(this.frame(f))
    }
    return out
  }

  private frame(f: MicFrame): VoiceFrame {
    const { frameS, hangoverS, leadS, echoBelowDb, echoHoldS } = this.params
    let far = false
    let nearest = frameS
    let gated = false
    // Echo cancellation: too quiet for my voice while the far end talks.
    const faint = this.method === 'aec' && f.loudDb != null && f.loudDb < echoBelowDb
    for (const x of this.farFrames) {
      const d = Math.abs(x.t - f.t)
      if (d <= nearest) {
        nearest = d
        far = x.speech
      }
      if (this.method === 'gate' && x.speech && x.t >= f.t - hangoverS && x.t <= f.t + leadS) gated = true
      if (faint && x.speech && x.t >= f.t - echoHoldS && x.t <= f.t + frameS) gated = true
    }
    if (!this.hasFar) far = gated = false
    const suppressed = f.speech && gated
    this.level.suppressed = suppressed
    return { t: f.t, dt: frameS, me: f.speech && !gated, far, suppressed, p: f.p }
  }
}

/**
 * Maps times on another monotonic clock (the audio clock) onto ours. Samples arrive some varying time after
 * they're stamped, so the offset is the smallest (local − source) seen recently: the arrival with the least
 * delay. Only recently, because the two clocks drift apart slowly. Call reset() when the source clock starts
 * over (a new audio window).
 */
export class ClockMap {
  private buckets: { at: number; min: number }[] = []

  constructor(
    private readonly windowS = 10,
    private readonly bucketS = 1,
    /** A delay this much above the offset can't be jitter: the source clock jumped back. Start over. */
    private readonly jumpS = 5
  ) {}

  observe(source: number, local: number): void {
    const d = local - source
    const current = this.offset
    if (current !== null && d - current > this.jumpS) this.buckets = []
    const last = this.buckets[this.buckets.length - 1]
    if (last && local - last.at < this.bucketS) last.min = Math.min(last.min, d)
    else this.buckets.push({ at: local, min: d })
    while (this.buckets.length > 1 && local - this.buckets[0]!.at > this.windowS) this.buckets.shift()
  }

  get offset(): number | null {
    if (this.buckets.length === 0) return null
    let min = Infinity
    for (const b of this.buckets) min = Math.min(min, b.min)
    return min
  }

  toLocal(source: number): number {
    return source + (this.offset ?? 0)
  }

  reset(): void {
    this.buckets = []
  }
}
