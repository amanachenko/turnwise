// What the tray shows: the icon's state, the tooltip and the wording of the Timing item. Pure; main/tray.ts and
// main/tray-icon.ts draw it.
//
// The code says "listening"; the user sees "timing" (from 0.3.8: "listening" sounded like eavesdropping).
//
// Icon states (S13): Not timing (an outline) · Timing (green dots; faded while it starts) · Talking (the bubble
// fills in the zone colour) · Over budget (solid red, pulsing in two steps in time with the stripe) · Can't time
// turns (an amber "!"). A skipped meeting looks like Not timing. After a turn the icon keeps its fill for as long as
// the stripe holds it. The panel (core/panel.ts) shows the same icon before its status line.

import { escalation, formatOvertime, type EscalationIntensity } from './escalation'
import type { ArmingState } from './meetings'
import { formatClock } from './stripe-state'
import type { TurnView } from './turn-machine'
import { overtimeS, totalBudget, zoneAt, type ZoneDurations, type ZoneName } from './zones'

/** The icon's look (`tray.icon` in config.json; no Settings UI). The ring was the runner-up in the 2026-11-19
 *  redesign, kept to try after some time with the bubble. */
export const TRAY_ICON_STYLES = ['bubble', 'ring'] as const
export type TrayIconStyle = (typeof TRAY_ICON_STYLES)[number]

/**
 * Steps of the fill during a turn: the icon is redrawn only when the fill moves a step, every 3 s for a 1:00 budget
 * (about one pixel row of the bubble at 175 %).
 */
export const FILL_STEPS = 20

export type TrayIcon =
  | { kind: 'off' }
  | { kind: 'listening'; starting: boolean }
  /** `fill`: how much of the budget has gone (0..1, in FILL_STEPS); `marks`: where amber and red start (0..1). */
  | { kind: 'talking'; zone: ZoneName; fill: number; marks: readonly [number, number] }
  /** `opacity`: 1, or the pulse's dimmed step. */
  | { kind: 'over'; opacity: number }
  | { kind: 'error' }

/** Listening as the tray sees it: off, opening the mic, hearing voice, or failed. */
export type ListeningState = 'off' | 'starting' | 'on' | 'error'

const r3 = (x: number): number => Math.round(x * 1000) / 1000

/** The turn's bar is running or held. */
function turnShown(view: TurnView): boolean {
  return view.phase === 'talking' || view.phase === 'grace' || view.phase === 'holding'
}

/**
 * The icon for this moment. Over budget it pulses in two steps, full and dimmed, dimmed while the stripe's own pulse
 * is in its darker half; the dimmed step is the stripe's lowest opacity (Escalation: Strong 40 %, Gentle 65 %, Off
 * no pulse). A held bar doesn't pulse, like the stripe. `pulse` false keeps it solid (`npm run perf` compares both).
 */
export function trayIcon(
  view: TurnView,
  zones: ZoneDurations,
  listening: ListeningState,
  intensity: EscalationIntensity,
  pulse = true
): TrayIcon {
  if (turnShown(view)) {
    const over = overtimeS(zones, view.barS)
    if (over > 0) {
      let opacity = 1
      if (pulse && view.phase !== 'holding') {
        const e = escalation(over, intensity, 0)
        const half = e.pulsePhase - Math.floor(e.pulsePhase)
        if (e.pulseHz > 0 && half >= 0.25 && half < 0.75) opacity = r3(1 - e.pulseDepth)
      }
      return { kind: 'over', opacity }
    }
    const total = totalBudget(zones)
    return {
      kind: 'talking',
      zone: zoneAt(zones, view.barS) ?? 'green',
      fill: Math.floor(Math.min(1, view.barS / total) * FILL_STEPS) / FILL_STEPS,
      marks: [r3(zones.green / total), r3((zones.green + zones.amber) / total)]
    }
  }
  switch (listening) {
    case 'error':
      return { kind: 'error' }
    case 'starting':
    case 'on':
      return { kind: 'listening', starting: listening === 'starting' }
    default:
      return { kind: 'off' }
  }
}

export interface ListeningAction {
  /** What choosing it does, in words. */
  label: string
  /** The Listening switch's new position. */
  on: boolean
  glyph: 'play' | 'pause' | 'stop'
}

