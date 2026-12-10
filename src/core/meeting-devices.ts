// The meeting app's own devices (S24). Meeting apps keep their own device choice; Windows' defaults can point
// somewhere else, e.g. at a Bluetooth headset that connected but isn't used for the call (seen in use: an idle
// headset was timed for an hour while the meeting app used another mic). The mic watcher's helper reports which apps have
// audio streams running on which device (Windows audio sessions); this decides from that report:
// - which mic the meeting app uses, so "Same as the meeting app" (audio.micDeviceId 'meeting') opens that one;
// - whether the meeting app plays on the default output, which the loopback records (Electron can only record
//   that one). When it plays only elsewhere, the others' voices can't be counted;
// - and whether that elsewhere is out loud (S26): laptop speakers, a display's. Then the mic picks up the others'
//   voices, and nothing can tell them from mine: neither the loopback, nor the mic's echo cancellation, which
//   cancels only what the default output plays. Seen in use: a Bluetooth headset left on the table, still the
//   default output, while Teams used the laptop's mic and speakers; the others' voices made long turns. Turnwise
//   doesn't time turns then (controller.ts), and says what to change.
// Pure (unit-tested): reports and times in, decisions and words out.

import { APP_LABEL, identifyApp, keyForExe, MEETING_APPS, type MeetingApp } from './meeting-apps'

/** An input as the audio page lists it (preload/api.ts AudioDevice). */
interface Input {
  id: string
  label: string
}

/** An audio endpoint as Windows names it (PKEY_Device_FriendlyName), e.g. "Microphone Array (Contoso(R) Audio)". */
export interface AudioEndpoint {
  id: string
  name: string
  /** Windows' EndpointFormFactor (PKEY_AudioEndpoint_FormFactor), when it says: see FORM. */
  formFactor?: number
  /** The physical device it is part of (PKEY_Device_ContainerId, "{...}"), when Windows says: a headset's mic and
   *  earphones share one; the computer's own devices have COMPUTER_CONTAINER. */
  container?: string
}

/** Windows' EndpointFormFactor values Turnwise looks at. Speakerphones say they are handsets. */
export const FORM = { speakers: 1, lineLevel: 2, headphones: 3, headset: 5, handset: 6, passthrough: 7, spdif: 8, display: 9 } as const

/** Outputs that play into the room: speakers, line out and digital outs (to an amplifier), a display's speakers.
 *  Not headphones, headsets or handsets; nor a network device (remote desktop) or an unknown one. */
const OUT_LOUD_FORMS: ReadonlySet<number> = new Set([FORM.speakers, FORM.lineLevel, FORM.passthrough, FORM.spdif, FORM.display])

/** The container of the devices built into the computer: a laptop's speakers and mic share it. */
export const COMPUTER_CONTAINER = '{00000000-0000-0000-ffff-ffffffffffff}'

/**
 * Whether what `output` plays can reach a mic: it plays into the room, and isn't part of the same external device as
 * one of the meeting app's `mics` (USB headsets often call their earphones speakers; a speakerphone cancels its own
 * echo). Unknown (no form factor): no, so nothing changes without one.
 */
export function outLoud(output: AudioEndpoint, mics: readonly AudioEndpoint[]): boolean {
  if (output.formFactor === undefined || !OUT_LOUD_FORMS.has(output.formFactor)) return false
  const box = output.container?.toLowerCase()
  return !(box && box !== COMPUTER_CONTAINER && mics.some((m) => m.container?.toLowerCase() === box))
}

/** An audio stream running right now: an app playing on an output, or recording from an input. */
export interface AudioSession {
  flow: 'render' | 'capture'
  device: AudioEndpoint
  pid: number
  /** The process's exe path, then its parent's and so on (Teams plays through msedgewebview2.exe, its child). */
  exes: string[]
}

/** The helper's report (src/helper/mic-watch.cs, an `audio` line). */
export interface AudioSessionReport {
  /** The default output: the one Electron's loopback records. */
  defaultRender: AudioEndpoint | null
  defaultCapture: AudioEndpoint | null
  communicationsCapture: AudioEndpoint | null
  /** Running streams only. */
  sessions: AudioSession[]
}

