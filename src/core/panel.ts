// The tray panel (S14, S22, S23): what it says, and where it opens. Pure; main/panel-window.ts shows it and
// renderer/panel draws it. A left click on the tray icon opens it, like Windows' own Wi-Fi and volume flyouts; a
// second click, Esc or a click elsewhere closes it.
//
// Top to bottom:
// - the status line: the tray icon as it is now, the state in a few words ("Off · starts with your next call",
//   "On · Teams · 24 min"; tray-look.ts timingStatus), a button only in two states (Stop after timing was started by
//   hand, Resume in a skipped meeting), and a cog for Settings;
// - while timing, the turn's bar with a clock in the zone's colour ("+0:15" in red over budget, a grey 0:00 at rest);
// - problems, as the right-click menu shows them;
// - the turn budgets as buttons;
// - today, as tiles: "Today · 3 meetings", then three big numbers with the words that finish them ("40 min /
//   talking", "25 % / of the talk", "2 / turns over budget", red when any), and between meetings the last one
//   ("Teams 10:00–10:30" on the left, "30 min · you 25 %" on the right). Earlier versions said this in sentences,
//   which were hard to read at a glance, and had more controls (a Timing switch, a privacy line, Edit budgets, Open
//   logs, Quit). Starting and skipping timing stay in the right-click menu and Settings.

import { formatOvertime } from './escalation'
import type { ArmingState } from './meetings'
import { budgetTotal, type Preset } from './presets'
import { formatClock } from './stripe-state'
import { lastMeetingParts, minutes, percent, type DayStats, type LastMeetingParts, type MeetingSummary } from './today'
import { timingStatus, trayIcon, type ListeningState, type TrayIcon, type TrayIconStyle } from './tray-look'
import type { TurnView } from './turn-machine'
import { fillFractions, overtimeS, zoneAt, type ZoneDurations, type ZoneName } from './zones'

export interface PanelBudget {
  id: string
  name: string
  /** "1:00" */
  total: string
  /** "Coach · 1:00 · amber 0:20 · red 0:40", for its tooltip and screen readers. */
  label: string
  zones: ZoneDurations
  active: boolean
}

export interface PanelTurn {
  zones: ZoneDurations
  /** How full each zone is, 0..1. */
  fill: Record<ZoneName, number>
  /** "0:30"; "+0:15" over budget; after a turn, its length while the bar holds and drains; "0:00" at rest. */
  clock: string
  /** The clock's colour: the zone (red over budget), or null for grey at rest. */
  tone: ZoneName | null
}

/** Today's three numbers, each with the words under it. */
export interface PanelTiles {
  /** "42 min", "1 h 52 min" (talking) */
  talk: string
  /** "30 %" of the talk; null before any voices were heard in a meeting (a dash). */
  share: string | null
  /** Turns over budget, red when any. */
  over: number
  /** "turns over budget", "turn over budget" */
  overWords: string
}

export interface PanelToday {
  /** Next to "Today": "5 meetings", "no meetings yet"; null with nothing to count, when it says "No meetings yet" alone. */
  meetings: string | null
  tiles: PanelTiles | null
  /** Between meetings, the last one. */
  last: LastMeetingParts | null
}

export interface PanelState {
  /** The tray icon for this moment, without the over-budget pulse. */
  icon: TrayIcon
  iconStyle: TrayIconStyle
  /** "On" and "Teams · 24 min". */
  status: { word: string; detail: string | null }
  /** The one button by the status: Stop (timing started by hand) or Resume (a skipped meeting). */
  action: 'stop' | 'resume' | null
  /** The turn's bar, while timing (or while a turn's bar drains after it stopped). */
  turn: PanelTurn | null
  /** Audio or settings problems, as the right-click menu shows them; why timing failed comes first. */
  problems: string[]
  budgets: PanelBudget[]
  today: PanelToday
}

