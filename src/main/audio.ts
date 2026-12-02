// Listening. A hidden window (renderer/audio) runs the microphone and the system loopback (unless the speaker sound
// is off: audio.speakerSound) through voice detection; this side merges the two into turn-machine frames (core/voice-mixer.ts) on the main clock. Frames
// come a burst at a time, up to a quarter second after their audio (renderer/audio/capture.ts: RENDER_BUFFER_S).
// The window exists only while listening, so the microphone is released as soon as listening stops.
// From S24 it can open the meeting app's mic (`follow`), leave the loopback out of the turns while the meeting app
// plays on another output (`setIgnoreFar`), and notices a mic that gives no sound (core/meeting-devices.ts).

import { BrowserWindow, ipcMain, type IpcMainEvent } from 'electron'
import { micSilentText, MicSilence } from '../core/meeting-devices'
import { micChoice } from '../core/platform-words'
import type { VoiceFrame } from '../core/turn-machine'
import { ClockMap, guardMethod, VoiceMixer, voiceParams, type EchoGuard, type VoiceLevel } from '../core/voice-mixer'
import type { AudioDevice, AudioPageStatus, AudioRestart, AudioStart, AudioState, ListeningInfo, VadFrame } from '../preload/api'
import { preloadPath, rendererUrl } from './app-protocol'
import { allowMedia } from './guard'
import { enableLoopbackCapture } from './loopback'

export interface AudioOptions {
  deviceId: string
  guard: EchoGuard
  /** Speech probability threshold (the sensitivity setting). */
  threshold: number
  /** audio.echoBelowDb */
  echoBelowDb: number
  /** audio.silenceBelowDb */
  silenceBelowDb: number
  /** audio.speakerSound: open the loopback (what the speakers play) to tell when others talk. */
  speakerSound: boolean
  /** With deviceId 'meeting': the name of the meeting app's mic, to open that one (AudioStart.follow). */
  follow: string | null
}

const RESTARTS: readonly AudioRestart[] = ['devices', 'mic-ended', 'loopback-ended']

/** After the audio process dies: wait this long before each new try, then give up until listening restarts. */
const RETRY_MS = [2000, 10_000, 30_000]

/** What the engine knows; the controller adds the rest (the meeting app's devices and the warnings about them). */
export type AudioStatus = Omit<ListeningInfo, 'on' | 'reason' | 'micApp' | 'warnings' | 'outLoud'>

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const numOrNull = (v: unknown): v is number | null => v === null || num(v)

function isVadFrame(f: unknown): f is VadFrame {
  const v = f as VadFrame | null
  return (
    typeof v === 'object' && v !== null && num(v.t) && numOrNull(v.me) && numOrNull(v.far) && numOrNull(v.meDb) && numOrNull(v.farDb)
  )
}

export class AudioEngine {
  /** Merged voice frames, timed on the main clock. */
  onFrame: (frame: VoiceFrame) => void = () => {}
  /** Each frame's speech probabilities and levels as they arrive, with the frame's end on the main clock (for the
   *  voice trace). */
  onVad: (frame: VadFrame, t: number) => void = () => {}
  /** The status or the device list changed. */
  onChange: () => void = () => {}
  /** The audio page reopened its streams by itself (for the voice trace). */
  onRestart: (why: AudioRestart) => void = () => {}
  /** e2e only: makes the loopback end this long (ms) after it opens (AudioStart.endLoopbackAfterMs). Read when
   *  listening starts. */
  testEndLoopbackAfterMs: number | null = null
  /** e2e only: the mic gives digital silence over this span (ms after it opens; AudioStart.silenceMicMs). */
  testSilenceMicMs: [number, number] | null = null
  /** The mic went silent (no sound for MicSilence's time) or gave sound again, after `quietS` (for the trace). */
  onMicSilence: (silent: boolean, quietS: number) => void = () => {}
  /** Notices a mic that gives no sound; e2e shortens its time. */
  readonly silence = new MicSilence()

  private win: BrowserWindow | null = null
  private opts: AudioOptions | null = null
  private page: AudioPageStatus | null = null
  private state: AudioState = 'off'
  private error: string | null = null
  /** This window has been running; a restart (device change) keeps listening alive meanwhile. */
  private wasRunning = false
  private mixer = new VoiceMixer(voiceParams(), 'none', false)
  private readonly clock = new ClockMap()
  private deviceList: AudioDevice[] = []
  private retries = 0
  private retryTimer: NodeJS.Timeout | null = null
  /** The meeting app plays on another output: the loopback's voices don't count (controller.ts). */
  private ignoreFar = false