export const EMPTY_SESSION_REPORT: AudioSessionReport = { defaultRender: null, defaultCapture: null, communicationsCapture: null, sessions: [] }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function endpoint(v: unknown): AudioEndpoint | null {
  if (!isObj(v) || typeof v.id !== 'string' || typeof v.name !== 'string') return null
  const ep: AudioEndpoint = { id: v.id, name: v.name }
  if (typeof v.formFactor === 'number' && Number.isInteger(v.formFactor)) ep.formFactor = v.formFactor
  if (typeof v.container === 'string' && v.container !== '') ep.container = v.container
  return ep
}

/** Reads the JSON of the helper's `audio` line; null if it isn't a report. Malformed sessions are left out. */
export function parseSessionReport(json: string): AudioSessionReport | null {
  let v: unknown
  try {
    v = JSON.parse(json)
  } catch {
    return null
  }
  if (!isObj(v) || !Array.isArray(v.sessions)) return null
  const sessions: AudioSession[] = []
  for (const s of v.sessions) {
    if (!isObj(s)) continue
    const device = endpoint(s.device)
    const exes = Array.isArray(s.exes) ? s.exes.filter((e): e is string => typeof e === 'string') : []
    if ((s.flow !== 'render' && s.flow !== 'capture') || !device || typeof s.pid !== 'number' || exes.length === 0) continue
    sessions.push({ flow: s.flow, device, pid: s.pid, exes })
  }
  return {
    defaultRender: endpoint(v.defaultRender),
    defaultCapture: endpoint(v.defaultCapture),
    communicationsCapture: endpoint(v.communicationsCapture),
    sessions
  }
}

/**
 * Whose stream it is: the first exe up the process chain that is Turnwise itself or a known meeting app. Up the
 * chain because Teams plays and records through msedgewebview2.exe; the process's own exe first, so a browser that
 * a meeting app happened to start counts as the browser.
 */
export function sessionApp(s: AudioSession, isSelf: (key: string) => boolean): MeetingApp | 'self' | null {
  for (const exe of s.exes) {
    const key = keyForExe(exe)
    if (isSelf(key)) return 'self'
    const app = identifyApp(key)
    if (app) return app
  }
  return null
}

/**
 * The meeting apps recording from a mic right now (a capture stream running), once each, in MEETING_APPS order;
 * never Turnwise. A meeting starts from these as it does from the consent store (S28): after a Windows update
 * (build 26300, 2026-12) the consent store stopped noting when apps use the mic.
 */
export function recordingApps(report: AudioSessionReport | null, isSelf: (key: string) => boolean): MeetingApp[] {
  const found = new Set<MeetingApp>()
  for (const s of report?.sessions ?? []) {
    if (s.flow !== 'capture') continue
    const app = sessionApp(s, isSelf)
    if (app && app !== 'self') found.add(app)
  }
  return MEETING_APPS.filter((a) => found.has(a))
}

export interface AppDevices {
  app: MeetingApp
  /** Inputs it records from, and outputs it plays on, right now (each once, in the report's order). */
  mics: AudioEndpoint[]
  outputs: AudioEndpoint[]
}

/**
 * The devices of the meeting's app: the first of `apps` (the meeting's apps, first one first) that records from a
 * mic, else the first with any stream. Null when none of them has a stream running.
 */
export function appDevices(report: AudioSessionReport | null, apps: readonly MeetingApp[], isSelf: (key: string) => boolean): AppDevices | null {
  if (!report) return null
  const found = apps.map((app) => {
    const mics: AudioEndpoint[] = []
    const outputs: AudioEndpoint[] = []
    for (const s of report.sessions) {
      if (sessionApp(s, isSelf) !== app) continue
      const list = s.flow === 'capture' ? mics : outputs
      if (!list.some((d) => d.id === s.device.id)) list.push(s.device)
    }
    return { app, mics, outputs }
  })
  return found.find((d) => d.mics.length > 0) ?? found.find((d) => d.outputs.length > 0) ?? null
}

/** "Communications - Microphone Array (USB Audio) (046d:0a44)" → "Microphone Array (USB Audio)". Chromium labels
 *  the default entries with a prefix, and USB devices with their vendor and product ids. */
export function bareLabel(label: string): string {
  return label.replace(/^(Default|Communications)\s+-\s+/, '').replace(/\s+\([0-9a-f]{4}:[0-9a-f]{4}\)$/i, '')
}

/** A Chromium device label and a Windows endpoint name stand for the same device. */
export function sameDevice(label: string, name: string): boolean {
  return bareLabel(label).trim().toLowerCase() === name.trim().toLowerCase()
}

