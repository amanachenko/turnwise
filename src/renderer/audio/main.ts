// Hidden audio window. Opens the microphone and the system loopback (what the speakers play), runs both through
// Silero VAD and sends main each 32 ms frame's speech probability and level per stream, a burst of frames at a
// time (capture.ts: RENDER_BUFFER_S); main merges them (core/voice-mixer.ts). No audio is recorded or kept. The window exists only while Turnwise listens.

import { LoopbackRetry } from '../../core/loopback-retry'
import { matchInput } from '../../core/meeting-devices'
import { platformWords } from '../../core/platform-words'
import type { AudioDevice, AudioPageStatus, AudioRestart, AudioStart } from '../../preload/api'
import { openLoopback, openMic, stopStream, VoiceHub } from './capture'

const api = window.tt.audio
// One context for the window's lifetime: frame times stay on one clock across restarts.
const hub = new VoiceHub((frames) => api.vad(frames))

interface Run {
  mic: MediaStream | null
  loopback: MediaStream | null
  /** The mic's. */
  detach: (() => void)[]
  detachLoopback: (() => void) | null
  /** The devices this run depends on (see deviceKey), when it started. */
  devices: string | null
  /** The input it opened, and its status once running (a start that changes nothing keeps the run). */
  deviceId: string | null
  status: AudioPageStatus | null
}

let current: Run | null = null
let wanted: AudioStart | null = null
/** Bumped by every start and stop, so a slow start that was overtaken cleans up after itself. */
let generation = 0
let restartTimer: ReturnType<typeof setTimeout> | null = null
/** Quick loopback ends in a row, across the restarts they cause (core/loopback-retry.ts). */
const loopbackRetry = new LoopbackRetry()
const LOOPBACK_GAVE_UP = 'the speaker audio keeps ending right after it opens'

function describe(err: unknown, platform: string): string {
  const e = err as { name?: string; message?: string } | null
  switch (e?.name) {
    case 'NotAllowedError':
      return platformWords(platform).micBlocked
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No microphone found.'
    case 'NotReadableError':
      return 'The microphone is unavailable: disconnected, or held exclusively by another app.'
  }
  return e?.message ?? String(err)
}

async function listDevices(): Promise<MediaDeviceInfo[]> {
  let devices = await navigator.mediaDevices.enumerateDevices()
  // Labels and ids stay hidden until the page has opened a microphone once.
  if (devices.filter((d) => d.kind === 'audioinput').every((d) => !d.label)) {
    stopStream(await navigator.mediaDevices.getUserMedia({ audio: true }))
    devices = await navigator.mediaDevices.enumerateDevices()
  }
  return devices
}

const inputsOf = (devices: MediaDeviceInfo[]): AudioDevice[] =>
  devices.filter((d) => d.kind === 'audioinput').map((d) => ({ id: d.deviceId, label: d.label }))

/**
 * What a run depends on: the input it would pick for `requested` (for 'communications' and 'default', the label
 * and group say which device that is right now), and the system's default outputs, which the loopback follows.
 * Windows reports a device change for other things too (a meeting app taking or releasing the mic does), and
 * reopening costs 1.5–3.5 s of listening; so only a change here reopens.
 */
function deviceKey(devices: MediaDeviceInfo[], requested: string, follow: string | null): string {
  const id = pickDevice(inputsOf(devices), requested, follow)
  const input = devices.find((d) => d.kind === 'audioinput' && d.deviceId === id)
  const outputs = devices.filter((d) => d.kind === 'audiooutput' && (d.deviceId === 'default' || d.deviceId === 'communications'))
  return JSON.stringify([input ? [input.deviceId, input.groupId, input.label] : null, outputs.map((d) => [d.deviceId, d.groupId, d.label])])
}

/**
 * The requested device ('meeting': the input named like the meeting app's mic, `follow`), else Windows'
 * communications device, else the default one, else any.
 */
function pickDevice(inputs: AudioDevice[], requested: string, follow: string | null): string | null {
  if (requested === 'meeting' && follow) {
    const id = matchInput(inputs, follow)
    if (id) return id
  }
  for (const id of [requested, 'communications', 'default']) if (inputs.some((d) => d.id === id)) return id
  return inputs[0]?.id ?? null
}

/** Two starts that differ at most in the meeting app's mic they name. */
function onlyFollowDiffers(a: AudioStart, b: AudioStart): boolean {
  return (
    a.platform === b.platform &&
    a.deviceId === b.deviceId &&
    a.processing === b.processing &&
    a.loopback === b.loopback &&
    a.silenceBelowDb === b.silenceBelowDb &&
    a.endLoopbackAfterMs === b.endLoopbackAfterMs &&
    JSON.stringify(a.silenceMicMs) === JSON.stringify(b.silenceMicMs)
  )
}

function dropLoopback(run: Run): void {
  run.detachLoopback?.()
  run.detachLoopback = null
  stopStream(run.loopback)
  run.loopback = null
}

function cleanup(run: Run): void {
  for (const detach of run.detach) detach()
  stopStream(run.mic)
  dropLoopback(run)
  if (current === run) current = null
}

/**
 * The loopback's track ended `ranMs` after it opened: reopen everything after a while, or, when it keeps ending
 * right after it opens, carry on with the mic alone and say why the far end isn't heard.
 */
function loopbackEnded(gen: number, run: Run, status: AudioPageStatus, ranMs: number): void {
  if (gen !== generation || !wanted) return
  const wait = loopbackRetry.ended(ranMs)
  if (wait !== null) return scheduleRestart(gen, wait, 'loopback-ended')
  dropLoopback(run)
  status.loopback = { ok: false, error: LOOPBACK_GAVE_UP }
  // Still starting: start() sends this status when it gets there.
  if (status.state === 'running') api.status(status)
}

