import { describe, expect, it } from 'vitest'
import { keyForExe } from './meeting-apps'
import {
  appDevices,
  bareLabel,
  checkOutput,
  COMPUTER_CONTAINER,
  FORM,
  matchInput,
  MeetingDevices,
  MIC_SILENT_AFTER_S,
  MIC_SOUND_DB,
  micSilentText,
  MicSilence,
  micWarning,
  outLoud,
  outLoudText,
  outputWarning,
  parseSessionReport,
  recordingApps,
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
/** EndpointFormFactor Microphone (inputs only; Turnwise doesn't look at it). */
const FORM_MIC = 4
const isSelf = (key: string): boolean => key.toLowerCase() === keyForExe(SELF).toLowerCase()

// As the helper reports them (form factors and containers as a laptop and a Bluetooth headset give them).
const BT_HEADSET = '{6a1e0c4e-0000-1000-8000-00805f9b34fb}'
const USB_HEADSET = '{d2c1b3a4-1111-2222-3333-444455556666}'
const laptopMic: AudioEndpoint = { id: '{0.0.1.00000000}.{mic}', name: 'Microphone Array (Contoso(R) Audio)', formFactor: FORM_MIC, container: COMPUTER_CONTAINER }
const headsetMic: AudioEndpoint = { id: '{0.0.1.00000000}.{hs}', name: 'Headset (Fabrikam BT Headset Hands-Free)', formFactor: FORM.headset, container: BT_HEADSET }
const speakers: AudioEndpoint = { id: '{0.0.0.00000000}.{spk}', name: 'Speakers (Contoso(R) Audio)', formFactor: FORM.speakers, container: COMPUTER_CONTAINER }
const headphones: AudioEndpoint = { id: '{0.0.0.00000000}.{hp}', name: 'Headphones (Fabrikam BT Headset)', formFactor: FORM.headphones, container: BT_HEADSET }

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

  it("keeps a device's form factor and container only when the helper gives them", () => {
    const r = parseSessionReport(
      JSON.stringify({
        defaultRender: { id: 'a', name: 'A', formFactor: 'one', container: '' },
        sessions: [{ flow: 'render', device: { id: 'b', name: 'B', formFactor: 9, container: '{c}' }, pid: 1, exes: [CHROME] }]
      })
    )
    expect(r?.defaultRender).toEqual({ id: 'a', name: 'A' })
    expect(r?.sessions[0]?.device).toEqual({ id: 'b', name: 'B', formFactor: 9, container: '{c}' })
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

describe('recordingApps (S28)', () => {
  it('the meeting apps with a mic stream running, once each, in a fixed order; never us', () => {
    expect(recordingApps(headsetDefault, isSelf)).toEqual(['teams'])
    const zoom = 'C:\\Users\\me\\AppData\\Roaming\\Zoom\\bin\\Zoom.exe'
    const r = report(
      speakers,
      session('capture', laptopMic, CHROME),
      session('capture', headsetMic, WEBVIEW, TEAMS),
      session('capture', laptopMic, TEAMS),
      session('render', speakers, zoom),
      session('capture', laptopMic, SELF)
    )
    expect(recordingApps(r, isSelf)).toEqual(['teams', 'chrome'])
  })

  it('none: no report, an app only playing, only us, or an app that is no meeting app', () => {
    expect(recordingApps(null, isSelf)).toEqual([])
    expect(recordingApps(report(speakers, session('render', speakers, TEAMS)), isSelf)).toEqual([])
    expect(recordingApps(report(speakers, session('capture', laptopMic, SELF)), isSelf)).toEqual([])
    expect(recordingApps(report(speakers, session('capture', laptopMic, 'C:\\Windows\\System32\\SoundRecorder.exe')), isSelf)).toEqual([])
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

describe('outLoud', () => {
  it('speakers, line out, digital outs and displays play into the room', () => {
    expect(outLoud(speakers, [laptopMic])).toBe(true)
    // The laptop's own speakers and mic are both the computer's: that's no headset.
    expect(outLoud(speakers, [speakers])).toBe(true)
    const display: AudioEndpoint = { id: 'd', name: 'Contoso Monitor (Fabrikam High Definition Audio)', formFactor: FORM.display, container: '{dd}' }
    expect(outLoud(display, [laptopMic])).toBe(true)
    for (const formFactor of [FORM.lineLevel, FORM.passthrough, FORM.spdif]) expect(outLoud({ ...speakers, formFactor }, [laptopMic])).toBe(true)
  })

  it('headphones, headsets and speakerphones (which say handset) do not', () => {
    expect(outLoud(headphones, [laptopMic])).toBe(false)
    expect(outLoud({ ...headphones, formFactor: FORM.headset }, [laptopMic])).toBe(false)
    const speakerphone: AudioEndpoint = { id: 'p', name: 'Echo Cancelling Speakerphone (Fabrikam Room Kit)', formFactor: FORM.handset, container: '{sp}' }
    expect(outLoud(speakerphone, [laptopMic])).toBe(false)
  })

  it("a USB headset's earphones called speakers, with the app on its mic, do not", () => {
    const usbOut: AudioEndpoint = { id: 'u', name: 'Speakers (Fabrikam USB Headset)', formFactor: FORM.speakers, container: USB_HEADSET }
    const usbMic: AudioEndpoint = { id: 'um', name: 'Microphone (Fabrikam USB Headset)', formFactor: FORM_MIC, container: USB_HEADSET.toUpperCase() }
    expect(outLoud(usbOut, [usbMic])).toBe(false)
    expect(outLoud(usbOut, [laptopMic])).toBe(true)
  })

  it('unknown (no form factor, a remote desktop device, an unknown one): no', () => {
    expect(outLoud({ id: 's', name: 'Speakers (Contoso(R) Audio)' }, [laptopMic])).toBe(false)
    expect(outLoud({ ...speakers, formFactor: 0 }, [laptopMic])).toBe(false)
    expect(outLoud({ ...speakers, formFactor: 10 }, [laptopMic])).toBe(false)
  })
})

describe('checkOutput', () => {
  it('12-01 and 12-02: Teams plays on the laptop speakers, the default output is a headset: out loud', () => {
    expect(checkOutput(headsetDefault, appDevices(headsetDefault, ['teams'], isSelf))).toEqual({
      kind: 'mismatch',
      outputs: [speakers],
      defaultOutput: headphones,
      loud: speakers
    })
  })

  it('Teams in the headset while the default output is the speakers: a mismatch, not out loud', () => {
    const r = report(speakers, session('capture', headsetMic, TEAMS), session('render', headphones, TEAMS))
    expect(checkOutput(r, appDevices(r, ['teams'], isSelf))).toEqual({ kind: 'mismatch', outputs: [headphones], defaultOutput: speakers, loud: null })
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

  it('out loud while the mismatch is; the app moving into the headset ends it at once, the default output after the hold', () => {
    const d = new MeetingDevices(5)
    d.update(0, headsetDefault, ['teams'], isSelf)
    expect(d.outLoud?.loud).toEqual(speakers)
    // Teams switched to the headset, which isn't the default output: still a mismatch, no longer out loud.
    d.update(1, report(speakers, session('capture', headsetMic, TEAMS), session('render', headphones, TEAMS)), ['teams'], isSelf)
    expect([d.mismatch !== null, d.outLoud]).toEqual([true, null])
    // Back on the speakers, then the speakers made the default output.
    d.update(2, headsetDefault, ['teams'], isSelf)
    d.update(3, report(speakers, session('capture', laptopMic, TEAMS), session('render', speakers, TEAMS)), ['teams'], isSelf)
    d.tick(7.9)
    expect(d.outLoud).not.toBeNull()
    d.tick(8)
    expect(d.outLoud).toBeNull()
  })

  it('timing paused: the output is decided afresh when it resumes, the mic is kept', () => {
    const d = new MeetingDevices(5)
    d.update(0, headsetDefault, ['teams'], isSelf)
    d.forgetOutput()
    expect([d.mismatch, d.outLoud, d.outputs, d.mic]).toEqual([null, null, [], laptopMic.name])
    d.update(100, report(speakers, session('render', speakers, TEAMS)), ['teams'], isSelf)
    expect(d.mismatch).toBeNull()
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

  it('out loud: why turns are not timed, and the two ways out', () => {
    const m = checkOutput(headsetDefault, appDevices(headsetDefault, ['teams'], isSelf))
    if (m.kind !== 'mismatch') throw new Error(m.kind)
    expect(outLoudText('teams', m)).toBe(
      "Teams plays on Speakers (Contoso(R) Audio), not on the default output, Headphones (Fabrikam BT Headset), so others' voices would count as yours. " +
        "Choose Speakers (Contoso(R) Audio) as Windows' output (the speaker icon on the taskbar), or switch Teams to Headphones (Fabrikam BT Headset)."
    )
  })

  it('never say listening or hearing', () => {
    const m = checkOutput(headsetDefault, appDevices(headsetDefault, ['teams'], isSelf))
    if (m.kind !== 'mismatch') throw new Error(m.kind)
    const all = [
      outputWarning('teams', m),
      outLoudText('teams', m),
      micWarning('teams', 'a', 'b', 'chosen'),
      micWarning('teams', 'a', 'b', 'missing'),
      micSilentText('x')
    ].join(' ')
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
