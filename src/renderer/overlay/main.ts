// Stripe renderer. ?edge=top|bottom says which window edge the stripe hugs. ?mode=:
//   live   – the app: renders the StripeState main sends (overlay:state)
//   static – dim 20/20/20 zones only (the smoke test loads the page this way).

import type { StripeState } from '../../core/stripe-state'
import { fillFractions, layoutZones, type ZoneDurations, type ZoneName } from '../../core/zones'

const STATIC_ZONES: ZoneDurations = { green: 20, amber: 20, red: 20 }
const PILL_GAP = 4

const stripe = document.getElementById('stripe')!
const pill = document.getElementById('pill')!
let zonesKey = ''
let fills: Partial<Record<ZoneName, HTMLElement>> = {}
let last: StripeState | null = null

function buildZones(d: ZoneDurations): void {
  const key = JSON.stringify(d)
  if (key === zonesKey) return
  zonesKey = key
  fills = {}
  stripe.replaceChildren()
  for (const zone of layoutZones(d)) {
    const el = document.createElement('div')
    el.className = 'zone'
    el.dataset.zone = zone.name
    el.style.width = `${zone.width * 100}%`
    const track = document.createElement('div')
    track.className = 'track'
    track.style.background = `var(--${zone.name})`
    const fill = document.createElement('div')
    fill.className = 'fill'
    fill.style.background = `var(--${zone.name})`
    el.append(track, fill)
    stripe.appendChild(el)
    fills[zone.name] = fill
  }
}

function render(s: StripeState): void {
  last = s
  buildZones(s.zones)
  const f = fillFractions(s.zones, s.barS)
  for (const name of ['green', 'amber', 'red'] as const) {
    const el = fills[name]
    if (el) el.style.width = `${f[name] * 100}%`
  }
  document.body.dataset.phase = s.phase
  document.body.dataset.visible = String(s.visible)
  stripe.style.height = `${s.thicknessPx}px`
  stripe.style.opacity = String(s.opacity)
  pill.hidden = !s.pill
  pill.textContent = s.pill ?? ''
  pill.style.setProperty('--pill-offset', `${s.thicknessPx + PILL_GAP}px`)
}

function idle(zones: ZoneDurations): StripeState {
  return { zones, phase: 'idle', barS: 0, thicknessPx: 6, opacity: 1, pill: null, visible: true }
}

/** What the page shows right now, for `npm run e2e`. */
function debug(): Record<string, unknown> {
  const zones = [...stripe.querySelectorAll<HTMLElement>('.zone')]
  const total = stripe.getBoundingClientRect().width || 1
  return {
    mode: document.body.dataset.mode,
    edge: document.body.dataset.edge,
    phase: document.body.dataset.phase,
    visible: document.body.dataset.visible !== 'false',
    thicknessPx: stripe.getBoundingClientRect().height,
    opacity: Number(stripe.style.opacity || 1),
    zoneWidths: zones.map((z) => z.getBoundingClientRect().width / total),
    fills: Object.fromEntries(
      zones.map((z) => {
        const w = z.getBoundingClientRect().width
        const fw = z.querySelector<HTMLElement>('.fill')!.getBoundingClientRect().width
        return [z.dataset.zone, w > 0 ? fw / w : 0]
      })
    ),
    pill: pill.hidden ? null : pill.textContent,
    state: last
  }
}

declare global {
  interface Window {
    __stripeDebug: () => Record<string, unknown>
  }
}
window.__stripeDebug = debug

const params = new URLSearchParams(location.search)
const mode = params.get('mode') ?? 'static'
document.body.dataset.mode = mode
document.body.dataset.edge = params.get('edge') === 'top' ? 'top' : 'bottom'

if (mode === 'live') window.tt.overlay.onState(render)
else render(idle(STATIC_ZONES))

document.body.dataset.ready = 'yes'
