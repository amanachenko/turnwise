// `npm run perf`: what Turnwise costs in CPU. Runs the real app in a throwaway profile through a few states
// and prints each process's CPU use in each, as % of one core, and the app's memory (working set, MB):
//   idle            nothing armed, the stripe hidden
//   turn            a turn on the stripe (the fill moves), mic closed
//   overtime        a turn over its budget (pulse, growth, pill), mic closed
//   listening       listening on (mic + loopback + voice detection), the stripe shown; what a meeting costs
//   listening+turn  both
// Turns come only from voice, so the stripe's turns here are previews (Controller.preview): the same drawing. The
// tray icon follows them too (Controller.trayShowsPreview), as it follows a real turn: its fill steps during a turn,
// and over budget its two-step pulse. TT_PERF_TRAY_PULSE=0 keeps it from pulsing, to compare (S13). The tray icon is
// drawn by Explorer, so its CPU use is printed too ("explorer", not in the total; it also does whatever else the
// desktop needs, so compare alternating runs).
// While it listens, voice drives no turns (Controller.voiceTurns), so talking near the mic doesn't skew it.
// The real microphone and speakers by default (that is the cost that matters); TT_PERF_FAKE_AUDIO=1 uses
// Chromium's fake mic. TT_PERF_SECONDS sets each state's length (default 20), TT_PERF_STATES picks some
// (comma-separated), TT_PERF_OUT writes the results as JSON, TT_GPU=1 draws through the GPU (as before 0.3.1),
// TT_PERF_SILENCE_DB sets audio.silenceBelowDb (-100: voice detection runs on every frame, as before 0.3.3).
// While listening it also prints voice detection's share, the messages the audio page sent main a second (a burst
// of frames each, from 0.3.5), and the mic frames of digital silence: with a live mic, gaps in the stream.
// No audio is recorded.
// The numbers depend on what else runs: during a video call, or with another busy app, drawing the stripe costs
// several times more. Compare variants in alternating runs, not against numbers from another time.

import { writeFileSync } from 'node:fs'
import { app, webContents, type ProcessMetric } from 'electron'
import type { ConfigStore } from './config-store'
import type { Controller } from './controller'
import { removeDirAfterExit, runPowerShell } from './powershell'

export interface PerfApp {
  controller: Controller
  store: ConfigStore
}

const SETTLE_MS = 3000
const STATES = ['idle', 'turn', 'overtime', 'listening', 'listening+turn'] as const
type State = (typeof STATES)[number]

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** pid → which page it renders ("stripe", "audio", "settings"). */
function pages(): Map<number, string> {
  const map = new Map<number, string>()
  for (const wc of webContents.getAllWebContents()) {
    const page = /\/(overlay|audio|settings)\/index\.html/.exec(wc.getURL())?.[1]
    if (page) map.set(wc.getOSProcessId(), page === 'overlay' ? 'stripe' : page)
  }
  return map
}

function label(m: ProcessMetric, byPid: Map<number, string>): string {
  switch (m.type) {
    case 'Browser':
      return 'main'
    case 'GPU':
      return 'gpu'
    case 'Tab':
      return `${byPid.get(m.pid) ?? 'other'} page`
    case 'Utility':
      return m.serviceName === 'audio.mojom.AudioService' ? 'audio service' : 'other'
    default:
      return 'other'
  }
}

interface Snapshot {
  at: number
  cpu: Map<number, { label: string; s: number }>
}

function snapshot(): Snapshot {
  const byPid = pages()
  const cpu = new Map<number, { label: string; s: number }>()
  for (const m of app.getAppMetrics()) cpu.set(m.pid, { label: label(m, byPid), s: m.cpu.cumulativeCPUUsage ?? 0 })
  return { at: performance.now() / 1000, cpu }
}

/** % of one core per process label between two snapshots (processes present in both). */
function usage(a: Snapshot, b: Snapshot): Record<string, number> {
  const wall = b.at - a.at
  const out: Record<string, number> = {}
  for (const [pid, end] of b.cpu) {
    const start = a.cpu.get(pid)
    if (!start) continue
    out[end.label] = (out[end.label] ?? 0) + ((end.s - start.s) / wall) * 100
  }
  out.total = Object.values(out).reduce((x, y) => x + y, 0)
  return out
}

/** Explorer's CPU time so far (s), all its processes; null if it can't be read. */
async function explorerCpu(): Promise<{ at: number; s: number } | null> {
  try {
    const out = await runPowerShell('$t = 0; Get-Process -Name explorer | ForEach-Object { $t += $_.TotalProcessorTime.TotalSeconds }; $t')
    const s = Number(out.replace(',', '.'))
    return Number.isFinite(s) ? { at: performance.now() / 1000, s } : null
  } catch {
    return null
  }
}

