import type { Config } from '../core/config-schema'
import type { Edge } from '../core/display-rule'
import type { MeetingApp, WatchMethod } from '../core/meeting-apps'
import type { PanelState } from '../core/panel'
import type { SettingsChange } from '../core/settings-change'
import type { StripeState } from '../core/stripe-state'
import type { GuardMethod, VoiceLevel } from '../core/voice-mixer'
import type { WelcomeChoices, WelcomeInfo } from '../core/welcome'

/** An audio input as the audio page lists it ('default' is the system's default device; 'communications', Windows'
 *  default communications device). */
export interface AudioDevice {
  id: string
  label: string
}

/** main → audio page: (re)open the streams. */
export interface AudioStart {
  /** process.platform, for the wording of errors (core/platform-words.ts). */
  platform: string
  /** The saved choice as core/platform-words.ts micChoice reads it ('meeting': the meeting app's mic, `follow`). */
  deviceId: string
  /**
   * With deviceId 'meeting': the name of the endpoint the meeting app records from (core/meeting-devices.ts), to
   * open the input of that label; null or not found: the communications device, as before.
   */
  follow: string | null
  /** 'aec': system-wide echo cancellation (plus noise suppression and AGC); 'raw': no browser processing. */
  processing: 'aec' | 'raw'
  loopback: boolean
  /** Silent frames below this level (dBFS) skip voice detection; -100: never. */
  silenceBelowDb: number
  /** e2e only: the loopback's track ends this long (ms) after it opens, as when macOS denies system audio. */
  endLoopbackAfterMs?: number
  /** e2e only: the mic's track gives digital silence (disabled) from the first to the second time (ms after it
   *  opens), as a muted or idle headset does. */
  silenceMicMs?: [number, number]
}

/**
 * Why the audio page reopened its streams: a device it uses changed, or the mic's or the loopback's track ended.
 * A loopback that keeps ending right after it opens is tried three times (core/loopback-retry.ts), then dropped:
 * the page keeps running with the mic and reports the loopback as not ok.
 */
export type AudioRestart = 'devices' | 'mic-ended' | 'loopback-ended'

/** audio page → main. */
export interface AudioPageStatus {
  state: 'starting' | 'running' | 'error'
  /** `follow`: the meeting app's mic this run was asked to open (AudioStart.follow); whether it did shows in the
   *  label. */
  mic: { label: string; deviceId: string; requested: string; follow: string | null; echoCancellation: string | boolean | null } | null
  loopback: { ok: boolean; error: string | null } | null
  error: string | null
  /** Set on the 'starting' status of a restart the page decided on itself. */
  restart?: AudioRestart | null
}

/** Voice detection for one 32 ms frame of the mic and the loopback (null: that stream isn't connected). */
export interface VadFrame {
  /** AudioContext time at the end of the frame. */
  t: number
  /** Speech probabilities. */
  me: number | null
  far: number | null
  /** Levels in dBFS (RMS, -100 for digital silence). */
  meDb: number | null
  farDb: number | null
}

export interface AudioApi {
  onStart(cb: (opts: AudioStart) => void): void
  onStop(cb: () => void): void
  ready(): void
  /** Frames in order, a burst at a time. */
  vad(frames: VadFrame[]): void
  status(status: AudioPageStatus): void
  devices(list: AudioDevice[]): void
}

export type AudioState = 'off' | 'starting' | 'running' | 'error'

/** What main knows about listening, for the tray and the settings window. */
export interface ListeningInfo {
  /** Listening (the microphone is open, or opening). */
  on: boolean
  /** Why: Listen now, or a meeting. */
  reason: 'listen-now' | 'meeting' | null
  state: AudioState
  /** The echo guard in effect. */
  method: GuardMethod
  /** Label of the microphone in use. */
  mic: string | null
  /** The chosen microphone wasn't there; another one is in use. */
  micFallback: boolean
  /** The meeting app ("Teams") whose mic is in use, with "Same as the meeting app" (S24); null otherwise. */
  micApp: string | null
  /** The far end (what the speakers play) is being heard; false while the meeting app plays on another output. */
  loopback: boolean
  /** Listening failed; or, with `micSilent`, the mic gives no sound. */
  error: string | null
  /** The mic has given no sound for a while (core/meeting-devices.ts MicSilence): timing goes on, but can't work. */
  micSilent: boolean
  /** The meeting app plays out loud on another output than the default one (S26): the mic picks up the others'
   *  voices, so voice doesn't drive turns; `error` says what to change. */
  outLoud: boolean
  /** Listening works, but without something it should have (the meeting app's devices, the loopback, an echo
   *  guard): the first of `warnings`. */
  warning: string | null
  warnings: string[]
}

