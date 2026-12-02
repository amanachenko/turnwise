// Settings page. Every control writes through right away (main validates and saves); main answers with a
// fresh snapshot, which this page renders. Values of the control being edited are left alone while it has focus.

import type { Config } from '../../core/config-schema'
import type { Edge } from '../../core/display-rule'
import type { EscalationIntensity } from '../../core/escalation'
import { APP_LABEL, MEETING_APPS, type MeetingApp } from '../../core/meeting-apps'
import { micChoice, platformWords } from '../../core/platform-words'
import type { SettingsChange } from '../../core/settings-change'
import { timingWhat } from '../../core/tray-look'
import type { EchoGuard, GuardMethod, VoiceLevel } from '../../core/voice-mixer'
import { layoutZones, type ZoneDurations, type ZoneName } from '../../core/zones'
import type { AudioDevice, SettingsSnapshot } from '../../preload/api'

const api = window.tt.settings
const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T
const ZONES: readonly ZoneName[] = ['green', 'amber', 'red']

let snap: SettingsSnapshot | null = null
let presetKey = ''

// ---- helpers ----

type Attrs = Record<string, string | number | boolean | undefined>

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue
    node.setAttribute(k, v === true ? '' : String(v))
  }
  node.append(...children)
  return node
}

const focused = (node: Element): boolean => document.activeElement === node

function setValue(input: HTMLInputElement | HTMLSelectElement, value: string): void {
  if (!focused(input) && input.value !== value) input.value = value
}

function friendly(error: string): string {
  if (/at least one/i.test(error)) return 'Keep at least one turn budget.'
  if (/At most/i.test(error)) return error
  return `Couldn't save that: ${error}`
}

async function send(change: SettingsChange, errorEl: HTMLElement): Promise<boolean> {
  const r = await api.change(change)
  errorEl.textContent = r.ok ? '' : friendly(r.error)
  return r.ok
}

/** Radio buttons with labels; `onPick` runs when the user picks one. */
function radios<T extends string>(
  container: HTMLElement,
  name: string,
  options: readonly { value: T; label: string }[],
  onPick: (value: T) => void
): Map<T, HTMLInputElement> {
  const inputs = new Map<T, HTMLInputElement>()
  container.replaceChildren(
    ...options.map(({ value, label }) => {
      const input = el('input', { type: 'radio', name, value })
      input.addEventListener('change', () => input.checked && onPick(value))
      inputs.set(value, input)
      return el('label', {}, input, el('span', {}, label))
    })
  )
  return inputs
}

// ---- Turn budgets (presets in config.json) and preview ----

function miniBar(zones: ZoneDurations): HTMLElement {
  const bar = el('div', { class: 'mini', 'aria-hidden': 'true' })
  for (const z of layoutZones(zones)) {
    bar.append(el('div', { style: `width:${(z.width * 100).toFixed(2)}%;background:var(--${z.name})` }))
  }
  return bar
}

function readZones(row: HTMLElement): { zones: ZoneDurations | null; error: string } {
  const zones = {} as ZoneDurations
  for (const name of ZONES) {
    const input = row.querySelector<HTMLInputElement>(`input[data-zone='${name}']`)!
    const v = input.value.trim() === '' ? NaN : Number(input.value)
    const bad = !Number.isFinite(v) || v < 0 || v > 600
    input.setAttribute('aria-invalid', String(bad))
    if (bad) return { zones: null, error: 'Each zone takes 0 to 600 seconds.' }
    zones[name] = v
  }
  if (zones.green + zones.amber + zones.red <= 0) return { zones: null, error: 'The zones must add up to more than 0 seconds.' }
  return { zones, error: '' }
}