/** Test runs only: the track ends as if the system had ended it (stop() alone fires no 'ended'). */
function endSoon(track: MediaStreamTrack, ms: number): void {
  setTimeout(() => {
    if (track.readyState === 'ended') return
    track.stop()
    track.dispatchEvent(new Event('ended'))
  }, ms)
}

function scheduleRestart(gen: number, ms: number, why: AudioRestart): void {
  if (gen !== generation || !wanted) return
  if (restartTimer) clearTimeout(restartTimer)
  restartTimer = setTimeout(() => {
    restartTimer = null
    if (wanted) void start(wanted, why)
  }, ms)
}

/** Opens the streams for `opts`, or keeps the running ones when only the meeting app's mic was named again. */
async function start(opts: AudioStart, restart: AudioRestart | null = null): Promise<void> {
  const gen = ++generation
  const prev = wanted
  wanted = opts
  // Main named the meeting app's mic (it's known a moment after a meeting starts): if that's the mic already
  // open, keep the run rather than reopen everything (1.5–3.5 s without timing).
  const running = current
  if (restart === null && running?.status && prev && onlyFollowDiffers(prev, opts)) {
    try {
      const devices = await listDevices()
      if (gen !== generation) return
      if (running === current && running.status && pickDevice(inputsOf(devices), opts.deviceId, opts.follow) === running.deviceId) {
        running.devices = deviceKey(devices, opts.deviceId, opts.follow)
        const status = running.status
        if (status.mic) status.mic = { ...status.mic, follow: opts.follow }
        api.status(status)
        return
      }
    } catch {
      // Reopen below.
    }
    if (gen !== generation) return
  }
  await open(opts, restart, gen)
}

async function open(opts: AudioStart, restart: AudioRestart | null, gen: number): Promise<void> {
  // A start from main, or another output device: the loopback gets all its tries again.
  if (restart === null || restart === 'devices') loopbackRetry.reset()
  hub.setSilenceFloor(opts.silenceBelowDb)
  if (current) cleanup(current)
  const run: Run = { mic: null, loopback: null, detach: [], detachLoopback: null, devices: null, deviceId: null, status: null }
  current = run
  const stale = (): boolean => {
    if (gen === generation) return false
    cleanup(run)
    return true
  }
  const status: AudioPageStatus = { state: 'starting', mic: null, loopback: null, error: null, restart }
  api.status(status)
  status.restart = null
  try {
    const devices = await listDevices()
    if (stale()) return
    const inputs = inputsOf(devices)
    api.devices(inputs)
    run.devices = deviceKey(devices, opts.deviceId, opts.follow)
    const deviceId = pickDevice(inputs, opts.deviceId, opts.follow)
    if (!deviceId) throw Object.assign(new Error('No microphone found.'), { name: 'NotFoundError' })
    run.deviceId = deviceId
    run.mic = await openMic(deviceId, opts.processing)
    if (stale()) return
    const track = run.mic.getAudioTracks()[0]!
    track.addEventListener('ended', () => scheduleRestart(gen, 1000, 'mic-ended'))
    if (opts.silenceMicMs) {
      // Test runs only: a disabled track gives digital silence, as a muted or idle headset does.
      const [from, to] = opts.silenceMicMs
      setTimeout(() => run === current && (track.enabled = false), from)
      setTimeout(() => run === current && (track.enabled = true), to)
    }
    // 'all' (system-wide echo cancellation) is newer than the DOM types.
    const echo = track.getSettings().echoCancellation as unknown as string | boolean | undefined
    status.mic = { label: track.label, deviceId, requested: opts.deviceId, follow: opts.follow, echoCancellation: echo ?? null }
    run.detach.push(await hub.attach(run.mic, 'me'))
    if (stale()) return

    if (opts.loopback) {
      try {
        const loopback = (run.loopback = await openLoopback())
        if (stale()) return
        const track = loopback.getAudioTracks()[0]!
        const opened = performance.now()
        track.addEventListener('ended', () => loopbackEnded(gen, run, status, performance.now() - opened))
        if (opts.endLoopbackAfterMs !== undefined) endSoon(track, opts.endLoopbackAfterMs)
        const detach = await hub.attach(loopback, 'far')
        if (run.loopback === loopback) run.detachLoopback = detach
        else detach() // given up on while attaching: loopbackEnded set the status
        if (stale()) return
        if (run.loopback === loopback) status.loopback = { ok: true, error: null }
      } catch (err) {
        if (stale()) return
        status.loopback = { ok: false, error: describe(err, opts.platform) }
      }
    }
    status.state = 'running'
    run.status = status
    api.status(status)
  } catch (err) {
    if (stale()) return
    cleanup(run)
    api.status({ ...status, state: 'error', error: describe(err, opts.platform) })
  }
}

function stop(): void {
  generation++
  wanted = null
  if (restartTimer) clearTimeout(restartTimer)
  restartTimer = null
  if (current) cleanup(current)
}

// A device came or went: the system's default devices may point elsewhere now (earbuds connected), the one in use
// may be gone, or a microphone may have appeared after an error. Reopen everything if what this run uses changed
// (or it never got that far).
navigator.mediaDevices.addEventListener('devicechange', () => {
  const gen = generation
  const run = current
  void navigator.mediaDevices
    .enumerateDevices()
    .then((devices) => {
      if (gen !== generation || !wanted) return
      if (run && run === current && run.devices !== null && run.devices === deviceKey(devices, wanted.deviceId, wanted.follow)) return
      scheduleRestart(gen, 1000, 'devices')
    })
    .catch(() => scheduleRestart(gen, 1000, 'devices'))
})

api.onStart((opts) => void start(opts))
api.onStop(stop)
api.ready()
document.body.dataset.ready = 'yes'