/** The audio page's input that is the endpoint `name` (not the 'default' or 'communications' entries). */
export function matchInput(inputs: readonly Input[], name: string): string | null {
  return inputs.find((d) => d.id !== 'default' && d.id !== 'communications' && sameDevice(d.label, name))?.id ?? null
}

/** The output check: whether the meeting app plays on the default output (which the loopback records). */
export type OutputCheck =
  | { kind: 'ok' }
  /** It plays only elsewhere: the loopback doesn't get the others' voices. `loud`: the first of those outputs that
   *  plays into the room (see outLoud), when one does: then the mic gets them instead. */
  | { kind: 'mismatch'; outputs: AudioEndpoint[]; defaultOutput: AudioEndpoint; loud: AudioEndpoint | null }
  /** Nothing to go by: no report, no default output, or the app plays nothing right now. */
  | { kind: 'unknown' }

export function checkOutput(report: AudioSessionReport | null, app: AppDevices | null): OutputCheck {
  const def = report?.defaultRender ?? null
  if (!def || !app || app.outputs.length === 0) return { kind: 'unknown' }
  if (app.outputs.some((d) => d.id === def.id)) return { kind: 'ok' }
  const loud = app.outputs.find((d) => outLoud(d, app.mics)) ?? null
  return { kind: 'mismatch', outputs: app.outputs, defaultOutput: def, loud }
}

/** A mismatch ends only after the app has played on the default output this long (s): a notification sound there
 *  for a moment doesn't bring the loopback back. */
export const MISMATCH_HOLD_S = 5

/**
 * What the meeting's devices are, through a meeting: the app's mic is kept while it records from none for a moment
 * (switching devices), and a mismatch starts at once and ends after MISMATCH_HOLD_S. Reset at each meeting.
 */
export class MeetingDevices {
  private app_: MeetingApp | null = null
  private mic_: string | null = null
  private mics_: AudioEndpoint[] = []
  private outputs_: AudioEndpoint[] = []
  private mismatch_: Extract<OutputCheck, { kind: 'mismatch' }> | null = null
  /** Since when the output has been fine, while a mismatch holds. */
  private okSince: number | null = null

  constructor(readonly holdS = MISMATCH_HOLD_S) {}

  reset(): void {
    this.app_ = this.mic_ = null
    this.mics_ = []
    this.forgetOutput()
  }

  /** Timing stopped for a while: the output is decided afresh when it starts again (a mismatch kept from before
   *  would hold for nothing, and out loud, keep timing off). The mic stays, to open it again at once. */
  forgetOutput(): void {
    this.okSince = this.mismatch_ = null
    this.outputs_ = []
  }

  /** The meeting app that was last seen with a stream. */
  get app(): MeetingApp | null {
    return this.app_
  }

  /** The name of the mic the meeting app records from (the last one seen this meeting). */
  get mic(): string | null {
    return this.mic_
  }

  /** What the app records from and plays on right now. */
  get mics(): AudioEndpoint[] {
    return this.mics_
  }

  get outputs(): AudioEndpoint[] {
    return this.outputs_
  }

  /** The app plays only on other outputs than the default one (held as described above). */
  get mismatch(): Extract<OutputCheck, { kind: 'mismatch' }> | null {
    return this.mismatch_
  }

  /** ... and plays out loud there: the mic picks up the others' voices (held with the mismatch). */
  get outLoud(): Extract<OutputCheck, { kind: 'mismatch' }> | null {
    return this.mismatch_?.loud ? this.mismatch_ : null
  }

  update(t: number, report: AudioSessionReport | null, apps: readonly MeetingApp[], isSelf: (key: string) => boolean): void {
    const d = appDevices(report, apps, isSelf)
    this.mics_ = d?.mics ?? []
    this.outputs_ = d?.outputs ?? []
    if (d) this.app_ = d.app
    if (d && d.mics.length > 0) {
      // The one in use stays while the app still records from it (two mics at once: keep the first choice).
      if (!this.mic_ || !d.mics.some((m) => m.name === this.mic_)) this.mic_ = d.mics[0]!.name
    }
    this.output(t, checkOutput(report, d))
  }

  /** Lets a held mismatch end once its time is up (call it now and then: reports come only on change). */
  tick(t: number): void {
    if (this.mismatch_ && this.okSince !== null && t - this.okSince >= this.holdS) {
      this.mismatch_ = null
      this.okSince = null
    }
  }

