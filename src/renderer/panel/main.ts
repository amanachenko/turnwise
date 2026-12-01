// The tray panel's page (S14; layout A from S22). Main sends what to show (core/panel.ts: PanelState) whenever it
// changes while the panel is open; the page draws it, reports its height so the window fits it, and sends button
// presses back. Esc closes the panel; a click elsewhere closes it too (main sees the window lose focus).
// From S21 the page stays loaded in a hidden window between opens: each open starts with 'panel:open', which the
// page answers with its height once it has drawn that state, and main shows the window then.

import type { PanelBudget, PanelState, PanelToday, PanelTurn } from '../../core/panel'
import type { TrayIcon, TrayIconStyle } from '../../core/tray-look'
import type { ZoneDurations, ZoneName } from '../../core/zones'

const api = window.tt.panel
const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T
const ZONES: readonly ZoneName[] = ['green', 'amber', 'red']

let state: PanelState | null = null
let markerKey = ''
let budgetsKey = ''
let problemsKey = ''
let todayKey = ''
let height = 0

/** Sets text only when it changes (the panel re-renders 10–20 times a second during a turn). */
function setText(id: string, text: string): void {
  const node = $(id)
  if (node.textContent !== text) node.textContent = text
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v)
  node.append(...children)
  return node
}

// ---- the state marker: the tray icon (main/tray-icon.ts), drawn as SVG on a 100-unit grid ----

const ZONE_HEX: Record<ZoneName, string> = { green: '#2ecc71', amber: '#f5a623', red: '#e74c3c' }
const INK = '#1b1b1b'
/** The tray's outline: 1/14 of the icon. */
const LW = 100 / 14
/** The bubble: a rounded rectangle with a tail at the lower left (tray-icon.ts bubble()). */
const BODY = 'M28 10H72A20 20 0 0 1 92 30V50A20 20 0 0 1 72 70H47L20 94L30 70H28A20 20 0 0 1 8 50V30A20 20 0 0 1 28 10Z'

const dotsSvg = (fill: string): string => [31, 50, 69].map((x) => `<circle cx="${x}" cy="40" r="7.2" fill="${fill}"/>`).join('')

/** The amber "!" badge at the lower right; `masked` is what it cuts a gap into. */
function badgeSvg(masked: string): string {
  return (
    `<mask id="mk-gap"><rect width="100" height="100" fill="#fff"/><circle cx="75" cy="75" r="32.5" fill="#000"/></mask>` +
    `<g mask="url(#mk-gap)">${masked}</g><circle cx="75" cy="75" r="25" fill="${ZONE_HEX.amber}"/>` +
    `<rect x="70.8" y="59.5" width="8.4" height="19.5" fill="${INK}"/><circle cx="75" cy="86" r="5.2" fill="${INK}"/>`
  )
}

function bubbleSvg(icon: TrayIcon): string {
  // An outline inside the body, as the tray draws it.
  const edge = (stroke: string, opacity = 1): string =>
    `<path d="${BODY}" fill="none" stroke="${stroke}" stroke-width="${2 * LW}" clip-path="url(#mk-body)" opacity="${opacity}"/>`
  const clip = `<clipPath id="mk-body"><path d="${BODY}"/></clipPath>`
  switch (icon.kind) {
    case 'off':
      return clip + edge('currentColor', 0.7)
    case 'listening':
      return clip + edge('currentColor') + dotsSvg(ZONE_HEX.green)
    case 'talking': {
      const z = ZONE_HEX[icon.zone]
      const top = 70 - 60 * icon.fill
      return `${clip}<path d="${BODY}" fill="${z}" opacity="0.22"/><rect x="0" y="${top}" width="100" height="${100 - top}" fill="${z}" clip-path="url(#mk-body)"/>${edge(z)}`
    }
    case 'over':
      return `<path d="${BODY}" fill="${ZONE_HEX.red}"/>${dotsSvg('#ffffff')}`
    case 'error':
      return clip + badgeSvg(edge('currentColor', 0.45))
  }
}

