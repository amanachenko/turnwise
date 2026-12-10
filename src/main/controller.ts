// Wires the turn machine to the stripe, the tray, listening, meetings and the config. One instance per app run.
//
// Arming (core/meetings.ts): a meeting (an allowlisted app using the mic) or Listening turned on in the tray arms
// Turnwise. Armed, it listens, the stripe shows and the tray icon shows green dots (core/tray-look.ts). Voice
// starts and ends turns; there are no manual turns (until 0.3.4 a shortcut and the tray could start, reset or pause
// them). The tray panel (core/panel.ts) gets what to show only while it is open; today's numbers come from a
// DayLog of the day's turns and meetings (core/today.ts).
//
// Meetings start when a meeting app uses the mic: the consent store says so, or (S28) the app has a mic stream
// running, from the mic watcher's audio-session reports, which it sends all along.
//
// The meeting app's devices (S24, core/meeting-devices.ts): the same reports say which apps record from and play on
// which device. With "Same as the meeting app" the mic follows the meeting app's; while the app
// plays only on another output than the default one (which the loopback records), the loopback's voices don't
// count. A mic that gives no sound for a while shows as "Can't time turns". So does the meeting app playing out
// loud on that other output (S26): the mic picks up the others' voices, so voice doesn't drive turns until the app
// or Windows' output changes.
//
// Back-to-back meetings in the same app (S27, core/meeting-titles.ts): during a meeting in Teams, Chrome or Edge the
// mic watcher reports that app's window titles. When the app lets go of the mic and takes it back within the
// meeting's end delay, and the titles name another meeting, the meeting ends where the app let go and the next one
// starts where it took the mic back; timing carries on.

import { powerMonitor, screen } from 'electron'
import type { Config } from '../core/config-schema'
import { CpuAccount } from '../core/cpu-account'
import { APP_LABEL, appsUsingMic, MEETING_APPS, type MeetingApp } from '../core/meeting-apps'
import { MeetingDevices, micWarning, outLoudText, outputWarning, recordingApps, sameDevice } from '../core/meeting-devices'
import {
  arming,
  MeetingTracker,
  meetingLogEntry,
  newMeetingStats,
  othersUnknown,
  toggleListening,
  type ArmingState,
  type MeetingEvent,
  type MeetingLogEntry,
  type MeetingStats
} from '../core/meetings'
import { MeetingTitles, meetingNames, titleExes } from '../core/meeting-titles'
import { panelState, type PanelState } from '../core/panel'
import { activePreset, budgetLabel, budgetShort, budgetTotal } from '../core/presets'
import { previewView } from '../core/preview'
import { frameIntervalMs, stripeState, stripeVisible } from '../core/stripe-state'
import { listeningAction, tooltipStatus, tooltipTurn, trayIcon, type ListeningState, type TooltipInput } from '../core/tray-look'
import { TraceSampler, traceFileName, type TraceDevices, type TraceEvent, type TraceLine } from '../core/trace'
import { DayLog, dayOf, meetingSummaryText, SUMMARY_MIN_S } from '../core/today'
import { autostartEntry } from '../core/welcome'
import { isoLocal, r2, turnLogEntry, type TurnContext, type TurnLogEntry } from '../core/turn-log'
import { TurnMachine, type TurnEvent, type TurnRecord, type TurnView } from '../core/turn-machine'
import type { ListeningInfo, MeetingInfo } from '../preload/api'
import { AudioEngine, type AudioOptions } from './audio'
import type { Autostart } from './autostart'
import type { ConfigNotice, ConfigStore } from './config-store'
import { processCpu } from './cpu'
import { createMicWatcher } from './meeting-detector'
import { Overlay } from './overlay'
import { PanelWindow } from './panel-window'
import { TrayUi, type TrayActions, type TrayModel } from './tray'

const HOUSEKEEPING_MS = 1000
const TOPMOST_EVERY_MS = 2000
/** The tray panel's hidden window is built this long after start, so a click only has to show it (S21). */
const PANEL_READY_AFTER_MS = 3000
/** How often Turnwise's own CPU use is sampled during a meeting (for meetings.jsonl). */
const MEETING_CPU_EVERY_S = 10
/**
 * While voice frames come, the turn machine's clock trails ours by this much (s) between them. They come in bursts,
 * up to a quarter second after their audio (renderer/audio/capture.ts: RENDER_BUFFER_S), and each moves the
 * machine's clock to its own time; a silence timeout run on our clock could end a turn whose last words are still
 * on their way. If frames stop (the audio page reopening its streams), turns still end, this much later.
 */
