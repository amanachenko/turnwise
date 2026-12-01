// Turn state machine: decides when a talking turn starts and ends, and what the bar shows. Pure: the caller
// feeds it time-stamped speech flags (VAD output, already echo-guarded) and ticks. It never reads a clock, so
// all times are seconds on the caller's monotonic clock.
//
// Phases: idle → pending → talking ⇄ grace → holding → draining → idle
//   pending  – speech heard, but less than startAfterS of it, or none of it confident yet (startConfidence).
//              Once there's enough, the turn starts and is backfilled to where that speech began. Too little
//              speech → back to idle, nothing logged.
//   talking  – I spoke within the last gapS seconds (gaps that short are dips between words).
//   grace    – I'm silent, but for less than maxPauseS. The bar keeps moving.
//   holding  – the turn ended; the bar shows its length for holdS.
//   draining – the bar empties over drainS.
//
// A turn ends after maxPauseS of silence, or early when the far end talks takeoverS while I'm silent
// (someone else took the floor). Far-end speech while I keep talking doesn't end my turn.
//
// Turns come from voice alone, and only while listening.
// (Until 0.3.2 there were three modes: Hybrid, Auto (voice only) and Manual (a shortcut only). Until 0.3.4 a
// global shortcut could still start, restart or stop a turn, and the tray menu could reset one or pause for
// 15 minutes. In real meetings every turn came from voice, and none of those was used.)

export type Phase = 'idle' | 'pending' | 'talking' | 'grace' | 'holding' | 'draining'
/** 'listen-off': listening stopped (turned off in the tray, or the microphone failed) during a turn. */
export type EndCause = 'silence' | 'takeover' | 'meeting-ended' | 'listen-off'

export interface TurnRules {
  /** Speech needed before a turn starts. It's backfilled into the turn. */
  startAfterS: number
  /**
   * ... and one of its frames must have had at least this speech probability (0: off). My voice reaches ~1.0
   * in its first words. What leaks past echo cancellation, or room noise, mostly scores 0.5–0.9: when the
   * mic's automatic gain had crept up during a long silence, that started short false turns. Replayed on voice
   * traces from real meetings, 0.98 drops 20 of 24 doubtful turns; over several hundred real turns it drops none,
   * and a few start 0.1–1.1 s later.
   */
  startConfidence: number
  /** Gaps in speech up to this long don't break a run of speech (VAD dips between words). */
  gapS: number
  /** Speech needed to resume a turn after a pause. Shorter blips (a cough, a click) don't extend it. */
  resumeS: number
  /** Silence that ends a turn. Shorter pauses are part of it. */
  maxPauseS: number
  /** Far-end speech since I went silent that ends the turn early. */
  takeoverS: number
  /** How long the bar holds the finished turn. */
  holdS: number
  /** How long the bar takes to empty after holding. */
  drainS: number
  /** Turns shorter than this are flagged `short` in the log. */
  shortTurnS: number
}

export const DEFAULT_TURN_RULES: Readonly<TurnRules> = {
  startAfterS: 0.7,
  startConfidence: 0.98,
  gapS: 0.3,
  resumeS: 0.2,
  maxPauseS: 2.5,
  takeoverS: 1.5,
  holdS: 3,
  drainS: 1,
  shortTurnS: 3
}

export interface VoiceFrame {
  /** End of the frame. */
  t: number
  /** Frame length (512 samples at 16 kHz = 0.032 s). */
  dt: number
  /** I'm speaking, after the echo guard. */
  me: boolean
  /** The far end is speaking (loopback VAD). */
  far: boolean
  /** My mic heard speech that the echo guard discarded. */
  suppressed?: boolean
  /** The mic's speech probability (omitted: certain). */
  p?: number
}

export interface TurnRecord {
  start: number
  /** My last speech (or now, if I was still talking when the turn was ended from outside). */
  end: number
  durationS: number
  /** Speech within the turn. */
  speakingS: number
  /** Pauses longer than gapS between bits of speech. */
  pauses: number
  longestPauseS: number
  /** Speech the echo guard discarded during the turn. */
  suppressedS: number
  endedBy: EndCause
  short: boolean
}

export type TurnEvent = { type: 'start'; at: number } | { type: 'end'; record: TurnRecord }

export interface TurnView {
  phase: Phase
  /** Seconds the bar shows. */
  barS: number
  /** Voice drives turns (see setListening). */
  listening: boolean
  /** Speech heard that may start a turn. Also true while a finished turn is still holding. */
  pending: boolean
}

interface Run {
  start: number
  lastTrue: number
  speech: number
  /** One of its frames was confident enough to start a turn (startConfidence). */
  sure: boolean
  /** Long enough to start or resume the turn; its later frames count as the turn's speech. */
  confirmed: boolean
}

interface Turn {
  start: number
  lastSpeech: number
  speakingS: number
  pauses: number
  longestPauseS: number
  suppressedS: number
  farSinceSilence: number
}

interface Afterglow {
  valueS: number
  at: number
}

export class TurnMachine {
  private rules: TurnRules
  private voiceOn: boolean
  private turn: Turn | null = null
  private run: Run | null = null
  private after: Afterglow | null = null
  /** Latest time seen. Voice frames may lag ticks slightly; timeouts use the latest time. */
  private now = -Infinity

  constructor(rules: TurnRules = DEFAULT_TURN_RULES, listening = true) {
    this.rules = { ...rules }
    this.voiceOn = listening
  }

  /** Voice drives turns. */
  get listening(): boolean {
    return this.voiceOn
  }

