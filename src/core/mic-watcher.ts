// Which apps are using the microphone, as one interface over each platform's watcher. Only Windows has one
// (main/mic-watch-windows.ts: the privacy consent store); main/meeting-detector.ts picks it. Elsewhere
// NoMicWatcher stands in: nothing ever uses the mic, so nothing arms Turnwise by itself, and Start timing
// still works. docs/porting.md says what a watcher for another platform needs. No Electron imports (unit-tested).

import type { WatchMethod } from './meeting-apps'
import type { AudioSessionReport } from './meeting-devices'
import type { AppWindow } from './meeting-titles'

export interface MicWatcher {
  /** The keys in use changed (also called once the first report is in). */
  onChange: () => void
  /** How the platform is being watched. */
  readonly method: WatchMethod
  /** Why it can't tell which apps use the mic; null while it can. */
  readonly error: string | null
  /**
   * The apps using the mic, as keys that core/meeting-apps.ts `identifyApp` maps to meeting apps: the simulated
   * ones if set, else the last report (empty before that).
   */
  readonly keys: string[]
  /** The last real report, even while simulating; null before the first. */
  readonly storeKeys: string[] | null
  start(): void
  stop(): void
  /** Test runs: act as if exactly these keys were in use (null: back to the real reports). */
  simulate(keys: string[] | null): void
  /** The key of this process (Turnwise, or electron in development): timing shows up as a mic user too. */
  isSelf(key: string): boolean
  /** The audio-session report changed (S24). */
  onSessions: () => void
  /**
   * Which apps have streams running on which device, and the default devices (core/meeting-devices.ts): the
   * simulated report if set, else the last real one while watching. Null when not watching, before the first
   * report, or where there are none (reading the consent store with reg.exe, other platforms).
   */
  readonly sessions: AudioSessionReport | null
  /**
   * Report audio sessions or not. Turnwise asks from the start (S28: meetings start from the meeting apps' mic
   * streams too; until then it asked only while timing).
   */
  watchSessions(on: boolean): void
  /** Test runs: act as if this were the report (null: back to the real ones). */
  simulateSessions(report: AudioSessionReport | null): void
  /** The window report changed (S27). */
  onWindows: () => void
  /**
   * The titles of the watched exes' windows (core/meeting-titles.ts): the simulated ones if set, else the last real
   * report while watching. Null when not watching, before the first report, or where there are none.
   */
  readonly windows: AppWindow[] | null
  /** Report the windows of these exes (file names, lowercase), or none ([]: stop). Asked for during a meeting. */
  watchWindows(exes: readonly string[]): void
  /** Test runs: act as if these were the windows (null: back to the real reports). */
  simulateWindows(windows: AppWindow[] | null): void
}

/** A platform without a watcher: no app ever uses the mic, unless a test run says so. */
export class NoMicWatcher implements MicWatcher {
  onChange: () => void = () => {}
  onSessions: () => void = () => {}
  onWindows: () => void = () => {}
  readonly method: WatchMethod = 'off'
  readonly storeKeys = null
  private simulated: string[] | null = null
  private simulatedSessions: AudioSessionReport | null = null
  private simulatedWindows: AppWindow[] | null = null

  constructor(readonly error: string | null) {}

  get keys(): string[] {
    return this.simulated ?? []
  }

  start(): void {}

  stop(): void {}

  simulate(keys: string[] | null): void {
    this.simulated = keys ? [...keys].sort() : null
    this.onChange()
  }

  isSelf(_key: string): boolean {
    return false
  }

  get sessions(): AudioSessionReport | null {
    return this.simulatedSessions
  }

  watchSessions(_on: boolean): void {}

  simulateSessions(report: AudioSessionReport | null): void {
    this.simulatedSessions = report
    this.onSessions()
  }

  get windows(): AppWindow[] | null {
    return this.simulatedWindows
  }

  watchWindows(_exes: readonly string[]): void {}

  simulateWindows(windows: AppWindow[] | null): void {
    this.simulatedWindows = windows
    this.onWindows()
  }
}