const VOICE_LAG_S = 0.5

export class Controller {
  readonly overlay = new Overlay()
  readonly audio = new AudioEngine(() => this.now())
  /** Which apps use the microphone (this platform's watcher; see core/mic-watcher.ts). */
  readonly mics = createMicWatcher()
  readonly meetings = new MeetingTracker()
  /** Today's turns and meetings, for the panel's numbers and the summary after a meeting. */
  readonly day = new DayLog()
  readonly panel: PanelWindow
  private readonly machine: TurnMachine
  private readonly tray: TrayUi
  private readonly trace = new TraceSampler()
  private frameTimer: NodeJS.Timeout | null = null
  private frameMs: number | null = null
  private houseTimer: NodeJS.Timeout | null = null
  private topmostTimer: NodeJS.Timeout | null = null
  private displayTimer: NodeJS.Timeout | null = null
  private panelTimer: NodeJS.Timeout | null = null
  /** The voice trace is on (logging.trace) and Turnwise listens. */
  private tracing = false
  private notice: string | null = null
  private lastModel: TrayModel | null = null
  private previewRun: { speed: number; t0: number; overtimeS: number | undefined } | null = null
  private arm: ArmingState = { listenNow: false, meeting: false, skipped: false }
  /** The audio window was asked to listen. */
  private listening = false
  private audioWarned: string | null = null
  /** Known meeting apps using the mic now (allowed or not, never us). */
  private micApps: MeetingApp[] = []
  /** The app of the meeting in progress. */
  private meetingApp: MeetingApp | null = null
  private meetingStats: MeetingStats = newMeetingStats()
  /** `since`: when counting started (a meeting that took over from another starts a little before that). */
  private meetingCpu: { account: CpuAccount; since: number; sampledAt: number } | null = null
  /** The last turn's length since listening last started (the tooltip's "Last turn 0:45"). */
  private lastTurnS: number | null = null
  /** The meeting app's devices this meeting (S24). */
  private readonly devices = new MeetingDevices()
  /** What the trace's last 'devices' line said (JSON), so a line is written only on change. */
  private tracedDevices = ''
  /** The meeting app's mic the audio engine was last asked to follow. */
  private sentFollow: string | null = null
  /** While the meeting app plays out loud on another output than the default one (S26): why turns aren't timed. */
  private outLoud: string | null = null
  /** The meeting names the meeting app's windows showed lately (S27); in memory only. */
  private readonly titles = new MeetingTitles()

  /**
   * Test runs only (`npm run perf`): voice still flows (and costs what it costs), but drives no turns. Set it
   * before listening starts.
   */
  voiceTurns = true
  /** Test runs only (`npm run perf`): the tray icon follows a preview, as it follows a real turn. */
  trayShowsPreview = false
  /** Test runs only (`npm run perf` compares both): false keeps the over-budget tray icon from pulsing. */
  trayPulse = true
  /** Meetings shorter than this get no summary notification (e2e plays shorter ones). */
  summaryMinS = SUMMARY_MIN_S
  /** Shows a Windows notification (e2e records them instead). `summary`: the one after a meeting. */
  notifier: (title: string, content: string, summary: boolean) => void = (title, content, summary) => this.tray.notify(title, content, summary)

  /** Called for every finished turn (index.ts writes these to logs/turns.jsonl). */
  onTurnEnd: (record: TurnRecord, context: TurnContext) => void = () => {}
  /** Called when a meeting ends (logs/meetings.jsonl). */
  onMeetingEnd: (entry: MeetingLogEntry) => void = () => {}
  /** Ten voice-trace lines a second while listening with logging.trace on, and the file each goes to. */
  onTrace: (file: string, line: TraceLine | TraceEvent) => void = () => {}
  /** Called when a preview starts or ends. */
  onPreviewChange: () => void = () => {}
  /** Called when listening or a meeting starts, stops or changes state (and when the device list changes). */
  onListeningChange: () => void = () => {}
  /** Set by index.ts. */
  onQuit: () => void = () => {}
  /** `section`: scroll Settings to it ("Edit budgets…" in the tray). */
  onOpenSettings: (section?: 'budgets') => void = () => {}
  onOpenLogs: () => void = () => {}

