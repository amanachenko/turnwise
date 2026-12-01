// What the stripe shows for a TurnView. Pure; main sends the result to the overlay page. (The tray: tray-look.ts.)

import { escalation, formatOvertime, pulseOpacity, type EscalationIntensity } from './escalation'
import type { TurnView } from './turn-machine'
import { overtimeS, type ZoneDurations } from './zones'

export interface StripeLook {
  thicknessPx: number
  escalation: EscalationIntensity
}

export interface StripeState {
  zones: ZoneDurations
  phase: TurnView['phase']
  /** Seconds of fill. */
  barS: number
  thicknessPx: number
  /** 1 = full strength; dips while the over-budget pulse runs. */
  opacity: number
  /** Overtime pill text ("+0:25"), or null. */
  pill: string | null
  /** False: the page fades the stripe out (see stripeVisible). */
  visible: boolean
}

/**
 * `speed` > 1 is a sped-up preview: the bar runs faster, but the pulse keeps its real-time rate (1–2 Hz),
 * so a 4× preview doesn't flash at 4–8 Hz.
 */
export function stripeState(view: TurnView, zones: ZoneDurations, look: StripeLook, speed = 1): StripeState {
  const base: StripeState = {
    zones,
    phase: view.phase,
    barS: view.barS,
    thicknessPx: look.thicknessPx,
    opacity: 1,
    pill: null,
    visible: true
  }
  const over = overtimeS(zones, view.barS)
  switch (view.phase) {
    case 'talking':
    case 'grace': {
      const e = escalation(over, look.escalation, look.thicknessPx)
      const opacity = pulseOpacity({ ...e, pulsePhase: e.pulsePhase / speed })
      return { ...base, thicknessPx: e.thicknessPx, opacity, pill: over > 0 ? formatOvertime(over) : null }
    }
    case 'holding': {
      // Frozen: keep the size it reached, stop pulsing, keep the pill.
      const e = escalation(over, look.escalation, look.thicknessPx)
      return { ...base, thicknessPx: e.thicknessPx, pill: over > 0 ? formatOvertime(over) : null }
    }
    default:
      return base
  }
}

/** A turn is on the stripe: running, or its bar holding or draining. */
export function isAnimating(view: TurnView): boolean {
  return view.phase === 'talking' || view.phase === 'grace' || view.phase === 'holding' || view.phase === 'draining'
}

/**
 * How often main redraws the stripe (ms). Every frame goes through the page, Chromium's compositor and its GPU
 * process, and during a video call a frame costs several times more, so the stripe redraws only as often as it
 * has to.
 */
export const FRAME_MS = {
  /** The fill creeping along: a 60 s bar on a 1920 px stripe moves about 3 px a step. */
  fill: 100,
  /** Over budget: the 1–2 Hz pulse needs finer steps to look smooth. */
  pulse: 50,
  /** The 1 s drain, and sped-up previews. */
  fast: 33,
  /** Held: nothing moves (and nothing is sent: the overlay drops repeats); only the hold must end on time. */
  hold: 250
} as const

/** The redraw interval for what the stripe shows; null when nothing moves. `speed` > 1 is a sped-up preview. */
export function frameIntervalMs(view: TurnView, zones: ZoneDurations, look: StripeLook, speed = 1): number | null {
  switch (view.phase) {
    case 'talking':
    case 'grace': {
      if (speed > 1) return FRAME_MS.fast
      const pulsing = escalation(overtimeS(zones, view.barS), look.escalation, look.thicknessPx).pulseHz > 0
      return pulsing ? FRAME_MS.pulse : FRAME_MS.fill
    }
    case 'holding':
      return FRAME_MS.hold
    case 'draining':
      return FRAME_MS.fast
    default:
      return null
  }
}

/** The stripe shows while armed (a meeting, or listening). A turn's bar and a preview show it too, until drained. */
export function stripeVisible(view: TurnView, armed: boolean, previewing: boolean): boolean {
  return armed || previewing || isAnimating(view)
}

/** 75 → "1:15". */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
