// Windows' mic watcher (core/mic-watcher.ts): which apps are using the microphone, from the privacy consent store.
// Normally through the mic-watch helper (src/helper/mic-watch.cs), which waits for registry change notifications:
// changes arrive at once and it costs nothing in between. If the helper can't run, the store is read with reg.exe
// every 5 s instead (each read starts a process, which can cost tens of ms of CPU, so not more often).
// The helper also reports Windows' audio sessions (S24): which apps record from or play on which device
// (core/meeting-devices.ts). From S28 (1.0.4) Turnwise asks for them all along, since a meeting app's mic stream
// starts a meeting too: after a Windows update (build 26300) the consent store stopped noting mic use. During a meeting in Teams, Chrome or Edge it reports that app's window
// titles (S27), which tell back-to-back meetings apart (core/meeting-titles.ts). The reg.exe fallback has neither.
// Windows only: main/meeting-detector.ts creates it there and nowhere else.

import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { app } from 'electron'
import { keyForExe, parseConsentStore, type MicConsumer, type WatchMethod } from '../core/meeting-apps'
import { parseSessionReport, type AudioSessionReport } from '../core/meeting-devices'
import { parseWindowReport, type AppWindow } from '../core/meeting-titles'
import type { MicWatcher } from '../core/mic-watcher'

const KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone'
const REG = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe')
const POLL_MS = 5000
/** Restart the helper after it stops, waiting this long before each try; then fall back to polling. */
const RESTART_MS = [1000, 5000, 30_000]

export function readMicConsumers(): Promise<MicConsumer[]> {
  return new Promise((resolve, reject) => {
    execFile(REG, ['query', KEY, '/s'], { windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout) => {
      if (err) reject(err)
      else resolve(parseConsentStore(stdout))
    })
  })
}

const selfKey = keyForExe(process.execPath).toLowerCase()

/** Our own entry (Turnwise.exe, or electron.exe in development): listening shows up there too. */
export function isSelf(key: string): boolean {
  return key.toLowerCase() === selfKey
}

/** Where the helper is: next to app.asar when installed, built into out/helper in development. */
export function micWatchPath(): string {
  return app.isPackaged ? join(process.resourcesPath, 'mic-watch.exe') : join(app.getAppPath(), 'out', 'helper', 'mic-watch.exe')
}

export class MicWatch implements MicWatcher {
  /** The consent-store keys in use changed (also called once the first report is in). */
  onChange: () => void = () => {}
  onSessions: () => void = () => {}
  onWindows: () => void = () => {}

  private child: ChildProcess | null = null
  private pollTimer: NodeJS.Timeout | null = null
  private restartTimer: NodeJS.Timeout | null = null
  private restarts = 0
  private real: string[] | null = null
  private simulated: string[] | null = null
  private running = false
  private method_: WatchMethod = 'off'
  private error_: string | null = null
  /** Audio sessions are wanted (sent to each helper that starts). */
  private sessionsWanted = false
  private realSessions: AudioSessionReport | null = null
  private simulatedSessions: AudioSessionReport | null = null
  /** The exes whose windows are wanted (sent to each helper that starts); empty: none. */
  private windowExes: string[] = []
  private realWindows: AppWindow[] | null = null
  private simulatedWindows: AppWindow[] | null = null

  constructor(private readonly helperPath: string) {}

  /** How the store is being watched. */
  get method(): WatchMethod {
    return this.method_
  }

  /** The last problem reading the store; null while it reads fine. */
  get error(): string | null {
    return this.error_
  }

  /** The keys in use: the simulated ones if set, else what the store said last (empty before that). */
  get keys(): string[] {
    return this.simulated ?? this.real ?? []
  }

  /** What the store said last, even while simulating; null before the first report. */
  get storeKeys(): string[] | null {
    return this.real
  }

  isSelf(key: string): boolean {
    return isSelf(key)
  }

  get sessions(): AudioSessionReport | null {
    return this.simulatedSessions ?? this.realSessions
  }

  watchSessions(on: boolean): void {
    if (on === this.sessionsWanted) return
    this.sessionsWanted = on
    this.tellHelper()
    if (!on && this.realSessions !== null) {
      this.realSessions = null
      if (this.simulatedSessions === null) this.onSessions()
    }
  }

  /** e2e: act as if this were the session report (null: back to the real ones). */
  simulateSessions(report: AudioSessionReport | null): void {
    this.simulatedSessions = report
    this.onSessions()
  }

  get windows(): AppWindow[] | null {
    return this.simulatedWindows ?? this.realWindows
  }

  watchWindows(exes: readonly string[]): void {
    const wanted = [...exes].map((e) => e.toLowerCase()).sort()
    if (wanted.join(' ') === this.windowExes.join(' ')) return
    this.windowExes = wanted
    this.tellHelper()
    if (wanted.length === 0 && this.realWindows !== null) this.windowsReport(null)
  }