  constructor(
    private readonly store: ConfigStore,
    readonly autostart: Autostart,
    /** False for test runs: the panel opens without taking the keyboard. */
    activate = true
  ) {
    const config = store.config
    this.machine = new TurnMachine(config.rules, false)
    // The right-click menu and the panel do the same things.
    const actions: TrayActions = {
      setPreset: (id) => this.setPreset(id),
      setListening: (on) => this.setListening(on),
      editBudgets: () => this.onOpenSettings('budgets'),
      openSettings: () => this.onOpenSettings(),
      openLogs: () => this.onOpenLogs(),
      quit: () => this.onQuit()
    }
    this.panel = new PanelWindow(actions, activate)
    this.panel.onChange = (open) => open && this.refresh()
    this.tray = new TrayUi(actions, (bounds) => this.panel.toggle(bounds))
    store.onChange((c) => this.applyConfig(c))
    store.onNotice((n) => this.showNotice(n))
    this.audio.onVad = (frame, t) => {
      if (!this.tracing) return
      const due = this.trace.due
      if (due !== null && t > due + 1e-6) this.writeTrace(due)
      this.trace.vad(frame, t)
    }
    this.audio.onFrame = (frame) => {
      this.trace.frame(frame)
      // The meeting's voices, while they drive turns (not while the meeting app plays out loud elsewhere).
      if (this.meetingApp && this.outLoud === null) {
        const s = this.meetingStats
        s.timedS += frame.dt
        if (this.audio.farMissing) s.othersOffS += frame.dt
        if (frame.me) s.speakingS += frame.dt
        if (frame.far) s.othersS += frame.dt
      }
      const events = this.machine.voice(frame)
      if (events.length > 0) this.handle(events)
    }
    this.audio.onChange = () => this.audioChanged()
    this.audio.onRestart = (why) => {
      const wallMs = Date.now()
      if (this.tracing) this.onTrace(traceFileName(wallMs), { t: isoLocal(wallMs), event: 'audio-restart', why })
    }
    this.audio.onMicSilence = (silent, quietS) => {
      const wallMs = Date.now()
      const mic = this.audio.micLabel
      if (!this.tracing) return
      this.onTrace(
        traceFileName(wallMs),
        silent ? { t: isoLocal(wallMs), event: 'mic-silent', mic, quietS: Math.round(quietS * 10) / 10 } : { t: isoLocal(wallMs), event: 'mic-sound', mic }
      )
    }
    this.mics.onChange = () => this.micsChanged()
    this.mics.onSessions = () => {
      if (this.appsOnMic().join() !== this.micApps.join()) this.micsChanged()
      this.sessionsChanged()
    }
    this.mics.onWindows = () => this.windowsChanged()
  }

  start(): void {
    this.applyConfig(this.store.config)
    const replace = (): void => {
      if (this.displayTimer) clearTimeout(this.displayTimer)
      this.displayTimer = setTimeout(() => this.placeOverlay(), 500)
    }
    screen.on('display-added', replace)
    screen.on('display-removed', replace)
    screen.on('display-metrics-changed', replace)
    powerMonitor.on('resume', replace)
    this.houseTimer = setInterval(() => {
      this.updateMeetings()
      // A held mismatch ends on time even when no new report comes.
      this.devices.tick(this.now())
      this.applyDevices()
      this.sampleMeetingCpu(false)
      this.refresh()
    }, HOUSEKEEPING_MS)
    // A hidden (faded) stripe needn't stay on top; it is put back on top when it shows again.
    this.topmostTimer = setInterval(() => {
      if (this.overlay.shown) this.overlay.reassertTopmost()
    }, TOPMOST_EVERY_MS)
    // The audio sessions all along (S28): meetings start from the meeting apps' mic streams too.
    this.mics.watchSessions(true)
    this.mics.start()
    this.panelTimer = setTimeout(() => {
      this.panelTimer = null
      this.panel.prepare()
    }, PANEL_READY_AFTER_MS)
    this.refresh()
  }