function presetRow(p: Config['presets'][number]): HTMLElement {
  const error = el('p', { class: 'error', role: 'alert' })
  const radio = el('input', { type: 'radio', name: 'active-preset', value: p.id, 'aria-label': `Use ${p.name}` })
  const name = el('input', { type: 'text', class: 'name', maxlength: 40, 'aria-label': 'Budget name', 'data-field': 'name' })
  const zoneInputs = ZONES.map((z) =>
    el('input', { type: 'number', class: 'zone-input', min: 0, max: 600, step: 'any', 'data-zone': z, 'aria-label': `${z} seconds` })
  )
  const del = el('button', { class: 'icon', title: 'Delete budget', 'aria-label': `Delete ${p.name}`, 'data-action': 'delete' }, '✕')
  const line = el('div', { class: 'preset' }, radio, name, ...zoneInputs, el('span', { class: 'muted' }, 's'), del)
  const wrap = el('div', { class: 'preset-wrap', 'data-id': p.id }, line, miniBar(p.zones), error)

  radio.addEventListener('change', () => radio.checked && void send({ kind: 'activePreset', id: p.id }, error))
  name.addEventListener('change', () => {
    const value = name.value.trim()
    if (!value) {
      error.textContent = 'Give the budget a name.'
      return
    }
    void send({ kind: 'preset', id: p.id, name: value }, error)
  })
  for (const input of zoneInputs) {
    input.addEventListener('change', () => {
      const { zones, error: problem } = readZones(line)
      error.textContent = problem
      if (zones) void send({ kind: 'preset', id: p.id, zones }, error)
    })
  }
  del.addEventListener('click', () => {
    const current = snap?.config.presets.find((x) => x.id === p.id)
    if (current && confirm(`Delete the turn budget "${current.name}"?`)) void send({ kind: 'removePreset', id: p.id }, $('timing-error'))
  })
  return wrap
}

function renderPresets(c: Config): void {
  const container = $('presets')
  const key = c.presets.map((p) => p.id).join('|')
  if (key !== presetKey) {
    presetKey = key
    container.replaceChildren(...c.presets.map(presetRow))
  }
  for (const p of c.presets) {
    const wrap = container.querySelector<HTMLElement>(`[data-id='${p.id}']`)
    if (!wrap) continue
    const radio = wrap.querySelector<HTMLInputElement>('input[type=radio]')!
    radio.checked = p.id === c.activePresetId
    radio.setAttribute('aria-label', `Use ${p.name}`)
    setValue(wrap.querySelector<HTMLInputElement>('input[data-field=name]')!, p.name)
    for (const z of ZONES) {
      const input = wrap.querySelector<HTMLInputElement>(`input[data-zone='${z}']`)!
      if (!focused(input)) input.setAttribute('aria-invalid', 'false')
      setValue(input, String(p.zones[z]))
    }
    wrap.querySelector('.mini')!.replaceWith(miniBar(p.zones))
    const del = wrap.querySelector<HTMLButtonElement>('[data-action=delete]')!
    del.disabled = c.presets.length <= 1
    del.setAttribute('aria-label', `Delete ${p.name}`)
  }
  $<HTMLButtonElement>('add-preset').disabled = c.presets.length >= 20
}

function renderPreview(speed: number | null): void {
  for (const s of [1, 4]) $(`preview-${s}`).setAttribute('aria-pressed', String(speed === s))
  $<HTMLButtonElement>('preview-stop').disabled = speed === null
}

// ---- Listening ----

let guardInputs: Map<EchoGuard, HTMLInputElement>

const GUARD_HINT: Record<EchoGuard, string> = {
  auto: "Removes what your speakers play from the microphone, so meeting audio can't start a turn, and still hears you when you talk over someone. Falls back to the gate if that isn't available.",
  gate: "Your microphone doesn't count while the others talk. Stops speaker echo, but talking over someone barely registers.",
  off: "For headsets, where the speakers can't reach the microphone."
}
/** With the speaker sound off there are no others' voices to gate on. */
const GUARD_HINT_NO_SPEAKER: Partial<Record<EchoGuard, string>> = {
  auto: "Removes what your speakers play from the microphone, so meeting audio can't start a turn, and still hears you when you talk over someone. With the speaker sound off there's no gate to fall back on.",
  gate: 'The gate needs the speaker sound, which is off. Turn it on, or choose Automatic.'
}
const METHOD_LABEL: Record<GuardMethod, string> = { aec: 'echo cancellation', gate: 'the gate', none: 'none' }

/** "Communications - Microphone Array (USB Audio)" → "Microphone Array (USB Audio)" */
const bareLabel = (label: string): string => label.replace(/^(Default|Communications)\s+-\s+/, '')

function micOptions(devices: AudioDevice[], chosen: string, platform: string): { value: string; label: string }[] {
  const named = (base: string, id: string): string => {
    const d = devices.find((x) => x.id === id)
    return d ? `${base} (${bareLabel(d.label)})` : base
  }
  const options = [
    ...platformWords(platform).micDefaults.map(({ id, label }) => ({ value: id, label: named(label, id) })),
    ...devices.filter((d) => d.id !== 'communications' && d.id !== 'default').map((d) => ({ value: d.id, label: d.label || 'Microphone' }))
  ]
  if (!options.some((o) => o.value === chosen)) options.push({ value: chosen, label: 'Saved microphone (not connected)' })
  return options
}

