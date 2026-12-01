import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as ort from 'onnxruntime-web'
import { beforeAll, describe, expect, it } from 'vitest'
import { SilenceSkip } from '../../core/silence-skip'
import { FRAME, rms, SAMPLE_RATE, SileroVad } from './silero'
import { decodeWavPcm16 } from './wav'

const model = new Uint8Array(readFileSync(resolve(__dirname, 'models/silero_vad_16k_op15.onnx')))
// Made by `npm run fixture` (scripts/make-tts-fixture.ps1): 1.5 s silence, sentence, 2 s silence, sentence, 1.5 s silence.
const wav = decodeWavPcm16(new Uint8Array(readFileSync(resolve(__dirname, '../../../test/fixtures/tts-speech-16k.wav'))))

async function run(samples: Float32Array): Promise<{ p: number[]; r: number[] }> {
  const vad = await SileroVad.create(ort, model)
  const p: number[] = []
  const r: number[] = []
  for (let at = 0; at + FRAME <= samples.length; at += FRAME) {
    const frame = samples.slice(at, at + FRAME)
    p.push(await vad.process(frame))
    r.push(rms(frame))
  }
  return { p, r }
}

const framesIn = (seconds: number): number => Math.floor((seconds * SAMPLE_RATE) / FRAME)

describe('SileroVad on the TTS fixture', () => {
  let res: { p: number[]; r: number[] }
  beforeAll(async () => {
    ort.env.wasm.numThreads = 1
    res = await run(wav.samples)
  })

  it('fixture is 16 kHz', () => {
    expect(wav.sampleRate).toBe(SAMPLE_RATE)
  })

  it('leading silence is not speech', () => {
    expect(Math.max(...res.p.slice(0, framesIn(1.2)))).toBeLessThan(0.3)
  })

  it('loud frames are recognised as speech', () => {
    const loud = res.p.filter((_, i) => res.r[i]! > 0.02)
    const hits = loud.filter((p) => p > 0.5).length
    expect(loud.length).toBeGreaterThan(50)
    expect(hits / loud.length).toBeGreaterThan(0.9)
  })

  it('finds the pause between the two sentences', () => {
    let longestQuiet = 0
    let run = 0
    const firstSpeech = res.p.findIndex((p) => p > 0.5)
    const lastSpeech = res.p.length - 1 - [...res.p].reverse().findIndex((p) => p > 0.5)
    for (const p of res.p.slice(firstSpeech, lastSpeech)) {
      run = p < 0.3 ? run + 1 : 0
      longestQuiet = Math.max(longestQuiet, run)
    }
    expect(longestQuiet).toBeGreaterThanOrEqual(framesIn(1.0))
  })

  it('two streams in one call give what each gives on its own, also when one skips a frame', async () => {
    const pair = await SileroVad.create(ort, model, 2)
    const solo = await SileroVad.create(ort, model)
    const shifted = wav.samples.slice(FRAME * 37)
    const frames = Math.floor(shifted.length / FRAME)
    const p0: number[] = []
    const p1: number[] = []
    const solo1: number[] = []
    for (let i = 0; i < frames; i++) {
      const a = wav.samples.slice(i * FRAME, (i + 1) * FRAME)
      // Stream 1 has no frame every 10th time (it was just attached, or detached for a moment).
      const b = i % 10 === 9 ? null : shifted.slice(i * FRAME, (i + 1) * FRAME)
      const [x, y] = await pair.processAll([a, b])
      p0.push(x!)
      if (b) {
        expect(y).not.toBeNull()
        p1.push(y!)
        solo1.push(await solo.process(b))
      } else expect(y).toBeNull()
    }
    const maxDiff = (u: number[], v: number[]): number => Math.max(...u.map((x, i) => Math.abs(x - v[i]!)))
    expect(maxDiff(p0, res.p.slice(0, frames))).toBeLessThan(1e-4)
    expect(maxDiff(p1, solo1)).toBeLessThan(1e-4)
    expect(Math.max(...p1)).toBeGreaterThan(0.5)
  })

  it('skipping silent frames finds the same speech and skips most of the silence', async () => {
    const vad = await SileroVad.create(ort, model)
    const skip = new SilenceSkip(-60)
    const p: number[] = []
    let skipped = 0
    for (let at = 0; at + FRAME <= wav.samples.length; at += FRAME) {
      const frame = wav.samples.slice(at, at + FRAME)
      const db = 20 * Math.log10(rms(frame) || 1e-10)
      if (skip.run(db)) {
        const x = await vad.process(frame)
        skip.ran(x)
        p.push(x)
      } else {
        vad.skip(0, frame)
        skipped++
        p.push(0)
      }
    }
    const speech = (xs: number[]): boolean[] => xs.map((x) => x > 0.5)
    const differ = speech(p).filter((s, i) => s !== speech(res.p)[i]).length
    expect(differ).toBeLessThanOrEqual(2)
    // The fixture is about 40% silence (digital, -100 dBFS).
    expect(skipped / p.length).toBeGreaterThan(0.3)
  })

  it('white noise is not speech', async () => {
    let seed = 1
    const noise = Float32Array.from({ length: SAMPLE_RATE * 3 }, () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31
      return (seed / 2 ** 31 - 0.5) * 0.1
    })
    const { p } = await run(noise)
    expect(Math.max(...p)).toBeLessThan(0.5)
  })
})