/**
 * The menu's Timing item says what choosing it does (it was a "Listening" check box until 0.3.6, whose meaning
 * changed in meetings): Start timing · Stop timing · Skip the rest of this meeting · Resume timing this meeting.
 */
export function listeningAction(s: ArmingState): ListeningAction {
  if (s.meeting) {
    return s.skipped
      ? { label: 'Resume timing this meeting', on: true, glyph: 'play' }
      : { label: 'Skip the rest of this meeting', on: false, glyph: 'pause' }
  }
  return s.listenNow ? { label: 'Stop timing', on: false, glyph: 'stop' } : { label: 'Start timing', on: true, glyph: 'play' }
}

/** What the state line needs (the panel's first line and the tooltip's). */
export interface StatusInput {
  listening: ListeningState
  /** The meeting app ("Teams"), or null outside meetings. */
  app: string | null
  /** The meeting is being skipped (Timing turned off during it). */
  skipped: boolean
  /** How long the meeting has been on, in seconds. */
  sinceS: number | null
  /** At least one meeting app is ticked in Settings, so a call starts timing. */
  appsChosen: boolean
}

/**
 * The state in a few words (S22), as the panel's status line and the tooltip's first line say it: a word that says
 * whether it's on, then what it's on for. "Off · starts with your next call" · "Starting…" · "On · Teams · 24 min" ·
 * "On · until you stop it" · "Paused · this Teams meeting" · "Can't time turns". Until 0.3.13 it was a sentence
 * ("Between meetings", "Timing this Teams meeting"), which took a few reads.
 */
export function timingStatus(s: StatusInput): { word: string; detail: string | null } {
  switch (s.listening) {
    case 'error':
      return { word: "Can't time turns", detail: null }
    case 'starting':
      return { word: 'Starting…', detail: null }
    case 'on':
      if (!s.app) return { word: 'On', detail: 'until you stop it' }
      return { word: 'On', detail: s.sinceS !== null && s.sinceS >= 60 ? `${s.app} · ${Math.floor(s.sinceS / 60)} min` : s.app }
    default:
      if (s.skipped && s.app) return { word: 'Paused', detail: `this ${s.app} meeting` }
      return { word: 'Off', detail: s.appsChosen ? 'starts with your next call' : 'no meeting apps chosen' }
  }
}

export interface TooltipInput extends StatusInput {
  /** Why listening failed. */
  error: string | null
  view: TurnView
  zones: ZoneDurations
  /** The last turn's length, since listening last started. */
  lastTurnS: number | null
  /** The active budget, "Coach 1:00". */
  budget: string
}

/** Windows cuts tray tooltips at 127 characters. */
const TOOLTIP_LINE_MAX = 80

function shorten(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`
}

/** "this Teams meeting", or "your turns" outside meetings (the Settings window's Timing line). */
export function timingWhat(app: string | null): string {
  return app ? `this ${app} meeting` : 'your turns'
}

/** First line: the panel's status line, "On · Teams · 24 min"; a failure says why, "Can't time turns: …". */
export function tooltipStatus(t: TooltipInput): string {
  if (t.listening === 'error') return shorten(`Can't time turns: ${t.error ?? 'unknown problem'}`, TOOLTIP_LINE_MAX)
  const { word, detail } = timingStatus(t)
  return detail ? `${word} · ${detail}` : word
}

/** Second line: the turn and the budget, "Talking 0:30 · Coach 1:00", "Last turn 0:45 · Coach 1:00". */
export function tooltipTurn(t: TooltipInput): string {
  const { view } = t
  if (view.phase === 'talking' || view.phase === 'grace') {
    const over = overtimeS(t.zones, view.barS)
    return `Talking ${formatClock(view.barS)}${over > 0 ? ` (${formatOvertime(over)})` : ''} · ${t.budget}`
  }
  // A held bar shows the turn's length; a draining one shrinks, so it's the logged length then.
  const last = view.phase === 'holding' ? view.barS : t.lastTurnS
  return last !== null ? `Last turn ${formatClock(last)} · ${t.budget}` : `Turn budget: ${t.budget}`
}
