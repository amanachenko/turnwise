import { describe, expect, it } from 'vitest'
import { keyForExe } from './meeting-apps'
import {
  appDevices,
  bareLabel,
  checkOutput,
  matchInput,
  MeetingDevices,
  MIC_SILENT_AFTER_S,
  MIC_SOUND_DB,
  micSilentText,
  MicSilence,
  micWarning,
  outputWarning,
  parseSessionReport,
  sameDevice,
  sessionApp,
  type AudioEndpoint,
  type AudioSession,
  type AudioSessionReport
} from './meeting-devices'

const TEAMS = 'C:\\Program Files\\WindowsApps\\MSTeams_25.1.0_x64__8wekyb3d8bbwe\\ms-teams.exe'
const WEBVIEW = 'C:\\Program Files (x86)\\Microsoft\\EdgeWebView\\Application\\131.0\\msedgewebview2.exe'
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const SELF = 'C:\\Users\\me\\AppData\\Local\\Programs\\turnwise\\Turnwise.exe'
const isSelf = (key: string): boolean => key.toLowerCase() === keyForExe(SELF).toLowerCase()

const laptopMic: AudioEndpoint = { id: '{0.0.1.00000000}.{mic}', name: 'Microphone Array (Contoso(R) Audio)' }
const headsetMic: AudioEndpoint = { id: '{0.0.1.00000000}.{hs}', name: 'Headset (Fabrikam BT Headset Hands-Free)' }
const speakers: AudioEndpoint = { id: '{0.0.0.00000000}.{spk}', name: 'Speakers (Contoso(R) Audio)' }
const headphones: AudioEndpoint = { id: '{0.0.0.00000000}.{hp}', name: 'Headphones (Fabrikam BT Headset)' }

const session = (flow: 'render' | 'capture', device: AudioEndpoint, ...exes: string[]): AudioSession => ({ flow, device, pid: 1, exes })
const report = (defaultRender: AudioEndpoint | null, ...sessions: AudioSession[]): AudioSessionReport => ({
  defaultRender,
  defaultCapture: laptopMic,
  communicationsCapture: headsetMic,
  sessions
})

/** A Bluetooth headset connected and became Windows' default; Teams stayed on the laptop's mic. */
const headsetDefault = report(
  headphones,
  session('capture', laptopMic, TEAMS),
  session('render', speakers, TEAMS),
  session('render', speakers, WEBVIEW, WEBVIEW, TEAMS),
  session('capture', laptopMic, SELF)
)

describe('parseSessionReport', () => {
  it("reads the helper's JSON", () => {
    expect(parseSessionReport(JSON.stringify(headsetDefault))).toEqual(headsetDefault)
  })

  it('leaves out malformed sessions and rejects what is not a report', () => {
    const r = parseSessionReport(
      JSON.stringify({ defaultRender: { id: 1 }, sessions: [{ flow: 'up', device: speakers, pid: 1, exes: [CHROME] }, { flow: 'render', device: speakers, pid: 2, exes: [] }, session('render', speakers, CHROME)] })
    )
    expect(r).toEqual({ defaultRender: null, defaultCapture: null, communicationsCapture: null, sessions: [session('render', speakers, CHROME)] })
    expect(parseSessionReport('nope')).toBeNull()
    expect(parseSessionReport('{"sessions": 3}')).toBeNull()
  })
})

describe('sessionApp', () => {
  it('names the app by the first known exe up the process chain', () => {
    expect(sessionApp(session('render', speakers, TEAMS), isSelf)).toBe('teams')
    expect(sessionApp(session('render', speakers, WEBVIEW, WEBVIEW, TEAMS), isSelf)).toBe('teams')
    expect(sessionApp(session('render', speakers, 'C:\\Windows\\explorer.exe'), isSelf)).toBeNull()
  })

  it('a browser started by a meeting app counts as the browser; our own streams are ours', () => {
    expect(sessionApp(session('render', speakers, CHROME, TEAMS), isSelf)).toBe('chrome')
    expect(sessionApp(session('capture', laptopMic, SELF), isSelf)).toBe('self')
    expect(sessionApp(session('capture', laptopMic, SELF.toUpperCase()), isSelf)).toBe('self')
  })
})