  get currentRules(): Readonly<TurnRules> {
    return this.rules
  }

  get turnRunning(): boolean {
    return this.turn !== null
  }

  setRules(rules: TurnRules): void {
    this.rules = { ...rules }
  }

  /** Listening starts or stops. A turn running when it stops ends there ('listen-off'), and its bar holds. */
  setListening(now: number, on: boolean): TurnEvent[] {
    const events = this.advance(now)
    if (on === this.voiceOn) return events
    if (!on && this.turn) events.push(this.finish(this.endOf(this.turn), 'listen-off'))
    this.voiceOn = on
    this.run = null
    return events
  }

  voice(f: VoiceFrame): TurnEvent[] {
    const events = this.advance(f.t)
    if (!this.voiceOn) return events
    const { t, dt } = f
    const r = this.rules

    if (f.me) {
      const begin = t - dt
      const sure = (f.p ?? 1) >= r.startConfidence
      if (!this.run || begin - this.run.lastTrue > r.gapS) {
        this.run = { start: begin, lastTrue: t, speech: dt, sure, confirmed: false }
      } else {
        this.run.lastTrue = Math.max(this.run.lastTrue, t)
        this.run.speech += dt
        this.run.sure ||= sure
      }
    } else if (this.run && t - this.run.lastTrue > r.gapS) {
      this.run = null
    }

    const turn = this.turn
    const run = this.run
    if (!turn) {
      if (f.me && run && run.speech >= r.startAfterS && run.sure) {
        run.confirmed = true
        events.push(this.startTurn(run.start, t, run.speech))
      }
      return events
    }

    if (f.suppressed) turn.suppressedS += dt
    let counted = false
    if (f.me && run) {
      if (run.confirmed) {
        turn.speakingS += dt
        counted = true
      } else if (run.speech >= r.resumeS) {
        run.confirmed = true
        const pause = run.start - turn.lastSpeech
        if (pause > 0) {
          turn.pauses++
          turn.longestPauseS = Math.max(turn.longestPauseS, pause)
        }
        turn.speakingS += Math.min(run.speech, t - turn.start)
        counted = true
      }
    }
    if (counted) {
      turn.lastSpeech = Math.max(turn.lastSpeech, t)
      turn.farSinceSilence = 0
    } else if (f.far) {
      turn.farSinceSilence += dt
      if (turn.farSinceSilence >= r.takeoverS) {
        this.run = null
        events.push(this.finish(turn.lastSpeech, 'takeover'))
      }
    }
    return events
  }

  /** Advances time-based transitions: the silence timeout, hold and drain. */
  tick(now: number): TurnEvent[] {
    return this.advance(now)
  }

  /** Ends any turn (it holds and drains as usual). For example when the meeting ends. */
  stop(now: number, cause: EndCause = 'meeting-ended'): TurnEvent[] {
    const events = this.advance(now)
    if (this.turn) events.push(this.finish(this.endOf(this.turn), cause))
    this.run = null
    return events
  }

  view(now: number): TurnView {
    const base = { listening: this.voiceOn }
    const pending = !this.turn && this.run !== null && !this.run.confirmed && this.voiceOn
    if (this.turn) {
      const talking = now - this.turn.lastSpeech <= this.rules.gapS
      return { ...base, phase: talking ? 'talking' : 'grace', barS: Math.max(0, now - this.turn.start), pending }
    }
    if (this.after) {
      const age = now - this.after.at
      if (age < this.rules.holdS) return { ...base, phase: 'holding', barS: this.after.valueS, pending }
      if (age < this.rules.holdS + this.rules.drainS) {
        const left = 1 - (age - this.rules.holdS) / this.rules.drainS
        return { ...base, phase: 'draining', barS: this.after.valueS * left, pending }
      }
    }
    return { ...base, phase: pending ? 'pending' : 'idle', barS: 0, pending }
  }

  private advance(time: number): TurnEvent[] {
    const events: TurnEvent[] = []
    const now = Math.max(this.now, time)
    this.now = now
    const turn = this.turn
    if (turn && now - turn.lastSpeech >= this.rules.maxPauseS) events.push(this.finish(turn.lastSpeech, 'silence'))
    if (this.run && now - this.run.lastTrue > this.rules.maxPauseS) this.run = null
    if (this.after && now - this.after.at >= this.rules.holdS + this.rules.drainS) this.after = null
    return events
  }

  /** When a turn ended from outside really ended: at my last speech if I'm already silent. */
  private endOf(turn: Turn): number {
    return this.now - turn.lastSpeech > this.rules.gapS ? turn.lastSpeech : this.now
  }

  private startTurn(start: number, lastSpeech: number, speakingS: number): TurnEvent {
    this.turn = {
      start,
      lastSpeech,
      speakingS,
      pauses: 0,
      longestPauseS: 0,
      suppressedS: 0,
      farSinceSilence: 0
    }
    this.after = null
    return { type: 'start', at: start }
  }

  /** Ends the turn; its bar holds, then drains. */
  private finish(end: number, endedBy: EndCause): TurnEvent {
    const turn = this.turn!
    this.turn = null
    const durationS = Math.max(0, end - turn.start)
    this.after = { valueS: durationS, at: this.now }
    const record: TurnRecord = {
      start: turn.start,
      end: Math.max(end, turn.start),
      durationS,
      speakingS: Math.min(turn.speakingS, durationS),
      pauses: turn.pauses,
      longestPauseS: turn.longestPauseS,
      suppressedS: turn.suppressedS,
      endedBy,
      short: durationS < this.rules.shortTurnS
    }
    return { type: 'end', record }
  }
}