function renderListening(s: SettingsSnapshot): void {
  const L = s.listening
  const c = s.config
  const button = $('listen')
  button.setAttribute('aria-pressed', String(L.on))
  button.textContent = L.on ? 'Stop timing' : 'Start timing'
  $('listen-status').textContent = !L.on
    ? 'Not timing'
    : L.state === 'error' || L.micSilent || L.outLoud
      ? "Can't time turns"
      : L.state === 'running'
        ? `Timing ${timingWhat(L.reason === 'meeting' && s.meeting.app ? APP_LABEL[s.meeting.app] : null)} · echo guard: ${METHOD_LABEL[L.method]}`
        : 'Starting…'
  $('listen-problem').textContent = L.on ? (L.error ?? L.warning ?? '') : ''

  const running = L.on && L.state === 'running'
  const speaker = c.audio.speakerSound
  $('level-hint').textContent = !running ? 'Press Start timing to see the levels.' : speaker ? '' : 'Others: the speaker sound is off.'
  if (!running) renderLevel({ me: 0, far: 0, meSpeech: false, farSpeech: false, suppressed: false })
  $('level-me').dataset.idle = String(!running)
  $('level-far').dataset.idle = String(!running || !speaker)
  $('level-me').querySelector('b')!.style.left = `${c.audio.vadThreshold * 100}%`

  const select = $<HTMLSelectElement>('mic')
  const chosen = micChoice(s.platform, c.audio.micDeviceId)
  const options = micOptions(s.devices, chosen, s.platform)
  const key = JSON.stringify(options)
  if (select.dataset.key !== key) {
    select.dataset.key = key
    select.replaceChildren(...options.map((o) => el('option', { value: o.value }, o.label)))
  }
  setValue(select, chosen)
  $('mic-hint').textContent =
    running && L.mic
      ? L.micFallback
        ? `The chosen microphone isn't there; using ${L.mic}.`
        : `In use: ${bareLabel(L.mic)}${L.micApp ? `, the same as ${L.micApp}` : ''}`
      : ''

  const sensitivity = $<HTMLInputElement>('sensitivity')
  setValue(sensitivity, String(Math.round((1 - c.audio.vadThreshold) * 100)))
  $('sensitivity-value').textContent = `${sensitivity.value}%`
  $<HTMLInputElement>('speaker-sound').checked = speaker
  for (const [guard, input] of guardInputs) {
    input.checked = c.audio.echoGuard === guard
    // The gate works on the others' voices; a saved Gate stays shown (checked) while the speaker sound is off.
    input.disabled = guard === 'gate' && !speaker && !input.checked
  }
  $('echo-hint').textContent = (!speaker ? GUARD_HINT_NO_SPEAKER[c.audio.echoGuard] : undefined) ?? GUARD_HINT[c.audio.echoGuard]
}

// ---- Meetings ----

const appInputs = new Map<MeetingApp, HTMLInputElement>()
const appBadges = new Map<MeetingApp, HTMLElement>()

function buildMeetingApps(): void {
  $('meeting-apps').replaceChildren(
    ...MEETING_APPS.map((app) => {
      const input = el('input', { type: 'checkbox', 'data-app': app })
      const badge = el('span', { class: 'badge', hidden: true }, 'in use')
      input.addEventListener('change', () => void send({ kind: 'meetingApp', app, on: input.checked }, $('meeting-error')))
      appInputs.set(app, input)
      appBadges.set(app, badge)
      return el('label', { class: 'check' }, input, el('span', {}, APP_LABEL[app]), badge)
    })
  )
}

const names = (apps: MeetingApp[]): string => apps.map((a) => APP_LABEL[a]).join(', ')

function meetingStatus(s: SettingsSnapshot): string {
  const M = s.meeting
  if (M.app) {
    const name = APP_LABEL[M.app]
    if (M.skipped) return `${name} is using the microphone. Timing is off for this meeting; Start timing turns it back on.`
    if (s.listening.reason === 'listen-now') return `${name} is using the microphone. You started timing yourself, so it goes on after the meeting.`
    return `${name} is using the microphone, so Turnwise times your turns until the meeting ends.`
  }
  const unticked = M.micApps.filter((a) => !s.config.audio.listenToApps[a])
  if (unticked.length > 0) return `${names(unticked)} ${unticked.length === 1 ? 'is' : 'are'} using the microphone (not ticked, so ignored).`
  return M.watch === 'poll' ? 'No meeting right now. Meetings are noticed within 5 seconds.' : 'No meeting right now.'
}