describe('appDevices', () => {
  it("the meeting app's mics and outputs, each once; never ours", () => {
    expect(appDevices(headsetDefault, ['teams'], isSelf)).toEqual({ app: 'teams', mics: [laptopMic], outputs: [speakers] })
  })

  it('prefers the first meeting app that records from a mic', () => {
    const r = report(headphones, session('render', headphones, CHROME), session('capture', laptopMic, TEAMS))
    expect(appDevices(r, ['chrome', 'teams'], isSelf)?.app).toBe('teams')
    expect(appDevices(report(headphones, session('render', headphones, CHROME)), ['chrome', 'teams'], isSelf)?.app).toBe('chrome')
  })

  it('none: no report, or no stream of the meeting apps', () => {
    expect(appDevices(null, ['teams'], isSelf)).toBeNull()
    expect(appDevices(report(headphones, session('capture', laptopMic, SELF)), ['teams'], isSelf)).toBeNull()
    expect(appDevices(headsetDefault, [], isSelf)).toBeNull()
  })
})

describe('labels', () => {
  it("Chromium's labels match Windows' endpoint names", () => {
    expect(bareLabel('Communications - Microphone Array (Contoso(R) Audio)')).toBe('Microphone Array (Contoso(R) Audio)')
    expect(bareLabel('Default - Headset Microphone (Fabrikam USB 30) (1234:5678)')).toBe('Headset Microphone (Fabrikam USB 30)')
    expect(sameDevice('Microphone Array (Contoso(R) Audio)', laptopMic.name)).toBe(true)
    expect(sameDevice('Headset Microphone (Fabrikam) (1234:5678)', 'Headset Microphone (Fabrikam)')).toBe(true)
    expect(sameDevice('Microphone Array (Contoso(R) Audio)', headsetMic.name)).toBe(false)
  })

  it('matchInput finds the real input, not the default entries', () => {
    const inputs = [
      { id: 'default', label: 'Default - Microphone Array (Contoso(R) Audio)' },
      { id: 'communications', label: 'Communications - Headset (Fabrikam BT Headset Hands-Free)' },
      { id: 'a1', label: 'Headset (Fabrikam BT Headset Hands-Free)' },
      { id: 'b2', label: 'Microphone Array (Contoso(R) Audio)' }
    ]
    expect(matchInput(inputs, laptopMic.name)).toBe('b2')
    expect(matchInput(inputs, headsetMic.name)).toBe('a1')
    expect(matchInput(inputs, 'Webcam Mic (USB)')).toBeNull()
  })
})

describe('checkOutput', () => {
  it('12-01: Teams plays on the laptop speakers, the default output is the idle headset', () => {
    expect(checkOutput(headsetDefault, appDevices(headsetDefault, ['teams'], isSelf))).toEqual({ kind: 'mismatch', outputs: [speakers], defaultOutput: headphones })
  })

  it('ok when the app plays on the default output too', () => {
    const r = report(speakers, session('render', speakers, TEAMS), session('render', headphones, TEAMS))
    expect(checkOutput(r, appDevices(r, ['teams'], isSelf))).toEqual({ kind: 'ok' })
  })

  it("unknown without a default output or the app's outputs", () => {
    const silent = report(headphones, session('capture', laptopMic, TEAMS))
    expect(checkOutput(silent, appDevices(silent, ['teams'], isSelf))).toEqual({ kind: 'unknown' })
    expect(checkOutput(report(null, session('render', speakers, TEAMS)), appDevices(headsetDefault, ['teams'], isSelf))).toEqual({ kind: 'unknown' })
    expect(checkOutput(null, null)).toEqual({ kind: 'unknown' })
  })
})

describe('MeetingDevices', () => {
  it("follows the app's mic and keeps it while the app records from none for a moment", () => {
    const d = new MeetingDevices()
    d.update(0, headsetDefault, ['teams'], isSelf)
    expect(d.app).toBe('teams')
    expect(d.mic).toBe(laptopMic.name)
    d.update(1, report(headphones, session('render', speakers, TEAMS)), ['teams'], isSelf)
    expect(d.mic).toBe(laptopMic.name)
    d.update(2, report(headphones, session('capture', headsetMic, TEAMS)), ['teams'], isSelf)
    expect(d.mic).toBe(headsetMic.name)
  })

  it('keeps the mic in use while the app records from two', () => {
    const d = new MeetingDevices()
    d.update(0, headsetDefault, ['teams'], isSelf)
    d.update(1, report(headphones, session('capture', headsetMic, TEAMS), session('capture', laptopMic, TEAMS)), ['teams'], isSelf)
    expect(d.mic).toBe(laptopMic.name)
  })

  it('a mismatch starts at once and ends only after the app has played on the default output for the hold', () => {
    const d = new MeetingDevices(5)
    d.update(0, headsetDefault, ['teams'], isSelf)
    expect(d.mismatch?.defaultOutput).toEqual(headphones)
    const fine = report(headphones, session('render', headphones, TEAMS))
    d.update(10, fine, ['teams'], isSelf)
    expect(d.mismatch).not.toBeNull()
    d.tick(14.9)
    expect(d.mismatch).not.toBeNull()
    d.tick(15)
    expect(d.mismatch).toBeNull()
  })

  it('a mismatch coming back during the hold restarts it; nothing to go by keeps it', () => {
    const d = new MeetingDevices(5)
    d.update(0, headsetDefault, ['teams'], isSelf)
    d.update(1, report(headphones, session('render', headphones, TEAMS)), ['teams'], isSelf)
    d.update(3, headsetDefault, ['teams'], isSelf)
    d.tick(7)
    expect(d.mismatch).not.toBeNull()
    d.update(8, report(headphones, session('capture', laptopMic, TEAMS)), ['teams'], isSelf)
    d.tick(60)
    expect(d.mismatch).not.toBeNull()
    d.reset()
    expect([d.mismatch, d.mic, d.app]).toEqual([null, null, null])
  })
})