  stop(): void {
    for (const t of [this.frameTimer, this.houseTimer, this.topmostTimer]) if (t) clearInterval(t)
    for (const t of [this.displayTimer, this.panelTimer]) if (t) clearTimeout(t)
    this.frameTimer = this.houseTimer = this.topmostTimer = this.displayTimer = this.panelTimer = null
    this.setTracing(false)
    this.frameMs = null
    const t = this.now()
    for (const e of this.meetings.close(t)) this.endMeeting(t, e)
    this.mics.stop()
    this.audio.stop()
    this.panel.destroy()
    this.overlay.destroy()
    this.tray.destroy()
  }

  /** Today's turns and meetings from the logs (the tails index.ts read at start). */
  seedDay(meetings: readonly MeetingLogEntry[], turns: readonly TurnLogEntry[]): void {
    const today = dayOf(isoLocal(Date.now()))
    const ofToday = (e: { start?: unknown }): boolean => typeof e.start === 'string' && dayOf(e.start) === today
    for (const m of meetings) if (ofToday(m)) this.day.addMeeting(m)
    for (const t of turns) if (ofToday(t)) this.day.addTurn(t)
  }

  /** Opens or closes the panel by the tray icon, as a left click on it does. */
  togglePanel(): void {
    this.panel.toggle(this.tray.bounds)
  }

  // ---- actions (tray, settings, e2e) ----

  setPreset(id: string): void {
    this.store.update((c) => {
      c.activePresetId = id
    })
  }

  /**
   * Listening on or off (the tray's switch, Listen now in Settings). During a meeting, off stops listening for the
   * rest of that meeting (and hides the stripe), and on listens to it again. Outside meetings, on listens until
   * turned off.
   */
  setListening(on: boolean): void {
    this.arm = toggleListening(this.arm, on)
    this.syncListening()
  }

  get isListening(): boolean {
    return this.listening
  }

  /** Voice drives turns right now. */
  get voiceActive(): boolean {
    return this.listening && this.audio.active
  }

  /** The stripe shows and the tray icon shows green dots: in a meeting, or listening. */
  get armed(): boolean {
    return arming(this.arm).listen
  }

  listeningInfo(): ListeningInfo {
    const status = this.audio.status
    const warnings = [...this.deviceWarnings(), ...(status.warning ? [status.warning] : [])]
    return {
      on: this.listening,
      reason: arming(this.arm).reason,
      ...status,
      error: status.error ?? this.outLoud,
      outLoud: this.outLoud !== null,
      micApp: this.micApp(),
      warning: warnings[0] ?? null,
      warnings
    }
  }

  meetingInfo(): MeetingInfo {
    return { app: this.meetingApp, skipped: this.arm.skipped, micApps: [...this.micApps], watch: this.mics.method, error: this.mics.error }
  }

  /** Runs the active preset on the stripe at `speed` (1 or 4), or stops a running preview (null). `overtimeS`:
   *  how far past the budget it runs (`npm run perf` needs longer than the usual 20 s). */
  preview(speed: number | null, overtimeS?: number): void {
    this.previewRun = speed ? { speed, t0: this.now(), overtimeS } : null
    this.onPreviewChange()
    this.refresh()
  }

  get previewSpeed(): number | null {
    return this.previewRun?.speed ?? null
  }

  view(): TurnView {
    return this.machine.view(this.now())
  }

  trayModel(): TrayModel | null {
    return this.lastModel
  }

  get configNotice(): string | null {
    return this.notice
  }

  notify(title: string, content: string, summary = false): void {
    this.notifier(title, content, summary)
  }

  // ---- internals ----

  private now(): number {
    return performance.now() / 1000
  }

  private audioOptions(c: Config): AudioOptions {
    const { micDeviceId, echoGuard, vadThreshold, echoBelowDb, silenceBelowDb, speakerSound } = c.audio
    return { deviceId: micDeviceId, follow: this.followMic(c), guard: echoGuard, threshold: vadThreshold, echoBelowDb, silenceBelowDb, speakerSound }
  }

