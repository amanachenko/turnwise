// Back-to-back meetings in the same app (S27, 1.0.3), told apart by the meeting app's window titles. When the
// meeting's app lets go of the mic and takes it back within MEETING_END_DELAY_S, the consent store can't tell the next
// call from a rejoin or a device switch: each is a short gap. The titles can, for Teams (a meeting has its own window,
// named after it) and Google Meet in Chrome or Edge (the tab's title, while that tab is in front): a meeting name seen
// just before the gap that doesn't come back, and another one after it, make the next meeting. Zoom's and the other
// apps' titles don't name meetings, so their gaps stay one meeting, as before; so does anything the titles can't tell.
// The helper reads the titles (src/helper/mic-watch.cs) only while a meeting in one of these apps is on. They're held
// in memory only, and the meeting names they hold only for the last minute of the meeting; nothing is written
// anywhere. Pure: no Electron imports (unit-tested).

import type { MeetingApp } from './meeting-apps'

export interface AppWindow {
  /** The exe's file name, lowercase ("ms-teams.exe"). */
  exe: string
  title: string
}

/** Names seen this long before the app let go count as the meeting's (Teams closes its window a moment before). */
export const TITLES_BEFORE_S = 10
/**
 * Titles settle within a second or two of the app taking the mic back (Teams shows "Meeting join | <name>", then the
 * name; Meet goes from "Meet" to "Meet - <name>"); the verdict waits this long for a name from before to come back.
 */
export const TITLES_DECIDE_S = 5
/** How long reports are kept. */
const KEEP_S = 60

/** Which exes' windows name this app's meetings; none for the apps whose titles don't. */
export function titleExes(app: MeetingApp | null): string[] {
  if (app === 'teams') return ['ms-teams.exe']
  if (app === 'chrome') return ['chrome.exe']
  if (app === 'edge') return ['msedge.exe']
  return []
}

/** The helper's window report ([{exe, title}]); null if it isn't one. */
export function parseWindowReport(json: string): AppWindow[] | null {
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch {
    return null
  }
  if (!Array.isArray(data)) return null
  const out: AppWindow[] = []
  for (const w of data) {
    if (w && typeof w === 'object' && typeof w.exe === 'string' && typeof w.title === 'string') out.push({ exe: w.exe.toLowerCase(), title: w.title })
  }
  return out
}

const TEAMS_SUFFIX = ' | Microsoft Teams'
const TEAMS_JOIN = 'Meeting join | '
/**
 * Teams windows that aren't a meeting's, by the name before " | Microsoft Teams": the main window on a section with
 * nothing picked ("Activity | Microsoft Teams"; with a chat picked it has two parts, "Chat | <chat> | ..."), the
 * placeholder some meetings show before joining, and the bar shown while sharing. English only: elsewhere a section's
 * name looks like a meeting's, but it's on screen before the gap and after it too, and the verdict then keeps one
 * meeting.
 */
const TEAMS_OTHERS = new Set([
  'activity',
  'chat',
  'teams',
  'calendar',
  'calls',
  'files',
  'onedrive',
  'apps',
  'copilot',
  'communities',
  'people',
  'settings',
  'help',
  'microsoft teams',
  'microsoft teams meeting',
  'sharing control bar'
])

/** A Teams meeting window's name: "<name> | Microsoft Teams", or "Meeting join | <name> | ..." before joining. */
function teamsName(title: string): string | null {
  if (!title.endsWith(TEAMS_SUFFIX)) return null
  let name = title.slice(0, -TEAMS_SUFFIX.length).trim()
  if (name.startsWith(TEAMS_JOIN)) name = name.slice(TEAMS_JOIN.length).trim()
  if (name === '' || name.includes(' | ') || TEAMS_OTHERS.has(name.toLowerCase())) return null
  return name
}

const MEET = /^(?:\(\d+\)\s*)?Meet [-–] (.+)$/
const CHROME_SUFFIX = / - Google Chrome$/
/** Edge: "<page>[ and 3 more pages] - <profile> - Microsoft Edge" (with a zero-width space in the name). */
const EDGE_SUFFIX = / - Microsoft​? ?Edge$/
const EDGE_PROFILE = / - [^-]+$/
const EDGE_MORE = / and \d+ more pages?$/

/**
 * A Meet tab's meeting name ("Meet - <name or code> - Google Chrome"); null for Meet's own pages ("Meet - Google
 * Chrome" while joining, "Google Meet" on its home page) and anything else. A picture-in-picture window has the same
 * title without the browser's name.
 */
function meetName(exe: string, title: string): string | null {
  let t = title.trim()
  if (exe === 'chrome.exe') t = t.replace(CHROME_SUFFIX, '')
  else if (EDGE_SUFFIX.test(t)) t = t.replace(EDGE_SUFFIX, '').replace(EDGE_PROFILE, '').replace(EDGE_MORE, '')
  const m = MEET.exec(t)
  const name = m?.[1]?.trim()
  return name ? name : null
}

/** The meeting names the app's windows show, each once, sorted. */
export function meetingNames(app: MeetingApp | null, windows: readonly AppWindow[]): string[] {
  const exes = titleExes(app)
  const names = new Set<string>()
  for (const w of windows) {
    if (!exes.includes(w.exe)) continue
    const name = app === 'teams' ? teamsName(w.title) : meetName(w.exe, w.title)
    if (name) names.add(name)
  }
  return [...names].sort()
}

/** 'next': it was the next meeting; 'same': the same one, or the titles can't tell; 'wait': too early to say. */
export type TitleVerdict = 'next' | 'same' | 'wait'

/** The meeting names the meeting app's windows showed over the last minute, and the verdict on a gap. */
export class MeetingTitles {
  /** Each report holds until the next one. */
  private reports: { t: number; names: string[] }[] = []

  /** What the windows show from `t` on. */
  see(t: number, names: readonly string[]): void {
    this.reports.push({ t, names: [...names] })
    // Keep the report that was showing KEEP_S ago, and the later ones.
    while (this.reports.length > 1 && this.reports[1]!.t <= t - KEEP_S) this.reports.shift()
  }

  reset(): void {
    this.reports = []
  }

  /**
   * The meeting's app let go of the mic at `off` and took it back at `on`. A name from just before the gap shows
   * again: the same meeting (a rejoin, a device switch). None does after TITLES_DECIDE_S, and another name showed:
   * the next meeting. No name before the gap, or none after it: the titles can't tell, so the same meeting.
   */
  verdict(off: number, on: number, now: number): TitleVerdict {
    const before = this.shown(off - TITLES_BEFORE_S, off)
    if (before.size === 0) return 'same'
    const after = this.shown(on, now)
    for (const name of after) if (before.has(name)) return 'same'
    if (now - on < TITLES_DECIDE_S) return 'wait'
    return after.size > 0 ? 'next' : 'same'
  }

  /** The names shown at any moment from `from` to `to`. */
  private shown(from: number, to: number): Set<string> {
    const names = new Set<string>()
    this.reports.forEach((r, i) => {
      const until = this.reports[i + 1]?.t ?? Infinity
      if (r.t <= to && until > from) for (const n of r.names) names.add(n)
    })
    return names
  }
}