function renderMeetings(s: SettingsSnapshot): void {
  for (const app of MEETING_APPS) {
    appInputs.get(app)!.checked = s.config.audio.listenToApps[app]
    const badge = appBadges.get(app)!
    const inUse = s.meeting.micApps.includes(app)
    badge.hidden = !inUse
    badge.dataset.on = String(inUse && s.config.audio.listenToApps[app])
  }
  $('meeting-status').textContent = meetingStatus(s)
  $('meeting-error').textContent = s.meeting.error ? `Can't tell when meetings start: ${s.meeting.error} Start timing still works.` : ''
}

function renderLevel(level: VoiceLevel): void {
  const me = $('level-me')
  const far = $('level-far')
  me.querySelector('i')!.style.width = `${Math.round(level.me * 100)}%`
  far.querySelector('i')!.style.width = `${Math.round(level.far * 100)}%`
  me.dataset.speech = String(level.meSpeech && !level.suppressed)
  me.dataset.suppressed = String(level.suppressed)
  far.dataset.speech = String(level.farSpeech)
}

// ---- Stripe ----

let edgeInputs: Map<Edge, HTMLInputElement>
let escalationInputs: Map<EscalationIntensity, HTMLInputElement>

const ESCALATION_HINT: Record<EscalationIntensity, string> = {
  strong: 'Pulses and grows by 4 px for every 10 s over (up to 24 px), pulsing faster as it goes. Shows the overtime.',
  gentle: 'Pulses softly. Shows the overtime.',
  off: 'Shows the overtime only.'
}

function renderStripe(s: SettingsSnapshot): void {
  const c = s.config
  const select = $<HTMLSelectElement>('display')
  const auto = s.automatic
  const autoLabel = auto ? `Automatic (${s.displays[auto.index]?.label ?? 'display'}, ${auto.edge} edge)` : 'Automatic'
  const options = [
    { value: 'auto', label: autoLabel },
    ...s.displays.map((d) => ({ value: String(d.index), label: `${d.label} (${d.detail})` }))
  ]
  const optionsKey = JSON.stringify(options)
  if (select.dataset.key !== optionsKey) {
    select.dataset.key = optionsKey
    select.replaceChildren(...options.map((o) => el('option', { value: o.value }, o.label)))
  }
  setValue(select, s.placement?.pinned ? String(s.placement.index) : 'auto')
  $('display-hint').textContent = !s.placement
    ? 'No display found.'
    : s.placement.pinned
      ? 'Remembered for this arrangement of displays. Choose Automatic to go back.'
      : 'Automatic: the bottom edge of the largest external display, or the top edge of a laptop screen on its own.'
  for (const [edge, input] of edgeInputs) {
    input.checked = s.placement?.edge === edge
    input.disabled = !s.placement
  }

  const thickness = $<HTMLInputElement>('thickness')
  setValue(thickness, String(c.stripe.thicknessPx))
  $('thickness-value').textContent = `${thickness.value} px`
  for (const [level, input] of escalationInputs) input.checked = c.stripe.escalation === level
  $('escalation-hint').textContent = ESCALATION_HINT[c.stripe.escalation]
  $<HTMLInputElement>('capture').checked = c.stripe.excludeFromCapture
}

// ---- General ----

function renderGeneral(s: SettingsSnapshot): void {
  const words = platformWords(s.platform)
  const box = $<HTMLInputElement>('autostart')
  box.disabled = !s.autostart.supported
  // null: not chosen yet (the welcome window asks), so not registered.
  box.checked = s.autostart.supported && s.config.autostart === true
  $('autostart-label').textContent = words.autostart
  $('autostart-hint').textContent = !s.autostart.supported
    ? 'Available in the installed app.'
    : s.autostart.blockedByWindows
      ? (words.autostartBlocked ?? '')
      : ''
  $<HTMLInputElement>('summary').checked = s.config.notify.meetingSummary
  $('turns-path').textContent = s.paths.turns
  $('meetings-path').textContent = s.paths.meetings
  $<HTMLInputElement>('trace').checked = s.config.logging.trace
  $('trace-path').textContent = s.paths.trace
  $('config-path').textContent = s.paths.config
  $('version').textContent = `v${s.version}`
  $('notice').hidden = !s.notice
  $('notice-text').textContent = s.notice ?? ''
}

// ---- wiring ----

