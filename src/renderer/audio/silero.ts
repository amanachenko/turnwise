// Silero VAD v6 (16 kHz ONNX model) for one or more audio streams.
// Mirrors the official OnnxWrapper: each 512-sample frame is fed with the previous 64 samples of context,
// and the recurrent state is carried between calls. Each stream keeps its own context and state; frames of
// several streams go through the model together, as one batch (one call costs about 30% less than two).
// The onnxruntime module is passed in so the same code runs in the renderer (WASM bundle) and in Vitest (Node).

import type * as Ort from 'onnxruntime-web'

export const SAMPLE_RATE = 16000
export const FRAME = 512
const CONTEXT = 64
const WIDTH = CONTEXT + FRAME
/** The recurrent state is [2, batch, 128]. */
const STATE_ROWS = 2
const STATE_COLS = 128

export class SileroVad {
  private readonly ort: typeof Ort
  private readonly session: Ort.InferenceSession
  private readonly sr: Ort.Tensor | null
  private states: Float32Array[]
  private contexts: Float32Array[]

  private constructor(ort: typeof Ort, session: Ort.InferenceSession, streams: number) {
    this.ort = ort
    this.session = session
    this.sr = session.inputNames.includes('sr') ? new ort.Tensor('int64', BigInt64Array.from([16000n]), []) : null
    this.states = Array.from({ length: streams }, () => new Float32Array(STATE_ROWS * STATE_COLS))
    this.contexts = Array.from({ length: streams }, () => new Float32Array(CONTEXT))
  }

  static async create(ort: typeof Ort, model: Uint8Array, streams = 1): Promise<SileroVad> {
    const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] })
    return new SileroVad(ort, session, streams)
  }

  /** Starts a stream (or all of them) afresh, as for a new recording. */
  reset(stream?: number): void {
    for (let s = 0; s < this.states.length; s++) {
      if (stream !== undefined && s !== stream) continue
      this.states[s] = new Float32Array(STATE_ROWS * STATE_COLS)
      this.contexts[s] = new Float32Array(CONTEXT)
    }
  }

  /** A frame of `stream` that doesn't go through the model (silence, see core/silence-skip.ts): its last samples
   *  are still the next frame's context. The recurrent state stays as it was. */
  skip(stream: number, frame: Float32Array): void {
    this.contexts[stream] = frame.slice(frame.length - CONTEXT)
  }

  /** Speech probability for one 512-sample frame at 16 kHz of stream 0. Calls must not overlap. */
  async process(frame: Float32Array): Promise<number> {
    return (await this.processAll([frame]))[0] ?? 0
  }

  /**
   * One frame per stream, in stream order (null: that stream has no frame this time), through the model in one
   * call. Returns each stream's speech probability (null where there was no frame). Calls must not overlap.
   */
  async processAll(frames: readonly (Float32Array | null)[]): Promise<(number | null)[]> {
    const out: (number | null)[] = frames.map(() => null)
    const present = frames.flatMap((f, s) => (f ? [s] : []))
    const batch = present.length
    if (batch === 0) return out
    const input = new Float32Array(batch * WIDTH)
    const state = new Float32Array(STATE_ROWS * batch * STATE_COLS)
    present.forEach((s, b) => {
      const frame = frames[s]!
      if (frame.length !== FRAME) throw new Error(`expected ${FRAME} samples, got ${frame.length}`)
      input.set(this.contexts[s]!, b * WIDTH)
      input.set(frame, b * WIDTH + CONTEXT)
      for (let r = 0; r < STATE_ROWS; r++) {
        state.set(this.states[s]!.subarray(r * STATE_COLS, (r + 1) * STATE_COLS), (r * batch + b) * STATE_COLS)
      }
    })
    const feeds: Record<string, Ort.Tensor> = {
      input: new this.ort.Tensor('float32', input, [batch, WIDTH]),
      state: new this.ort.Tensor('float32', state, [STATE_ROWS, batch, STATE_COLS])
    }
    if (this.sr) feeds.sr = this.sr
    const res = await this.session.run(feeds)
    const prob = res.output?.data as Float32Array | undefined
    const stateN = res.stateN?.data as Float32Array | undefined
    if (!prob || !stateN) throw new Error(`unexpected model outputs: ${Object.keys(res).join(', ')}`)
    present.forEach((s, b) => {
      out[s] = prob[b] ?? 0
      const next = new Float32Array(STATE_ROWS * STATE_COLS)
      for (let r = 0; r < STATE_ROWS; r++) {
        next.set(stateN.subarray((r * batch + b) * STATE_COLS, (r * batch + b + 1) * STATE_COLS), r * STATE_COLS)
      }
      this.states[s] = next
      this.contexts[s] = input.slice((b + 1) * WIDTH - CONTEXT, (b + 1) * WIDTH)
    })
    return out
  }
}

export function rms(frame: Float32Array): number {
  let sum = 0
  for (const s of frame) sum += s * s
  return Math.sqrt(sum / frame.length)
}