  constructor(private readonly now: () => number) {
    enableLoopbackCapture()
    const own = (e: IpcMainEvent): boolean => this.win !== null && !this.win.isDestroyed() && e.sender === this.win.webContents
    ipcMain.on('audio:ready', (e) => {
      if (own(e)) this.sendStart()
    })
    ipcMain.on('audio:vad', (e, list: unknown) => {
      if (!own(e) || !Array.isArray(list)) return
      const frames = list.filter(isVadFrame)
      // The whole burst arrived now; its last frame is the least late, and tells the clocks apart best.
      const now = this.now()
      for (const { t } of frames) this.clock.observe(t, now)
      for (const frame of frames) {
        const { t, me, far, meDb } = frame
        const local = this.clock.toLocal(t)
        this.onVad(frame, local)
        // The loopback first: a mic frame goes out once the loopback has caught up with it.
        if (far !== null && !this.ignoreFar) this.emit(this.mixer.far(t, far))
        if (me !== null) this.emit(this.mixer.me(t, me, meDb))
        if (meDb !== null && this.state === 'running') {
          const change = this.silence.frame(local, meDb)
          if (change) {
            this.onMicSilence(change === 'silent', this.silence.quietFor(local))
            this.onChange()
          }
        }
      }
    })
    ipcMain.on('audio:status', (e, status: AudioPageStatus) => {
      if (own(e)) this.onPageStatus(status)
    })
    ipcMain.on('audio:devices', (e, list: unknown) => {
      if (!own(e) || !Array.isArray(list)) return
      this.deviceList = list
        .filter((d): d is AudioDevice => typeof d?.id === 'string' && typeof d?.label === 'string' && d.id !== '')
        .map(({ id, label }) => ({ id, label }))
      this.onChange()
    })
  }

  /** Inputs seen the last time the audio window listed them (kept after listening stops). */
  get devices(): AudioDevice[] {
    return this.deviceList
  }

  /** The hidden audio window exists (and so may hold the microphone). */
  get windowOpen(): boolean {
    return this.win !== null && !this.win.isDestroyed()
  }

  get level(): VoiceLevel {
    return this.mixer.level
  }

  /** Voice frames are flowing, or will again shortly (a restart after a device change). */
  get active(): boolean {
    return this.state === 'running' || (this.state === 'starting' && this.wasRunning)
  }

  /** The label of the mic the audio page opened (Chromium's), while it has one. */
  get micLabel(): string | null {
    return this.page?.mic?.label ?? null
  }

  /** The name of the meeting app's mic the running streams were asked to open (AudioStart.follow). */
  get followed(): string | null {
    return this.state === 'running' ? (this.page?.mic?.follow ?? null) : null
  }

  /** The others' voices count: the loopback runs and isn't left out (not with the speaker sound off, the loopback
   *  failing, or the meeting app on another output). */
  get farCounted(): boolean {
    return this.state === 'running' && this.page?.loopback?.ok === true && !this.ignoreFar
  }

  /** Running without them. Not while starting: the page opens the mic, and its frames flow, before the loopback. */
  get farMissing(): boolean {
    return this.state === 'running' && !this.farCounted
  }

  get status(): AudioStatus {
    const mic = this.page?.mic ?? null
    const loopback = this.farCounted
    const method = this.mixer.guard
    let warning: string | null = null
    if (this.state === 'running') {
      if (!loopback && this.page?.loopback?.error) {
        warning = `Can't detect other voices (${this.page.loopback.error}). Turns won't end early when someone else talks.`
      } else if (method === 'none' && this.opts?.guard !== 'off') {
        warning =
          this.opts?.guard === 'gate' && !this.opts.speakerSound
            ? 'The gate needs the speaker sound, which is off: sound from the speakers may start turns. A headset avoids that.'
            : 'No echo guard is available: sound from the speakers may start turns. A headset avoids that.'
      }
    }
    const micSilent = this.state === 'running' && this.silence.silent
    return {
      state: this.state,
      method,
      mic: mic?.label ?? null,
      // 'meeting' opens whichever mic the meeting app uses (or the communications one): never a fallback.
      micFallback: mic !== null && mic.requested !== 'meeting' && mic.deviceId !== mic.requested,
      loopback,
      error: this.state === 'error' ? this.error : micSilent ? micSilentText(mic?.label ?? null) : null,
      micSilent,
      warning
    }
  }

  /** While the meeting app plays only on another output, the loopback's voices don't count: turns end on silence,
   *  as with the speaker sound off. The loopback stays open, so it counts again at once when the app comes back. */
  setIgnoreFar(on: boolean): void {
    if (on === this.ignoreFar) return
    this.ignoreFar = on
    this.applyMixer()
    this.onChange()
  }