function render(s: SettingsSnapshot): void {
  snap = s
  renderPresets(s.config)
  renderPreview(s.preview)
  renderListening(s)
  renderMeetings(s)
  renderStripe(s)
  renderGeneral(s)
  document.body.dataset.loaded = 'yes'
}

function wire(): void {
  buildMeetingApps()
  guardInputs = radios(
    $('echo-guard'),
    'echo-guard',
    [
      { value: 'auto', label: 'Automatic' },
      { value: 'gate', label: 'Gate' },
      { value: 'off', label: 'Off' }
    ],
    (echoGuard) => void send({ kind: 'audio', echoGuard }, $('listening-error'))
  )
  edgeInputs = radios(
    $('edge'),
    'edge',
    [
      { value: 'bottom', label: 'Bottom' },
      { value: 'top', label: 'Top' }
    ],
    (edge) => {
      const index = snap?.placement?.index
      if (index !== undefined) void send({ kind: 'placement', pin: { index, edge } }, $('stripe-error'))
    }
  )
  escalationInputs = radios(
    $('escalation'),
    'escalation',
    [
      { value: 'strong', label: 'Strong' },
      { value: 'gentle', label: 'Gentle' },
      { value: 'off', label: 'Off' }
    ],
    (escalation) => void send({ kind: 'stripe', escalation }, $('stripe-error'))
  )

  $('add-preset').addEventListener('click', () => void send({ kind: 'addPreset' }, $('timing-error')))
  $('preview-1').addEventListener('click', () => void api.preview(1))
  $('preview-4').addEventListener('click', () => void api.preview(4))
  $('preview-stop').addEventListener('click', () => void api.preview(null))

  $('listen').addEventListener('click', () => void api.listen(!(snap?.listening.on ?? false)))
  $('mic').addEventListener('change', () => void send({ kind: 'audio', micDeviceId: $<HTMLSelectElement>('mic').value }, $('listening-error')))
  $('speaker-sound').addEventListener('change', () =>
    void send({ kind: 'speakerSound', on: $<HTMLInputElement>('speaker-sound').checked }, $('listening-error'))
  )
  const sensitivity = $<HTMLInputElement>('sensitivity')
  sensitivity.addEventListener('input', () => ($('sensitivity-value').textContent = `${sensitivity.value}%`))
  sensitivity.addEventListener('change', () => {
    const vadThreshold = Math.round(100 - Number(sensitivity.value)) / 100
    void send({ kind: 'audio', vadThreshold }, $('listening-error'))
  })

  $('display').addEventListener('change', () => {
    const value = $<HTMLSelectElement>('display').value
    const edge = snap?.placement?.edge ?? 'bottom'
    void send({ kind: 'placement', pin: value === 'auto' ? null : { index: Number(value), edge } }, $('stripe-error'))
  })
  const thickness = $<HTMLInputElement>('thickness')
  thickness.addEventListener('input', () => ($('thickness-value').textContent = `${thickness.value} px`))
  thickness.addEventListener('change', () => void send({ kind: 'stripe', thicknessPx: Number(thickness.value) }, $('stripe-error')))
  $('capture').addEventListener('change', () =>
    void send({ kind: 'stripe', excludeFromCapture: $<HTMLInputElement>('capture').checked }, $('stripe-error'))
  )
  $('trace').addEventListener('change', () => void send({ kind: 'trace', on: $<HTMLInputElement>('trace').checked }, $('general-error')))
  $('autostart').addEventListener('change', () => void send({ kind: 'autostart', on: $<HTMLInputElement>('autostart').checked }, $('general-error')))
  $('summary').addEventListener('change', () => void send({ kind: 'meetingSummary', on: $<HTMLInputElement>('summary').checked }, $('general-error')))
  $('open-logs').addEventListener('click', () => void api.open('logs'))
  $('open-config').addEventListener('click', () => void api.open('config'))
  $('notice-edit').addEventListener('click', () => void api.open('config'))
}

declare global {
  interface Window {
    __settingsDebug: () => { snapshot: SettingsSnapshot | null }
  }
}
window.__settingsDebug = () => ({ snapshot: snap })

/** "Edit budgets…" in the tray opens Settings at that section. */
function showSection(id: string): void {
  document.getElementById(id)?.scrollIntoView({ block: 'start' })
  document.body.dataset.section = id
}

wire()
api.onSnapshot(render)
api.onSection(showSection)
api.onLevel((level) => {
  if (snap?.listening.on && snap.listening.state === 'running') renderLevel(level)
})
void api.get().then((s) => s && render(s))
document.body.dataset.ready = 'yes'