  /** e2e: act as if these were the windows (null: back to the real reports). */
  simulateWindows(windows: AppWindow[] | null): void {
    this.simulatedWindows = windows
    this.onWindows()
  }

  start(): void {
    if (this.running) return
    this.running = true
    if (existsSync(this.helperPath)) this.spawnHelper()
    else this.startPolling(`The helper ${this.helperPath} is missing.`)
  }

  stop(): void {
    this.running = false
    this.method_ = 'off'
    if (this.restartTimer) clearTimeout(this.restartTimer)
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.restartTimer = this.pollTimer = null
    const child = this.child
    this.child = null
    this.realSessions = null
    this.realWindows = null
    if (child) {
      child.removeAllListeners('exit')
      child.stdin?.end() // it quits when its input closes
      setTimeout(() => child.exitCode === null && child.kill(), 2000).unref()
    }
  }

  /** e2e: act as if exactly these keys were in use (null: back to the real store). */
  simulate(keys: string[] | null): void {
    this.simulated = keys ? [...keys].sort() : null
    this.onChange()
  }

  private spawnHelper(): void {
    let child: ChildProcess
    try {
      child = spawn(this.helperPath, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    } catch (e) {
      this.helperStopped(`The helper didn't start: ${String(e)}`)
      return
    }
    this.child = child
    this.method_ = 'helper'
    child.stdin?.on('error', () => {}) // it may be gone already
    this.tellHelper()
    createInterface({ input: child.stdout! }).on('line', (line) => {
      const [kind, ...rest] = line.split('\t')
      if (kind === 'mic') {
        this.restarts = 0
        this.report(rest.filter(Boolean))
      } else if (kind === 'error') {
        this.error_ = rest.join(' ')
        this.onChange()
      } else if (kind === 'audio') {
        this.sessionsReport(this.sessionsWanted ? parseSessionReport(rest.join('\t')) : null)
      } else if (kind === 'audio-error') {
        console.warn(`mic watch: reading the audio sessions failed: ${rest.join(' ')}`)
        this.sessionsReport(null)
      } else if (kind === 'windows') {
        this.windowsReport(this.windowExes.length > 0 ? parseWindowReport(rest.join('\t')) : null)
      }
    })
    child.on('error', (e) => this.helperStopped(`The helper didn't start: ${e.message}`))
    child.on('exit', (code) => this.helperStopped(`The helper stopped (exit code ${code}).`))
  }

  /** Tells the helper what to report besides the mic's users: audio sessions or not, and whose windows. */
  private tellHelper(): void {
    const stdin = this.child?.stdin
    if (!stdin || !stdin.writable) return
    stdin.write(this.sessionsWanted ? 'sessions on\n' : 'sessions off\n')
    stdin.write(['windows', ...this.windowExes].join(' ') + '\n')
  }

  private sessionsReport(report: AudioSessionReport | null): void {
    if (JSON.stringify(report) === JSON.stringify(this.realSessions)) return
    this.realSessions = report
    if (this.simulatedSessions === null) this.onSessions()
  }

  private windowsReport(windows: AppWindow[] | null): void {
    if (JSON.stringify(windows) === JSON.stringify(this.realWindows)) return
    this.realWindows = windows
    if (this.simulatedWindows === null) this.onWindows()
  }

  private helperStopped(message: string): void {
    if (!this.running || this.method_ !== 'helper') return
    this.child = null
    this.sessionsReport(null)
    this.windowsReport(null)
    this.error_ = message
    const wait = RESTART_MS[this.restarts++]
    if (wait === undefined) {
      this.startPolling(message)
      return
    }
    this.onChange()
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      if (this.running) this.spawnHelper()
    }, wait)
  }

  private startPolling(reason: string): void {
    console.warn(`mic watch: reading the consent store every ${POLL_MS / 1000} s instead. ${reason}`)
    this.method_ = 'poll'
    this.error_ = null
    const tick = async (): Promise<void> => {
      try {
        const list = await readMicConsumers()
        if (this.method_ !== 'poll') return
        this.report(list.filter((c) => c.active).map((c) => c.key))
      } catch (e) {
        this.error_ = `Can't read which apps use the microphone: ${e instanceof Error ? e.message : String(e)}`
        this.onChange()
      }
    }
    void tick()
    this.pollTimer = setInterval(() => void tick(), POLL_MS)
  }

  private report(keys: string[]): void {
    const sorted = [...keys].sort()
    const changed = this.real === null || this.error_ !== null || sorted.join('\n') !== this.real.join('\n')
    this.real = sorted
    this.error_ = null
    if (changed && this.simulated === null) this.onChange()
  }
}