  /** Starts listening, or applies new options to it. */
  private startAudio(c: Config): void {
    const opts = this.audioOptions(c)
    this.sentFollow = opts.follow
    this.audio.start(opts)
  }

  /** With "Same as the meeting app": the meeting app's mic, once it's known. */
  private followMic(c: Config): string | null {
    return c.audio.micDeviceId === 'meeting' ? this.devices.mic : null
  }

  // ---- the meeting app's devices (S24) ----

  private sessionsChanged(): void {
    const meeting = this.meetings.current
    if (this.listening && meeting) this.devices.update(this.now(), this.mics.sessions, meeting.apps, (key) => this.mics.isSelf(key))
    this.applyDevices()
  }

  /**
   * Opens the meeting app's mic if it changed, and leaves the loopback out while the app plays elsewhere. While it
   * plays out loud there, voice stops driving turns, whatever the settings: the echo cancellation can't take the
   * others' voices out either (it cancels what the default output plays).
   */
  private applyDevices(): void {
    if (!this.listening) return
    const c = this.store.config
    // Only when the mic to follow changed (a start also cuts a retry's wait short); the page keeps a mic that is
    // already the one.
    if (this.followMic(c) !== this.sentFollow) this.startAudio(c)
    this.audio.setIgnoreFar(c.audio.speakerSound && this.devices.mismatch !== null)
    const loud = this.devices.outLoud
    const app = this.devices.app
    const outLoud = loud && app ? outLoudText(app, loud) : null
    if (outLoud !== this.outLoud) {
      this.outLoud = outLoud
      this.audioChanged()
    }
    this.traceDevices()
  }

  /** The mic in use isn't the meeting app's, or the app plays on another output: what to say. */
  private deviceWarnings(): string[] {
    const app = this.devices.app
    if (!app || !this.listening || this.audio.status.state !== 'running') return []
    const c = this.store.config
    const out: string[] = []
    const appMic = this.devices.mic
    const inUse = this.audio.micLabel
    if (appMic && inUse && !sameDevice(inUse, appMic)) {
      if (c.audio.micDeviceId !== 'meeting') out.push(micWarning(app, appMic, inUse, 'chosen'))
      else if (this.audio.followed === appMic) out.push(micWarning(app, appMic, inUse, 'missing'))
    }
    // Out loud, "Can't time turns" says it all.
    if (c.audio.speakerSound && this.devices.mismatch && this.outLoud === null) out.push(outputWarning(app, this.devices.mismatch))
    return out
  }

  /** "Teams" while the mic in use is the meeting app's because of "Same as the meeting app". */
  private micApp(): string | null {
    const app = this.devices.app
    const appMic = this.devices.mic
    const inUse = this.audio.micLabel
    if (!app || !appMic || !inUse || this.store.config.audio.micDeviceId !== 'meeting') return null
    return sameDevice(inUse, appMic) ? APP_LABEL[app] : null
  }

  /** A 'devices' line in the voice trace when what it says changed. */
  private traceDevices(): void {
    if (!this.tracing) return
    const report = this.mics.sessions
    const d: TraceDevices = {
      mic: this.audio.micLabel,
      requested: this.store.config.audio.micDeviceId,
      follow: this.followMic(this.store.config),
      app: this.devices.app,
      appMics: this.devices.mics.map((m) => m.name),
      appOutputs: this.devices.outputs.map((o) => o.name),
      defaultOutput: report?.defaultRender?.name ?? null,
      mismatch: this.devices.mismatch !== null,
      outLoud: this.outLoud !== null
    }
    const key = JSON.stringify(d)
    if (key === this.tracedDevices) return
    this.tracedDevices = key
    const wallMs = Date.now()
    this.onTrace(traceFileName(wallMs), { t: isoLocal(wallMs), event: 'devices', ...d })
  }

  private applyConfig(c: Config): void {
    this.machine.setRules(c.rules)
    if (this.listening) this.startAudio(c)
    // Until the user has chosen (the welcome window, Settings), Windows' entry is left alone.
    this.autostart.apply(autostartEntry(c))
    this.placeOverlay()
    // The allowlist decides whether a meeting is on.
    this.updateMeetings()
    this.syncListening()
  }

