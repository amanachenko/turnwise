// Audio capture for voice detection: the mic and the system loopback (what the speakers play),
// both resampled into one 16 kHz AudioContext and cut into 512-sample frames.
// No audio is kept: each frame becomes a speech probability and a level, then is dropped.

import * as ort from 'onnxruntime-web/wasm'
import modelUrl from './models/silero_vad_16k_op15.onnx?url'
import workletUrl from './frame-worklet.ts?worker&url'
import { SilenceSkip } from '../../core/silence-skip'
import type { VadFrame } from '../../preload/api'
import { rms, SAMPLE_RATE, SileroVad } from './silero'

ort.env.wasm.numThreads = 1

let modelBytes: Promise<Uint8Array> | null = null

export function loadModel(): Promise<Uint8Array> {
  modelBytes ??= fetch(modelUrl).then(async (r) => {
    if (!r.ok) throw new Error(`model fetch failed: ${r.status}`)
    return new Uint8Array(await r.arrayBuffer())
  })
  return modelBytes
}

export async function createVad(): Promise<SileroVad> {
  return SileroVad.create(ort, await loadModel())
}

export type VoiceStream = 'me' | 'far'

export interface VadStats {
  ms: number
  n: number
  frames: number
  skipped: number
  /** Mic frames of digital silence (-100 dBFS). A live mic has none: they are gaps in the stream. */
  micSilent: number
  /** Messages to main, and the frames they carried. */
  sends: number
  sent: number
}

const SLOT: Record<VoiceStream, number> = { me: 0, far: 1 }

/**
 * The AudioContext renders this much at a time (s). With no output device it renders on a timer, by default
 * 10 ms (160 samples) at a time, which wakes several threads a hundred times a second. A quarter second at a time
 * took the audio page from ~7.5% to ~4% of a core and listening from ~12.5% to ~8.5% in `npm run perf` (real mic,
 * alternating runs; 0.1 s saved about half as much, 0.5 s no more). Frames then come in bursts of about eight, up
 * to a quarter second late: main's turn machine
 * trails the clock by enough (controller.ts, VOICE_LAG_S), and the voice trace goes by the frames' own times.
 */
export const RENDER_BUFFER_S = 0.25

/** A burst's frames go to main together, this long (ms) after the first one is done. */
const SEND_AFTER_MS = 15

/** Level of a frame in dBFS (RMS), floored at -100 for digital silence. */
export function levelDb(frame: Float32Array): number {
  return Math.max(-100, Math.round(20 * Math.log10(rms(frame) || 1e-10)))
}

/**
 * The app's graph: the mic and the loopback go into one node that cuts both into frames at the same time, and
 * each pair goes through voice detection in one model call. Measured with `npm run perf`, this costs less than
 * a node and a model call per stream. A stream that stays silent skips the model (core/silence-skip.ts); when
 * both do, there's no call at all.
 */
export class VoiceHub {
  // No output device: the graph only feeds the voice detection, so nothing needs to play, and Chromium's audio
  // service doesn't keep an output stream running (Chromium 110+; newer than the TS DOM types).
  readonly ctx = new AudioContext({
    sampleRate: SAMPLE_RATE,
    sinkId: { type: 'none' },
    latencyHint: RENDER_BUFFER_S
  } as AudioContextOptions)
  private readonly setup: Promise<{ node: AudioWorkletNode; vad: SileroVad }>
  private queue = Promise.resolve()
  /** Per stream (see SLOT). */
  private readonly skips = [new SilenceSkip(), new SilenceSkip()]
  /** Frames done and not yet sent to main. */
  private out: VadFrame[] = []
  private sendTimer: ReturnType<typeof setTimeout> | null = null