export interface PanelInput {
  listening: ListeningState
  arm: ArmingState
  /** The meeting app ("Teams"), or null outside meetings. */
  app: string | null
  /** How long the meeting has been on. */
  sinceS: number | null
  view: TurnView
  /** The last turn's length, since listening last started. */
  lastTurnS: number | null
  preset: Preset
  iconStyle: TrayIconStyle
  /** The budgets, each with its label. */
  budgets: readonly { preset: Preset; label: string }[]
  /** At least one meeting app is ticked in Settings. */
  appsChosen: boolean
  problems: readonly string[]
  today: DayStats
  last: MeetingSummary | null
  /** The last meeting's app label. */
  lastApp: string | null
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

/** The clock for a turn of `lengthS`: its length in the zone's colour, or the overtime in red. */
function clock(zones: ZoneDurations, lengthS: number): Pick<PanelTurn, 'clock' | 'tone'> {
  const over = overtimeS(zones, lengthS)
  if (over > 0) return { clock: formatOvertime(over), tone: 'red' }
  return { clock: formatClock(lengthS), tone: zoneAt(zones, lengthS) ?? 'green' }
}

function turn(p: PanelInput): PanelTurn | null {
  const { view } = p
  if (p.listening !== 'on' && view.phase === 'idle') return null
  const zones = p.preset.zones
  const fill = fillFractions(zones, view.barS)
  switch (view.phase) {
    case 'talking':
    case 'grace':
    case 'holding':
      return { zones, fill, ...clock(zones, view.barS) }
    case 'draining':
      // The bar shrinks; the clock keeps the turn's length, as logged.
      return { zones, fill, ...clock(zones, p.lastTurnS ?? view.barS) }
    default:
      return { zones, fill, clock: '0:00', tone: null }
  }
}

function today(p: PanelInput): PanelToday {
  const t = p.today
  const last = !p.arm.meeting && p.last ? lastMeetingParts(p.last, p.lastApp ?? p.last.entry.app) : null
  // Nothing yet today (timing by hand counts turns before any meeting).
  if (t.meetings === 0 && t.overBudget === 0 && t.talkS <= 0) return { meetings: null, tiles: null, last }
  return {
    meetings: t.meetings === 0 ? 'no meetings yet' : plural(t.meetings, 'meeting'),
    tiles: {
      talk: minutes(t.talkS),
      share: t.share !== null ? percent(t.share) : null,
      over: t.overBudget,
      overWords: `${t.overBudget === 1 ? 'turn' : 'turns'} over budget`
    },
    last
  }
}

export function panelState(p: PanelInput): PanelState {
  const skipped = p.arm.meeting && p.arm.skipped
  return {
    icon: trayIcon(p.view, p.preset.zones, p.listening, 'off', false),
    iconStyle: p.iconStyle,
    status: timingStatus({ listening: p.listening, app: p.app, skipped, sinceS: p.sinceS, appsChosen: p.appsChosen }),
    action: skipped ? 'resume' : !p.arm.meeting && p.arm.listenNow ? 'stop' : null,
    turn: turn(p),
    problems: [...p.problems],
    budgets: p.budgets.map(({ preset, label }) => ({
      id: preset.id,
      name: preset.name,
      total: budgetTotal(preset),
      label,
      zones: { ...preset.zones },
      active: preset.id === p.preset.id
    })),
    today: today(p)
  }
}

// ---- where it opens ----

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export type TaskbarEdge = 'top' | 'bottom' | 'left' | 'right'

/** Gap between the panel and the taskbar or the screen edge, like Windows' flyouts (DIP). */
export const PANEL_MARGIN = 12

/**
 * Which edge the taskbar is on: the side where the work area stops short of the display. A taskbar that hides itself
 * leaves no gap; then it's the edge the tray icon is nearest.
 */
export function taskbarEdge(bounds: Rect, workArea: Rect, anchor: Rect): TaskbarEdge {
  if (workArea.y > bounds.y) return 'top'
  if (workArea.x > bounds.x) return 'left'
  if (workArea.x + workArea.width < bounds.x + bounds.width) return 'right'
  if (workArea.y + workArea.height < bounds.y + bounds.height) return 'bottom'
  const cx = anchor.x + anchor.width / 2
  const cy = anchor.y + anchor.height / 2
  const gaps: [TaskbarEdge, number][] = [
    ['bottom', bounds.y + bounds.height - cy],
    ['top', cy - bounds.y],
    ['left', cx - bounds.x],
    ['right', bounds.x + bounds.width - cx]
  ]
  return gaps.reduce((a, b) => (b[1] < a[1] ? b : a))[0]
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v))

/**
 * The panel's top-left corner: against the taskbar, centred on the tray icon (`anchor`) along it, kept inside the
 * work area. Over a taskbar that hides itself, it also clears the icon.
 */
export function panelPosition(display: { bounds: Rect; workArea: Rect }, anchor: Rect, size: { width: number; height: number }, margin = PANEL_MARGIN): { x: number; y: number } {
  const wa = display.workArea
  const edge = taskbarEdge(display.bounds, wa, anchor)
  const autoHide = wa.width === display.bounds.width && wa.height === display.bounds.height
  const along = (start: number, length: number, center: number, own: number): number =>
    Math.round(clamp(center - own / 2, start + margin, start + length - own - margin))
  const cx = anchor.x + anchor.width / 2
  const cy = anchor.y + anchor.height / 2
  switch (edge) {
    case 'top':
      return { x: along(wa.x, wa.width, cx, size.width), y: Math.round((autoHide ? Math.max(wa.y, anchor.y + anchor.height) : wa.y) + margin) }
    case 'left':
      return { x: Math.round((autoHide ? Math.max(wa.x, anchor.x + anchor.width) : wa.x) + margin), y: along(wa.y, wa.height, cy, size.height) }
    case 'right': {
      const limit = autoHide ? Math.min(wa.x + wa.width, anchor.x) : wa.x + wa.width
      return { x: Math.round(limit - size.width - margin), y: along(wa.y, wa.height, cy, size.height) }
    }
    default: {
      const limit = autoHide ? Math.min(wa.y + wa.height, anchor.y) : wa.y + wa.height
      return { x: along(wa.x, wa.width, cx, size.width), y: Math.round(Math.max(wa.y + margin, limit - size.height - margin)) }
    }
  }
}