  /** Opens or closes the microphone to match the arming, and starts or stops the trace with it. */
  private syncListening(): void {
    const listen = arming(this.arm).listen
    if (listen !== this.listening) {
      this.listening = listen
      if (listen) {
        this.lastTurnS = null
        this.startAudio(this.store.config)
      } else {
        this.audio.stop()
        this.audio.setIgnoreFar(false)
        this.devices.forgetOutput()
        this.outLoud = null
        this.tracedDevices = ''
      }
    }
    this.setTracing(this.listening && this.store.config.logging.trace)
    this.sessionsChanged()
    this.audioChanged()
  }

  /** Starts or stops the voice trace; stopping writes the line still open. */
  private setTracing(on: boolean): void {
    if (on === this.tracing) return
    const due = this.trace.due
    if (!on && due !== null) this.writeTrace(due)
    this.trace.reset()
    this.tracing = on
  }

  /** Writes the trace line for the 100 ms of audio that end at `end` (our clock). */
  private writeTrace(end: number): void {
    const wallMs = Date.now() - (this.now() - end) * 1000
    const line = this.trace.take(wallMs, this.machine.view(end).phase)
    if (line) this.onTrace(traceFileName(wallMs), line)
  }

  /**
   * Lets voice drive turns while listening works, and the meeting app doesn't play out loud elsewhere. A turn running
   * when that stops ends there (listen-off).
   */
  private applyListening(): void {
    this.handle(this.machine.setListening(this.now(), this.voiceActive && this.voiceTurns && this.outLoud === null))
  }

  private audioChanged(): void {
    const { state, error, micSilent } = this.audio.status
    const problem = error ?? this.outLoud
    if (this.listening && (state === 'error' || micSilent || this.outLoud) && problem && problem !== this.audioWarned) {
      this.audioWarned = problem
      this.notify("Turnwise can't time turns", micSilent ? `${problem} Is it muted, or not the mic your meeting uses?` : problem)
    }
    if ((state === 'running' && !micSilent && !this.outLoud) || !this.listening) this.audioWarned = null
    this.traceDevices()
    this.applyListening()
    this.onListeningChange()
  }

  // ---- meetings ----

  /**
   * The known meeting apps using the mic, never us: those the consent store lists, and (S28) those with a mic
   * stream running. After a Windows update (build 26300) the consent store stopped noting mic use; the streams
   * tell the same, a fraction of a second later.
   */
  private appsOnMic(): MeetingApp[] {
    const isSelf = (key: string): boolean => this.mics.isSelf(key)
    const apps = new Set([...appsUsingMic(this.mics.keys, isSelf), ...recordingApps(this.mics.sessions, isSelf)])
    return MEETING_APPS.filter((a) => apps.has(a))
  }

  private micsChanged(): void {
    this.micApps = this.appsOnMic()
    this.updateMeetings()
    this.onListeningChange()
    this.refresh()
  }

  /** The meeting app's windows changed: what they name now goes to the titles, which may settle a retake. */
  private windowsChanged(): void {
    this.titles.see(this.now(), meetingNames(this.meetingApp, this.mics.windows ?? []))
    this.updateMeetings()
  }

  /**
   * Feeds the allowed apps using the mic to the tracker; also runs every second, so a meeting ends on time. When
   * one meeting app hands over to another, the end and the next start come together: timing carries on. So they do
   * when the meeting's app took the mic back and its titles name the next meeting.
   */
  private updateMeetings(): void {
    const allow = this.store.config.audio.listenToApps
    const t = this.now()
    const events = this.meetings.update(t, this.micApps.filter((a) => allow[a]))
    const retake = this.meetings.retake
    const verdict = retake ? this.titles.verdict(retake.off, retake.on, t) : 'wait'
    if (verdict === 'same') this.meetings.settle()
    const split = verdict === 'next' ? this.meetings.split() : []
    if (retake && split.length > 0) this.traceSplit(retake.on - retake.off)
    for (const e of [...events, ...split]) {
      if (e.type === 'start') {
        // The next meeting in the same app keeps the titles: they're what told it apart.
        if (!split.includes(e)) this.titles.reset()
        this.meetingApp = e.meeting.apps[0] ?? null
        this.meetingStats = newMeetingStats()
        this.devices.reset()
        this.meetingCpu = { account: new CpuAccount(Date.now(), processCpu()), since: t, sampledAt: t }
        this.arm = { ...this.arm, meeting: true, skipped: false }
      } else this.endMeeting(t, e)
    }
    if (events.length + split.length > 0) this.syncListening()
    // Only the meeting app's windows, and only while its titles can name meetings; none are kept after the meeting.
    if (!this.meetingApp) this.titles.reset()
    this.mics.watchWindows(titleExes(this.meetingApp))
  }