  /** `onFrames` gets the frames in order, a burst at a time. */
  constructor(onFrames: (frames: VadFrame[]) => void) {
    this.setup = (async () => {
      await this.ctx.audioWorklet.addModule(workletUrl)
      const vad = await SileroVad.create(ort, await loadModel(), 2)
      const node = new AudioWorkletNode(this.ctx, 'tt-frame-pairs', { numberOfInputs: 2, numberOfOutputs: 0 })
      // Voice detection's work, read by `npm run perf` and e2e: time in the model, model calls, stream frames
      // that went through it and those that skipped it, silent mic frames, and messages to main.
      const stats = ((globalThis as unknown as { __ttVad?: VadStats }).__ttVad = {
        ms: 0,
        n: 0,
        frames: 0,
        skipped: 0,
        micSilent: 0,
        sends: 0,
        sent: 0
      })
      const send = (frame: VadFrame): void => {
        this.out.push(frame)
        this.sendTimer ??= setTimeout(() => {
          this.sendTimer = null
          const frames = this.out
          this.out = []
          stats.sends++
          stats.sent += frames.length
          onFrames(frames)
        }, SEND_AFTER_MS)
      }
      node.port.onmessage = (e: MessageEvent<{ t: number; me: Float32Array | null; far: Float32Array | null }>) => {
        const { t, me, far } = e.data
        this.queue = this.queue
          .then(async () => {
            const frames = [me, far]
            const db = frames.map((f) => (f ? levelDb(f) : null))
            if (db[0] === -100) stats.micSilent++
            const run = frames.map((f, s) => f !== null && this.skips[s]!.run(db[s]!))
            const p: (number | null)[] = [null, null]
            if (run.some(Boolean)) {
              const start = performance.now()
              const out = await vad.processAll(frames.map((f, s) => (run[s] ? f : null)))
              stats.ms += performance.now() - start
              stats.n++
              for (let s = 0; s < 2; s++) if (run[s]) this.skips[s]!.ran((p[s] = out[s] ?? 0))
            }
            frames.forEach((f, s) => {
              if (!f) return
              if (run[s]) stats.frames++
              else {
                vad.skip(s, f)
                p[s] = 0
                stats.skipped++
              }
            })
            send({ t, me: p[0] ?? null, far: p[1] ?? null, meDb: db[0] ?? null, farDb: db[1] ?? null })
          })
          .catch(console.error)
      }
      return { node, vad }
    })()
  }

  /** Silent frames below this level (dBFS) skip voice detection; -100: never. */
  setSilenceFloor(db: number): void {
    for (const s of this.skips) s.floorDb = db
  }

  /** Feeds `stream` in as the mic or the loopback, starting its voice detection afresh; returns a detach function. */
  async attach(stream: MediaStream, which: VoiceStream): Promise<() => void> {
    const { node, vad } = await this.setup
    if (this.ctx.state === 'suspended') await this.ctx.resume()
    this.queue = this.queue.then(() => {
      vad.reset(SLOT[which])
      this.skips[SLOT[which]]!.reset()
    })
    const source = this.ctx.createMediaStreamSource(stream)
    source.connect(node, 0, SLOT[which])
    return () => source.disconnect()
  }
}

export type MicProcessing = 'raw' | 'aec'

/** Opens a mic device. 'raw' disables browser processing; 'aec' asks for echo cancellation of all system audio. */
export async function openMic(deviceId: string, processing: MicProcessing): Promise<MediaStream> {
  const on = processing === 'aec'
  const audio = {
    deviceId: { exact: deviceId },
    // 'all' (cancel everything the system plays, not just this page) is newer than the TS DOM types.
    echoCancellation: (on ? 'all' : false) as unknown as boolean,
    noiseSuppression: on,
    autoGainControl: on,
    channelCount: 1
  }
  try {
    return await navigator.mediaDevices.getUserMedia({ audio })
  } catch (err) {
    if (!on) throw err
    return navigator.mediaDevices.getUserMedia({ audio: { ...audio, echoCancellation: true } })
  }
}

/** System loopback via getDisplayMedia; main's display-media handler supplies `audio: 'loopback'`. */
export async function openLoopback(): Promise<MediaStream> {
  // No browser processing on the far-end signal: it should reach the VAD as the speakers play it.
  const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio })
  for (const track of stream.getVideoTracks()) {
    track.stop()
    stream.removeTrack(track)
  }
  if (stream.getAudioTracks().length === 0) throw new Error('loopback stream has no audio track')
  return stream
}

export function stopStream(stream: MediaStream | null | undefined): void {
  for (const track of stream?.getTracks() ?? []) track.stop()
}
