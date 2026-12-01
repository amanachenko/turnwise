// Minimal PCM16 WAV decoder for test fixtures (mono or multi-channel, any rate; channels are averaged).

export interface DecodedWav {
  sampleRate: number
  samples: Float32Array
}

export function decodeWavPcm16(bytes: Uint8Array): DecodedWav {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (at: number): string => String.fromCharCode(...bytes.subarray(at, at + 4))
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('not a RIFF/WAVE file')
  let channels = 0
  let sampleRate = 0
  let bits = 0
  let at = 12
  while (at + 8 <= bytes.length) {
    const id = tag(at)
    const size = view.getUint32(at + 4, true)
    const body = at + 8
    if (id === 'fmt ') {
      if (view.getUint16(body, true) !== 1) throw new Error('only PCM WAV is supported')
      channels = view.getUint16(body + 2, true)
      sampleRate = view.getUint32(body + 4, true)
      bits = view.getUint16(body + 14, true)
    } else if (id === 'data') {
      if (bits !== 16 || channels < 1) throw new Error(`unsupported WAV format: ${bits}-bit, ${channels} ch`)
      const frames = Math.floor(Math.min(size, bytes.length - body) / (2 * channels))
      const samples = new Float32Array(frames)
      for (let i = 0; i < frames; i++) {
        let sum = 0
        for (let c = 0; c < channels; c++) sum += view.getInt16(body + (i * channels + c) * 2, true)
        samples[i] = sum / channels / 32768
      }
      return { sampleRate, samples }
    }
    at = body + size + (size & 1)
  }
  throw new Error('no data chunk')
}