function table(results: Record<string, Record<string, number>>): string {
  const cols = ['main', 'gpu', 'stripe page', 'audio page', 'audio service', 'other', 'total', 'memMB', 'explorer']
  const rows = Object.entries(results)
  const w = Math.max(...rows.map(([n]) => n.length), 5)
  const head = `${'state'.padEnd(w)}  ${cols.map((c) => c.padStart(15)).join('')}`
  const lines = rows.map(([name, r]) => `${name.padEnd(w)}  ${cols.map((c) => (r[c] ?? 0).toFixed(1).padStart(15)).join('')}`)
  return [head, ...lines].join('\n')
}

export async function runPerf({ controller, store }: PerfApp): Promise<void> {
  const seconds = Number(process.env.TT_PERF_SECONDS) || 20
  const wanted = (process.env.TT_PERF_STATES?.split(',').map((s) => s.trim()) ?? [...STATES]) as State[]
  const results: Record<string, Record<string, number>> = {}
  controller.voiceTurns = false
  controller.trayShowsPreview = true
  controller.trayPulse = process.env.TT_PERF_TRAY_PULSE !== '0'
  controller.mics.simulate([])
  store.update((c) => {
    c.logging.trace = false
    if (process.env.TT_PERF_SILENCE_DB) c.audio.silenceBelowDb = Number(process.env.TT_PERF_SILENCE_DB)
    c.presets.push({ id: 'perf-tiny', name: 'Perf tiny', zones: { green: 1, amber: 1, red: 1 } })
  })
  const preset = (id: string): void => {
    store.update((c) => {
      c.activePresetId = id
    })
  }
  // Long enough that the preview's turn outlasts the state, overtime included.
  const turn = (): void => controller.preview(1, seconds + SETTLE_MS / 1000 + 10)
  const quiet = async (): Promise<void> => {
    controller.preview(null)
    controller.setListening(false)
    controller.mics.simulate([])
    preset('coach')
    await delay(1500)
  }
  const waitListening = async (): Promise<boolean> => {
    for (let i = 0; i < 100 && !controller.voiceActive; i++) await delay(100)
    return controller.voiceActive
  }
  type VadStats = { ms: number; n: number; frames: number; skipped: number; micSilent: number; sends: number; sent: number }
  const audioStats = async (): Promise<VadStats | null> => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().includes('/audio/'))
    if (!wc) return null
    return (await wc.executeJavaScript('globalThis.__ttVad ?? null')) as VadStats | null
  }
  const measure = async (name: State): Promise<void> => {
    await delay(SETTLE_MS)
    const ea = await explorerCpu()
    const a = snapshot()
    const va = await audioStats()
    await delay(seconds * 1000)
    results[name] = usage(a, snapshot())
    const eb = await explorerCpu()
    if (ea && eb) results[name]!.explorer = ((eb.s - ea.s) / (eb.at - ea.at)) * 100
    results[name]!.memMB = app.getAppMetrics().reduce((sum, m) => sum + m.memory.workingSetSize, 0) / 1024
    const vb = await audioStats()
    if (va && vb) {
      const ms = vb.ms - va.ms
      const n = vb.n - va.n
      const skipped = vb.skipped - va.skipped
      const all = vb.frames - va.frames + skipped
      const pct = ((ms / (seconds * 1000)) * 100).toFixed(1)
      console.log(
        `perf ${name}: voice detection ${pct}% of a core, ${(n / seconds).toFixed(1)} calls/s, ${(ms / Math.max(1, n)).toFixed(2)} ms/call, ` +
          `${((100 * skipped) / Math.max(1, all)).toFixed(0)}% of stream frames skipped, ` +
          `${((vb.sends - va.sends) / seconds).toFixed(1)} messages/s to main (${((vb.sent - va.sent) / Math.max(1, vb.sends - va.sends)).toFixed(1)} frames each), ` +
          `${vb.micSilent - va.micSilent} silent mic frames`
      )
    }
    console.log(`perf ${name}: ${results[name].total!.toFixed(1)}% of a core`)
  }

  await delay(2000)
  for (const state of STATES) {
    if (!wanted.includes(state)) continue
    await quiet()
    switch (state) {
      case 'idle':
        break
      case 'turn':
        turn()
        break
      case 'overtime':
        preset('perf-tiny')
        turn()
        break
      case 'listening':
        controller.setListening(true)
        if (!(await waitListening())) console.log('perf: listening did not start', controller.listeningInfo())
        break
      case 'listening+turn':
        controller.setListening(true)
        await waitListening()
        turn()
        break
    }
    await measure(state)
  }
  await quiet()

  const pulse = controller.trayPulse ? 'tray pulse on' : 'tray pulse off'
  console.log(`\nPERF ${seconds} s per state, % of one core (${process.env.TT_PERF_FAKE_AUDIO === '1' ? 'fake' : 'real'} audio, ${pulse})`)
  console.log(table(results))
  if (process.env.TT_PERF_OUT) writeFileSync(process.env.TT_PERF_OUT, JSON.stringify(results, null, 2))
  removeDirAfterExit(app.getPath('userData'))
  app.exit(0)
}