describe('warnings', () => {
  it('say which device the app uses and what Turnwise does', () => {
    const m = checkOutput(headsetDefault, appDevices(headsetDefault, ['teams'], isSelf))
    if (m.kind !== 'mismatch') throw new Error(m.kind)
    expect(outputWarning('teams', m)).toBe(
      "Others' voices aren't counted: Teams plays on Speakers (Contoso(R) Audio), not on the default output, Headphones (Fabrikam BT Headset). Turns end when you pause."
    )
    expect(micWarning('teams', laptopMic.name, 'Communications - Headset (Fabrikam BT Headset Hands-Free)', 'chosen')).toBe(
      'Teams uses Microphone Array (Contoso(R) Audio), but Turnwise is set to Headset (Fabrikam BT Headset Hands-Free) (Settings → Timing → Microphone).'
    )
    expect(micWarning('chrome', 'Webcam Mic', 'Microphone Array (Contoso(R) Audio)', 'missing')).toBe(
      "Chrome uses Webcam Mic, which isn't in the microphone list; timing uses Microphone Array (Contoso(R) Audio) instead."
    )
    expect(micSilentText('Communications - Headset (Fabrikam BT Headset Hands-Free)')).toBe('No sound comes from Headset (Fabrikam BT Headset Hands-Free).')
    expect(micSilentText(null)).toBe('No sound comes from the microphone.')
  })

  it('never say listening or hearing', () => {
    const m = checkOutput(headsetDefault, appDevices(headsetDefault, ['teams'], isSelf))
    if (m.kind !== 'mismatch') throw new Error(m.kind)
    const all = [outputWarning('teams', m), micWarning('teams', 'a', 'b', 'chosen'), micWarning('teams', 'a', 'b', 'missing'), micSilentText('x')].join(' ')
    expect(all).not.toMatch(/listen|hear/i)
  })
})

describe('MicSilence', () => {
  /** Frames every 32 ms from `from` for `seconds` at `db`; returns the changes with their times. */
  function play(m: MicSilence, from: number, seconds: number, db: number): [number, string][] {
    const out: [number, string][] = []
    for (let t = from; t < from + seconds; t += 0.032) {
      const e = m.frame(t, db)
      if (e) out.push([t, e])
    }
    return out
  }

  it('the rule from the traces: no frame above −70 dBFS for 90 s', () => {
    expect([MIC_SOUND_DB, MIC_SILENT_AFTER_S]).toEqual([-70, 90])
  })

  it('12-01: digital silence with echo-cancellation residue at −83 to −92 goes silent after 90 s', () => {
    const m = new MicSilence()
    const changes = [...play(m, 0, 30, -100), ...play(m, 30, 2, -83), ...play(m, 32, 70, -100)]
    expect(changes).toHaveLength(1)
    expect(changes[0]![1]).toBe('silent')
    expect(changes[0]![0]).toBeCloseTo(90, 1)
    expect(m.silent).toBe(true)
  })

  it('a live mic in a quiet room never does; the first sound ends it', () => {
    const m = new MicSilence(10)
    expect([...play(m, 0, 8, -85), ...play(m, 8, 0.05, -65), ...play(m, 8.05, 9, -100)]).toEqual([])
    const silent = play(m, 17.05, 5, -100)
    expect(silent.map((c) => c[1])).toEqual(['silent'])
    expect(m.quietFor(22)).toBeCloseTo(14, 0)
    expect(play(m, 22.05, 0.04, -60).map((c) => c[1])).toEqual(['sound'])
    expect(m.silent).toBe(false)
  })

  it('reset starts the clock again at the next frame', () => {
    const m = new MicSilence(5)
    play(m, 0, 6, -100)
    expect(m.silent).toBe(true)
    m.reset()
    expect(m.silent).toBe(false)
    expect(play(m, 100, 4.9, -100)).toEqual([])
    expect(play(m, 104.9, 0.2, -100).map((c) => c[1])).toEqual(['silent'])
  })
})