/** Meetings: an allowlisted app (audio.listenToApps) using the microphone arms Turnwise. */
export interface MeetingInfo {
  /** The app of the meeting in progress, or null. */
  app: MeetingApp | null
  /** Listening was turned off for this meeting. */
  skipped: boolean
  /** Known meeting apps using the microphone right now, allowed or not. */
  micApps: MeetingApp[]
  /** 'helper': changes arrive at once; 'poll': read every 5 s (the helper couldn't run); 'off': no watcher. */
  watch: WatchMethod
  /** Why meetings can't be noticed: reading the consent store failed, or this platform has no watcher. */
  error: string | null
}

export interface OverlayApi {
  /** Stripe updates from main (about 30 per second while a turn runs, otherwise on change). */
  onState(cb: (state: StripeState) => void): void
}

/** A display as the settings window lists it, in canonicalOrder (left to right). */
export interface SettingsDisplay {
  index: number
  label: string
  /** "2560×1440 · 125% · main display" */
  detail: string
}

export interface SettingsSnapshot {
  /** process.platform, for the wording (core/platform-words.ts). */
  platform: string
  config: Config
  displays: SettingsDisplay[]
  /** Where the stripe is now; `pinned` when chosen by hand for this display setup. */
  placement: { index: number; edge: Edge; pinned: boolean } | null
  /** What the automatic rule picks for this setup. */
  automatic: { index: number; edge: Edge } | null
  listening: ListeningInfo
  meeting: MeetingInfo
  devices: AudioDevice[]
  autostart: { supported: boolean; blockedByWindows: boolean }
  /** Speed of the running preview, or null. */
  preview: number | null
  /** A problem with config.json, as shown in the tray menu. */
  notice: string | null
  /** `trace` is today's trace file. */
  paths: { config: string; logs: string; turns: string; meetings: string; trace: string }
  version: string
}

export type SettingsResult = { ok: true } | { ok: false; error: string }

export interface SettingsApi {
  get(): Promise<SettingsSnapshot | null>
  change(change: SettingsChange): Promise<SettingsResult>
  /** 1 or 4 runs the active turn budget on the stripe; null stops. */
  preview(speed: number | null): Promise<void>
  open(what: 'logs' | 'config'): Promise<void>
  /** Listening on or off (as the tray's switch). */
  listen(on: boolean): Promise<void>
  onSnapshot(cb: (snapshot: SettingsSnapshot) => void): void
  /** Voice levels, about 15 a second while listening. */
  onLevel(cb: (level: VoiceLevel) => void): void
  /** Scroll to a section ("budgets": "Edit budgets…" in the tray). */
  onSection(cb: (id: string) => void): void
}

/** What the tray panel's buttons ask for: Stop or Resume (timing on or off), a budget, the cog, Esc. */
export type PanelAction = { kind: 'listen'; on: boolean } | { kind: 'preset'; id: string } | { kind: 'settings' } | { kind: 'close' }

export interface PanelApi {
  /** What to show, whenever it changes while the panel is open. */
  onState(cb: (state: PanelState) => void): void
  /** The panel is opening with this state: draw it, then answer with `opened`. */
  onOpen(cb: (state: PanelState) => void): void
  /** The page's height (CSS px) once it has drawn the state it opens with: main fits the window and shows it. */
  opened(height: number): void
  /** The page's height (CSS px) when it changes while open: main fits the window to it. */
  size(height: number): void
  act(action: PanelAction): void
}

/** The welcome window (core/welcome.ts). */
export interface WelcomeApi {
  /** What to show; null if this isn't the welcome window. */
  get(): Promise<WelcomeInfo | null>
  /** The page has drawn: its height (CSS px), so main fits the window to it and shows it. */
  ready(height: number): void
  /** The button: saves both choices and closes the window. */
  answer(choices: WelcomeChoices): void
}

/**
 * window.tt. Each page's preload (src/preload/<page>.ts) exposes only that page's part: the stripe gets `overlay`,
 * the settings window `settings`, and so on.
 */
export interface TtApi {
  overlay: OverlayApi
  settings: SettingsApi
  panel: PanelApi
  audio: AudioApi
  welcome: WelcomeApi
}

declare global {
  interface Window {
    tt: TtApi
  }
}
