// `npm run fixture` (run by `npm test`, `npm run e2e` and `npm run perf`): makes test/fixtures/tts-speech-16k.wav if
// it isn't there yet. That recording is what the voice-detection tests and e2e's fake microphone play. It isn't in the
// repo: scripts/make-tts-fixture.ps1 makes it with Windows' built-in speech synthesizer, writing straight to the file
// (nothing plays through the speakers). Its timings (speech 1.6–6.1 s with a short pause, then 9.0–13.0 s) come from
// the default English voice; a different default voice can shift them.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const out = join('test', 'fixtures', 'tts-speech-16k.wav')
if (!existsSync(out)) {
  if (process.platform !== 'win32') {
    throw new Error(`${out} is missing. It's made with Windows' speech synthesizer: scripts/make-tts-fixture.ps1.`)
  }
  mkdirSync(join('test', 'fixtures'), { recursive: true })
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  execFileSync(
    powershell,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join('scripts', 'make-tts-fixture.ps1'), '-Out', out],
    { stdio: 'inherit', windowsHide: true }
  )
}