function ringSvg(icon: TrayIcon): string {
  const circle = (r: number, stroke: string, width: number, extra = ''): string =>
    `<circle cx="50" cy="50" r="${r}" fill="none" stroke="${stroke}" stroke-width="${width}" ${extra}/>`
  const track = circle(35, 'currentColor', 19, 'opacity="0.22"')
  const centre = (fill: string): string => `<circle cx="50" cy="50" r="12" fill="${fill}"/>`
  switch (icon.kind) {
    case 'off':
      return circle(40, 'currentColor', LW * 1.15, 'opacity="0.7"')
    case 'listening':
      return track + centre(ZONE_HEX.green)
    case 'talking': {
      // Each zone's arc, clockwise from 12 o'clock, up to the fill.
      const [amberAt, redAt] = icon.marks
      const arcs = (
        [
          ['green', 0, amberAt],
          ['amber', amberAt, redAt],
          ['red', redAt, 1]
        ] as const
      )
        .filter(([, from]) => icon.fill > from)
        .map(([zone, from, to]) => {
          const len = Math.min(to, icon.fill) - from
          return circle(35, ZONE_HEX[zone], 19, `pathLength="1" stroke-dasharray="${len} 1" stroke-dashoffset="${-from}" transform="rotate(-90 50 50)"`)
        })
      return track + arcs.join('') + centre(ZONE_HEX[icon.zone])
    }
    case 'over':
      return circle(36, ZONE_HEX.red, 24) + centre(ZONE_HEX.red)
    case 'error':
      return badgeSvg(circle(40, 'currentColor', LW * 1.15, 'opacity="0.45"'))
  }
}

function renderMarker(icon: TrayIcon, style: TrayIconStyle): void {
  const key = JSON.stringify([icon, style])
  if (key === markerKey) return
  markerKey = key
  const opacity = icon.kind === 'listening' && icon.starting ? 0.5 : 1
  const inner = style === 'ring' ? ringSvg(icon) : bubbleSvg(icon)
  $('marker').innerHTML = `<svg width="18" height="18" viewBox="0 0 100 100" opacity="${opacity}">${inner}</svg>`
}

// ---- the rest ----

/** Zone segments sized by their seconds (a zone of 0 s is left out); `fill` fills them. */
function bar(container: HTMLElement, zones: ZoneDurations, fill?: Record<ZoneName, number>): void {
  const key = ZONES.map((z) => zones[z]).join('/')
  if (container.dataset.key !== key) {
    container.dataset.key = key
    container.replaceChildren(
      ...ZONES.filter((z) => zones[z] > 0).map((z) => el('div', { class: 'seg', 'data-zone': z, style: `flex: ${zones[z]} 1 0` }, el('i')))
    )
  }
  for (const seg of container.querySelectorAll<HTMLElement>('.seg')) {
    const z = seg.dataset.zone as ZoneName
    seg.querySelector('i')!.style.width = `${((fill ? fill[z] : 1) * 100).toFixed(1)}%`
  }
}

function renderTurn(t: PanelTurn | null): void {
  const box = $('turn')
  box.hidden = !t
  if (!t) return
  box.dataset.tone = t.tone ?? 'none'
  bar($('turn-bar'), t.zones, t.fill)
  setText('turn-clock', t.clock)
}

function renderBudgets(budgets: PanelBudget[]): void {
  const container = $('budgets')
  const key = JSON.stringify(budgets.map((b) => [b.id, b.name, b.total, b.zones]))
  if (key !== budgetsKey) {
    budgetsKey = key
    container.replaceChildren(
      ...budgets.map((b) => {
        const chip = el('button', { class: 'chip', type: 'button', 'data-id': b.id }, el('span', { class: 'row' }, el('b', {}, b.name), el('span', { class: 'mono' }, b.total)))
        const mini = el('div', { class: 'bar', 'aria-hidden': 'true' })
        bar(mini, b.zones)
        chip.append(mini)
        chip.addEventListener('click', () => api.act({ kind: 'preset', id: b.id }))
        return chip
      })
    )
  }
  for (const b of budgets) {
    const chip = container.querySelector<HTMLElement>(`[data-id='${CSS.escape(b.id)}']`)
    if (!chip) continue
    chip.setAttribute('aria-pressed', String(b.active))
    chip.title = b.label
    chip.setAttribute('aria-label', b.label)
  }
}