  /** The voice trace notes a split (no titles: they're never written anywhere). */
  private traceSplit(gapS: number): void {
    if (!this.tracing || !this.meetingApp) return
    const wallMs = Date.now()
    this.onTrace(traceFileName(wallMs), { t: isoLocal(wallMs), event: 'meeting-split', app: this.meetingApp, gapS: r2(gapS) })
  }

  private endMeeting(t: number, e: MeetingEvent): void {
    if (e.type !== 'end') return
    // A turn still running ends with the meeting, and counts as part of it.
    this.handle(this.machine.stop(t, 'meeting-ended'))
    this.sampleMeetingCpu(true)
    const cpuS = this.meetingCpu?.account.cpuS
    const spanS = this.meetingCpu ? t - this.meetingCpu.since : 0
    this.meetingStats.cpuPct = cpuS !== undefined && spanS >= 1 ? (cpuS / spanS) * 100 : null
    this.meetingCpu = null
    const entry = meetingLogEntry(e.meeting, e.end, e.endedBy, this.meetingStats, { mono: t, wallMs: Date.now() })
    this.day.addMeeting(entry)
    this.onMeetingEnd(entry)
    if (this.store.config.notify.meetingSummary) {
      const text = meetingSummaryText(this.day.summary(entry), APP_LABEL[entry.app], this.summaryMinS)
      if (text) this.notify(text.title, text.content, true)
    }
    this.meetingApp = null
    this.devices.reset()
    this.arm = { ...this.arm, meeting: false, skipped: false }
  }

  /** Adds up Turnwise's CPU use during a meeting, every MEETING_CPU_EVERY_S (or now). */
  private sampleMeetingCpu(now: boolean): void {
    const m = this.meetingCpu
    const t = this.now()
    if (!m || (!now && t - m.sampledAt < MEETING_CPU_EVERY_S)) return
    m.account.sample(processCpu())
    m.sampledAt = t
  }

  // ---- placement, notices ----

  private placeOverlay(): void {
    const c = this.store.config
    this.overlay.place(c.placement.overrides, c.stripe.excludeFromCapture)
    this.refresh()
  }

  private showNotice(n: ConfigNotice | null): void {
    this.notice = n?.short ?? null
    if (n) this.notify('Turnwise settings', n.detail)
    this.refresh()
  }

  // ---- turns and the stripe ----

  private context(t: number): TurnContext {
    const c = this.store.config
    const preset = activePreset(c.presets, c.activePresetId)
    return {
      presetId: preset.id,
      zones: { ...preset.zones },
      rules: { ...c.rules },
      app: this.meetingApp,
      clock: { mono: t, wallMs: Date.now() }
    }
  }

  private emitEnds(events: TurnEvent[]): void {
    for (const e of events) {
      if (e.type !== 'end') continue
      this.lastTurnS = e.record.durationS
      if (this.meetingApp) {
        this.meetingStats.turns++
        this.meetingStats.talkS += e.record.durationS
      }
      const context = this.context(this.now())
      this.day.addTurn(turnLogEntry(e.record, context))
      this.onTurnEnd(e.record, context)
    }
  }

  private handle(events: TurnEvent[]): void {
    // A real turn takes the stripe back from a preview.
    if (events.some((e) => e.type === 'start')) this.stopPreview()
    this.emitEnds(events)
    this.refresh()
  }

  private stopPreview(): void {
    if (!this.previewRun) return
    this.previewRun = null
    this.onPreviewChange()
  }