  private output(t: number, check: OutputCheck): void {
    if (check.kind === 'mismatch') {
      this.mismatch_ = check
      this.okSince = null
    } else if (check.kind === 'ok' && this.mismatch_) {
      this.okSince ??= t
      this.tick(t)
    }
    // 'unknown' keeps what was decided last.
  }
}

const names = (list: readonly AudioEndpoint[]): string => list.map((d) => d.name).join(' and ')

/** The panel's and the menu's warning while the meeting app plays elsewhere than the default output (in a headset). */
export function outputWarning(app: MeetingApp, m: Extract<OutputCheck, { kind: 'mismatch' }>): string {
  return `Others' voices aren't counted: ${APP_LABEL[app]} plays on ${names(m.outputs)}, not on the default output, ${m.defaultOutput.name}. Turns end when you pause.`
}

/** Why turns can't be timed while the meeting app plays out loud elsewhere (after "Can't time turns: "), and the
 *  two ways out. */
export function outLoudText(app: MeetingApp, m: Extract<OutputCheck, { kind: 'mismatch' }>): string {
  const label = APP_LABEL[app]
  const loud = m.loud ?? m.outputs[0]!
  return (
    `${label} plays on ${names(m.outputs)}, not on the default output, ${m.defaultOutput.name}, so others' voices would count as yours. ` +
    `Choose ${loud.name} as Windows' output (the speaker icon on the taskbar), or switch ${label} to ${m.defaultOutput.name}.`
  )
}

/**
 * The warning when the mic being timed isn't the meeting app's: `chosen`, a mic picked in Settings; `missing`, the
 * app's mic isn't among the inputs Turnwise can open.
 */
export function micWarning(app: MeetingApp, appMic: string, inUse: string, why: 'chosen' | 'missing'): string {
  const mic = bareLabel(inUse)
  return why === 'chosen'
    ? `${APP_LABEL[app]} uses ${appMic}, but Turnwise is set to ${mic} (Settings → Timing → Microphone).`
    : `${APP_LABEL[app]} uses ${appMic}, which isn't in the microphone list; timing uses ${mic} instead.`
}

// ---- a mic that gives no sound ----

/** Above this level (dBFS) a frame counts as sound. A live mic's floor is −90 to −60 with noise suppression; a
 *  dead one gives digital silence (−100), with echo-cancellation residue at −83 to −92. */
export const MIC_SOUND_DB = -70

/**
 * A mic is taken for giving no sound after this long (s) without a frame above MIC_SOUND_DB. From real traces: a
 * built-in laptop mic never went more than about 12 s without one; a Bluetooth headset that gates to digital silence
 * between words went up to 64 s; an idle headset went a whole hour.
 */
export const MIC_SILENT_AFTER_S = 90

/** Watches the mic's levels: silent once no frame was above MIC_SOUND_DB for `afterS`; sound again at the first. */
export class MicSilence {
  private start: number | null = null
  private lastSound: number | null = null
  private silent_ = false

  constructor(
    public afterS = MIC_SILENT_AFTER_S,
    readonly soundDb = MIC_SOUND_DB
  ) {}

  /** A new stream (listening started, the mic reopened): the clock starts at its first frame. */
  reset(): void {
    this.start = this.lastSound = null
    this.silent_ = false
  }

  get silent(): boolean {
    return this.silent_
  }

  /** Seconds since the last frame with sound (or the first frame), as of `t`. */
  quietFor(t: number): number {
    const since = this.lastSound ?? this.start
    return since === null ? 0 : Math.max(0, t - since)
  }

  /** One mic frame's level (its end time `t`); returns the change it makes, if any. */
  frame(t: number, db: number): 'silent' | 'sound' | null {
    this.start ??= t
    if (db > this.soundDb) {
      this.lastSound = t
      if (!this.silent_) return null
      this.silent_ = false
      return 'sound'
    }
    if (!this.silent_ && this.quietFor(t) >= this.afterS) {
      this.silent_ = true
      return 'silent'
    }
    return null
  }
}

/** Why timing can't work while the mic gives no sound (after "Can't time turns: " in the tooltip). */
export function micSilentText(label: string | null): string {
  return label ? `No sound comes from ${bareLabel(label)}.` : 'No sound comes from the microphone.'
}
