// Who is using the microphone, from Windows' privacy "consent store".
// Input is the text of `reg query <ConsentStore\microphone> /s`; parsing is pure so it can be unit-tested.

export interface MicConsumer {
  /** Subkey under ...\ConsentStore\microphone, e.g. `MSTeams_8wekyb3d8bbwe` or `NonPackaged\C:#...#chrome.exe`. */
  key: string
  packaged: boolean
  /** FILETIME ticks; 0 when absent. */
  lastStart: bigint
  lastStop: bigint
  /** Windows marks an app as using the mic right now with a start time and LastUsedTimeStop = 0. */
  active: boolean
}

const ROOT_MARKER = '\\ConsentStore\\microphone'
const VALUE_LINE = /^\s+(\S+)\s+(REG_\w+)\s+(.*)$/

export function parseConsentStore(output: string): MicConsumer[] {
  const byKey = new Map<string, { start: bigint; stop: bigint }>()
  let current: string | null = null
  for (const raw of output.split(/\r?\n/)) {
    if (raw.startsWith('HKEY_')) {
      const at = raw.indexOf(ROOT_MARKER)
      const rel = at < 0 ? '' : raw.slice(at + ROOT_MARKER.length).replace(/^\\/, '')
      current = rel === '' || rel === 'NonPackaged' ? null : rel
      if (current) byKey.set(current, { start: 0n, stop: 0n })
      continue
    }
    if (!current) continue
    const m = VALUE_LINE.exec(raw)
    if (!m) continue
    const [, name, type, value] = m
    if (type !== 'REG_QWORD' || !value) continue
    const entry = byKey.get(current)!
    if (name === 'LastUsedTimeStart') entry.start = BigInt(value.trim())
    if (name === 'LastUsedTimeStop') entry.stop = BigInt(value.trim())
  }
  return [...byKey].map(([key, { start, stop }]) => ({
    key,
    packaged: !key.startsWith('NonPackaged\\'),
    lastStart: start,
    lastStop: stop,
    active: start > 0n && stop === 0n
  }))
}

/** `C:\Program Files\x.exe` → `NonPackaged\C:#Program Files#x.exe`, the way Windows names the key. */
export function keyForExe(exePath: string): string {
  return `NonPackaged\\${exePath.replace(/\\/g, '#')}`
}

/** How the mic's users are watched (core/mic-watcher.ts): Windows' helper or reg.exe polls; 'off' elsewhere. */
export type WatchMethod = 'off' | 'helper' | 'poll'

export const MEETING_APPS = ['teams', 'chrome', 'edge', 'slack', 'zoom', 'telegram', 'teamviewer'] as const
export type MeetingApp = (typeof MEETING_APPS)[number]

export const APP_LABEL: Record<MeetingApp, string> = {
  teams: 'Teams',
  chrome: 'Chrome',
  edge: 'Edge',
  slack: 'Slack',
  zoom: 'Zoom',
  telegram: 'Telegram',
  teamviewer: 'TeamViewer'
}

/**
 * Mic watchers' keys → apps. These are Windows' consent-store keys (package names, exe paths); a watcher for
 * another platform reports its own keys (on macOS, bundle IDs) and adds its rules here (docs/porting.md).
 */
const APP_RULES: ReadonlyArray<readonly [RegExp, MeetingApp]> = [
  [/^MSTeams_/i, 'teams'],
  [/#(ms-)?teams\.exe$/i, 'teams'],
  [/#chrome\.exe$/i, 'chrome'],
  [/#msedge\.exe$/i, 'edge'],
  [/^com\.tinyspeck\.slackdesktop_/i, 'slack'],
  [/#slack\.exe$/i, 'slack'],
  [/#zoom\.exe$/i, 'zoom'],
  [/#telegram\.exe$/i, 'telegram'],
  [/^TelegramMessengerLLP\.TelegramDesktop_/i, 'telegram'],
  [/#teamviewer\.exe$/i, 'teamviewer']
]

export function identifyApp(key: string): MeetingApp | null {
  for (const [re, app] of APP_RULES) if (re.test(key)) return app
  return null
}

/** The known apps among consent-store keys in use, once each, in MEETING_APPS order; `self` keys are skipped. */
export function appsUsingMic(activeKeys: readonly string[], self: (key: string) => boolean): MeetingApp[] {
  const found = new Set<MeetingApp>()
  for (const key of activeKeys) {
    const app = self(key) ? null : identifyApp(key)
    if (app) found.add(app)
  }
  return MEETING_APPS.filter((a) => found.has(a))
}