  private refresh(): void {
    const t = this.now()
    this.emitEnds(this.machine.tick(this.voiceActive ? t - VOICE_LAG_S : t))
    const c = this.store.config
    if (this.meetingApp && this.voiceActive && this.outLoud === null) this.meetingStats.listened = true
    const preset = activePreset(c.presets, c.activePresetId)
    const view = this.machine.view(t)
    let shown = view
    let speed = 1
    if (this.previewRun) {
      const p = previewView(preset.zones, this.previewRun.speed, t - this.previewRun.t0, view.listening, this.previewRun.overtimeS)
      if (p) {
        shown = p
        speed = this.previewRun.speed
      } else this.stopPreview()
    }
    const visible = stripeVisible(shown, this.armed, shown !== view)
    this.overlay.send({ ...stripeState(shown, preset.zones, c.stripe, speed), visible })
    this.lastModel = this.model(this.trayShowsPreview ? shown : view, c)
    this.tray.update(this.lastModel)
    if (this.panel.isOpen) this.panel.update(this.panelModel(view, c))
    this.animate(frameIntervalMs(shown, preset.zones, c.stripe, speed))
  }

  /** Redraws every `ms` while the stripe moves (core/stripe-state.ts: FRAME_MS); null stops. */
  private animate(ms: number | null): void {
    if (ms === this.frameMs) return
    if (this.frameTimer) clearInterval(this.frameTimer)
    this.frameTimer = ms === null ? null : setInterval(() => this.refresh(), ms)
    this.frameMs = ms
  }

  private listeningState(): ListeningState {
    const L = this.listeningInfo()
    if (!L.on) return 'off'
    // A mic that gives no sound, or picks up the others from a meeting app playing out loud: timing can't work.
    if (L.state === 'error' || L.micSilent || L.outLoud) return 'error'
    return this.voiceActive ? 'on' : 'starting'
  }

  private model(view: TurnView, c: Config): TrayModel {
    const preset = activePreset(c.presets, c.activePresetId)
    const info = this.listeningInfo()
    const listening = this.listeningState()
    const meeting = this.meetings.current
    const t = this.now()
    const tooltip: TooltipInput = {
      listening,
      error: info.error,
      app: this.meetingApp ? APP_LABEL[this.meetingApp] : null,
      skipped: this.arm.meeting && this.arm.skipped,
      sinceS: meeting ? t - meeting.start : null,
      appsChosen: MEETING_APPS.some((a) => c.audio.listenToApps[a]),
      view,
      zones: preset.zones,
      lastTurnS: this.lastTurnS,
      budget: `${preset.name} ${budgetTotal(preset)}`
    }
    return {
      icon: trayIcon(view, preset.zones, listening, c.stripe.escalation, this.trayPulse),
      style: c.tray.icon,
      status: tooltipStatus(tooltip),
      turn: tooltipTurn(tooltip),
      listening: { action: listeningAction(this.arm), problem: info.on ? (info.error ?? info.warning) : null },
      budgets: c.presets.map((p) => ({
        id: p.id,
        label: budgetLabel(p),
        short: budgetShort(p),
        zones: { ...p.zones },
        active: p.id === preset.id
      })),
      notice: this.notice
    }
  }

  /** What the panel shows (core/panel.ts). */
  private panelModel(view: TurnView, c: Config): PanelState {
    const preset = activePreset(c.presets, c.activePresetId)
    const info = this.listeningInfo()
    const meeting = this.meetings.current
    const today = dayOf(isoLocal(Date.now()))
    const last = this.day.lastMeeting(today)
    // Why timing failed (the status line says only that it did), or the warnings; a settings problem.
    const problems = [...(info.on ? (info.error ? [info.error] : info.warnings) : []), ...(this.notice ? [this.notice] : [])]
    return panelState({
      listening: this.listeningState(),
      arm: this.arm,
      app: this.meetingApp ? APP_LABEL[this.meetingApp] : null,
      sinceS: meeting ? this.now() - meeting.start : null,
      view,
      lastTurnS: this.lastTurnS,
      preset,
      iconStyle: c.tray.icon,
      budgets: c.presets.map((p) => ({ preset: p, label: budgetLabel(p) })),
      appsChosen: MEETING_APPS.some((a) => c.audio.listenToApps[a]),
      problems,
      today: this.day.stats(today, this.meetingApp ? { ...this.meetingStats, othersOff: othersUnknown(this.meetingStats) } : null),
      last,
      lastApp: last ? APP_LABEL[last.entry.app] : null
    })
  }
}