/** "1 h 52 min" with the numbers large and the units small. */
function bigNumbers(text: string): (Node | string)[] {
  return text.split(/(\d+)/).filter(Boolean).map((part) => (/^\d+$/.test(part) ? el('span', { class: 'n' }, part) : part))
}

function renderToday(t: PanelToday): void {
  const key = JSON.stringify(t)
  if (key === todayKey) return
  todayKey = key
  setText('today-meetings', t.meetings ? ` · ${t.meetings}` : '')
  $('today-empty').hidden = t.tiles !== null
  $('today-tiles').hidden = t.tiles === null
  if (t.tiles) {
    $('tile-talk').replaceChildren(...bigNumbers(t.tiles.talk))
    // No share before any voices were heard in a meeting: a dash.
    $('tile-share').replaceChildren(...(t.tiles.share ? bigNumbers(t.tiles.share) : [el('span', { class: 'n' }, '–')]))
    const over = $('tile-over')
    over.replaceChildren(...bigNumbers(String(t.tiles.over)))
    over.classList.toggle('over', t.tiles.over > 0)
    setText('tile-over-words', t.tiles.overWords)
  }
  $('today-last').hidden = !t.last
  if (t.last) {
    setText('last-title', t.last.title)
    $('last-numbers').replaceChildren(
      el('b', {}, t.last.length),
      ...(!t.last.timed ? [' · not timed'] : t.last.share ? [' · you ', el('b', {}, t.last.share)] : [])
    )
  }
}

const ACTION = {
  stop: { text: 'Stop', label: 'Stop timing' },
  resume: { text: 'Resume', label: 'Resume timing this meeting' }
} as const

function render(s: PanelState): void {
  state = s
  renderMarker(s.icon, s.iconStyle)
  setText('status-word', s.status.word)
  setText('status-detail', s.status.detail ? ` · ${s.status.detail}` : '')
  $('status').title = s.status.detail ? `${s.status.word} · ${s.status.detail}` : s.status.word
  const action = $('action')
  action.hidden = !s.action
  if (s.action) {
    setText('action', ACTION[s.action].text)
    action.title = ACTION[s.action].label
    action.setAttribute('aria-label', ACTION[s.action].label)
  }
  renderTurn(s.turn)
  const problems = JSON.stringify(s.problems)
  if (problems !== problemsKey) {
    problemsKey = problems
    $('problems').replaceChildren(...s.problems.map((p) => el('div', { class: 'problem', role: 'alert' }, p)))
  }
  renderBudgets(s.budgets)
  renderToday(s.today)
  document.body.dataset.loaded = 'yes'
  reportHeight()
}

const measure = (): number => Math.ceil(document.querySelector('main')!.getBoundingClientRect().height)

/** The window fits the page: tell main when the height changes (a problem line, the last meeting, more budgets). */
function reportHeight(): void {
  if (!state) return
  const h = measure()
  if (h === height) return
  height = h
  api.size(h)
}

/** Opening: draw the state from the top (no focus left on a button from last time), then give main the height. */
function open(s: PanelState): void {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  render(s)
  height = measure()
  api.opened(height)
}

function wire(): void {
  // Stop turns timing off; Resume turns it back on for the skipped meeting.
  $('action').addEventListener('click', () => {
    if (state?.action) api.act({ kind: 'listen', on: state.action === 'resume' })
  })
  $('settings').addEventListener('click', () => api.act({ kind: 'settings' }))
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') api.act({ kind: 'close' })
  })
}

declare global {
  interface Window {
    __panelDebug: () => { state: PanelState | null; height: number }
  }
}
window.__panelDebug = () => ({ state, height })

wire()
new ResizeObserver(reportHeight).observe(document.querySelector('main')!)
api.onState(render)
api.onOpen(open)
document.body.dataset.ready = 'yes'