  /** Starts listening, or applies new options to a running pipeline (reopening the streams if needed). */
  start(opts: AudioOptions): void {
    const prev = this.opts
    this.opts = { ...opts }
    if (!this.win) {
      if (this.retryTimer) clearTimeout(this.retryTimer)
      this.retryTimer = null
      this.retries = 0
      this.create()
      return
    }
    const same =
      prev &&
      prev.deviceId === opts.deviceId &&
      prev.follow === opts.follow &&
      prev.guard === opts.guard &&
      prev.silenceBelowDb === opts.silenceBelowDb &&
      prev.speakerSound === opts.speakerSound
    if (same) this.applyMixer()
    else this.sendStart()
  }

  stop(): void {
    this.opts = null
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
    this.retries = 0
    this.closeWindow()
    this.state = 'off'
    this.error = null
    this.onChange()
  }

  private create(): void {
    const opts = this.opts
    if (!opts) return
    this.reset('starting')
    this.mixer = new VoiceMixer(voiceParams(opts.threshold, opts.echoBelowDb), 'none', false)
    const win = new BrowserWindow({
      show: false,
      width: 320,
      height: 200,
      skipTaskbar: true,
      title: 'Turnwise audio',
      webPreferences: {
        preload: preloadPath('audio'),
        sandbox: true,
        contextIsolation: true,
        // Hidden windows are throttled by default; voice detection must keep real time.
        backgroundThrottling: false
      }
    })
    // The only page that gets the microphone and the speaker loopback (guard.ts).
    allowMedia(win.webContents)
    win.webContents.on('render-process-gone', (_e, details) => this.fail(`The audio process stopped (${details.reason}).`))
    win.webContents.on('did-fail-load', (_e, code, description) => this.fail(`The audio page didn't load (${code} ${description}).`))
    this.win = win
    void win.loadURL(rendererUrl('audio'))
    this.onChange()
  }

  private reset(state: AudioState): void {
    this.state = state
    this.error = null
    this.page = null
    this.wasRunning = false
    this.clock.reset()
    this.silence.reset()
  }

  private closeWindow(): void {
    const win = this.win
    this.win = null
    if (win && !win.isDestroyed()) win.destroy()
    this.reset(this.state)
    this.mixer = new VoiceMixer(voiceParams(), 'none', false)
  }

  private fail(message: string): void {
    if (!this.win) return
    this.closeWindow()
    this.state = 'error'
    this.error = message
    this.onChange()
    const wait = RETRY_MS[this.retries]
    if (this.opts && wait !== undefined) {
      this.retries++
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null
        if (this.opts && !this.win) this.create()
      }, wait)
    }
  }

  private sendStart(): void {
    const opts = this.opts
    const win = this.win
    if (!opts || !win || win.isDestroyed()) return
    const start: AudioStart = {
      platform: process.platform,
      deviceId: micChoice(process.platform, opts.deviceId),
      follow: opts.follow,
      processing: opts.guard === 'auto' ? 'aec' : 'raw',
      // Off: the page never asks for the loopback; turns end on silence alone (core/voice-mixer.ts).
      loopback: opts.speakerSound,
      silenceBelowDb: opts.silenceBelowDb
    }
    if (this.testEndLoopbackAfterMs !== null) start.endLoopbackAfterMs = this.testEndLoopbackAfterMs
    if (this.testSilenceMicMs !== null) start.silenceMicMs = this.testSilenceMicMs
    win.webContents.send('audio:start', start)
  }

  private onPageStatus(s: AudioPageStatus): void {
    if (s.state === 'starting' && s.restart && RESTARTS.includes(s.restart)) this.onRestart(s.restart)
    // Another mic, or the same one reopened: the silence clock starts again with its first frame.
    if (s.state !== 'running' || s.mic?.deviceId !== this.page?.mic?.deviceId) {
      if (this.silence.silent) this.onMicSilence(false, 0)
      this.silence.reset()
    }
    this.page = s
    this.state = s.state
    this.error = s.error
    if (s.state === 'running') {
      this.wasRunning = true
      this.retries = 0
    }
    if (s.state === 'error') this.wasRunning = false
    this.applyMixer()
    this.onChange()
  }

  private applyMixer(): void {
    const opts = this.opts
    if (!opts) return
    const loopback = this.farCounted
    const method = guardMethod(opts.guard, this.page?.mic?.echoCancellation, loopback)
    this.emit(this.mixer.configure(voiceParams(opts.threshold, opts.echoBelowDb), method, loopback))
  }

  private emit(frames: VoiceFrame[]): void {
    for (const f of frames) this.onFrame({ ...f, t: this.clock.toLocal(f.t) })
  }
}
