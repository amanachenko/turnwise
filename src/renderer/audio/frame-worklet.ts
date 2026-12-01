// AudioWorklet: averages the input channels to mono and posts 512-sample frames (32 ms at 16 kHz) stamped with
// the AudioContext clock. 'tt-frame-pairs' cuts the mic and the loopback together.

declare const sampleRate: number
declare const currentTime: number
declare class AudioWorkletProcessor {
  readonly port: MessagePort
}
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void

const FRAME = 512

/**
 * Two inputs (0 = mic, 1 = loopback) cut into frames together: one message per 512 samples carrying both
 * streams, so the two line up and go through voice detection in one call. An input with nothing connected
 * sends null.
 */
class PairProcessor extends AudioWorkletProcessor {
  private bufs = [new Float32Array(FRAME), new Float32Array(FRAME)]
  private live = [false, false]
  private n = 0

  process(inputs: Float32Array[][]): boolean {
    const len = inputs[0]?.[0]?.length ?? inputs[1]?.[0]?.length ?? 0
    if (len === 0) {
      // Nothing connected: start the next frame afresh once something is.
      this.n = 0
      this.live = [false, false]
      return true
    }
    for (let s = 0; s < 2; s++) if ((inputs[s]?.length ?? 0) > 0) this.live[s] = true
    for (let i = 0; i < len; i++) {
      for (let s = 0; s < 2; s++) {
        const channels = inputs[s] ?? []
        let sum = 0
        for (const ch of channels) sum += ch[i] ?? 0
        this.bufs[s]![this.n] = channels.length > 0 ? sum / channels.length : 0
      }
      if (++this.n === FRAME) {
        const t = currentTime + (i + 1) / sampleRate
        const me = this.live[0] ? this.bufs[0]! : null
        const far = this.live[1] ? this.bufs[1]! : null
        this.port.postMessage({ t, me, far }, [me, far].flatMap((b) => (b ? [b.buffer] : [])))
        this.bufs = [me ? new Float32Array(FRAME) : this.bufs[0]!, far ? new Float32Array(FRAME) : this.bufs[1]!]
        this.live = [(inputs[0]?.length ?? 0) > 0, (inputs[1]?.length ?? 0) > 0]
        this.n = 0
      }
    }
    return true
  }
}

registerProcessor('tt-frame-pairs', PairProcessor)

export {}
