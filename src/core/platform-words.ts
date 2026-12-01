// The words that name the system, said the way each platform says them: the microphone list's default entries,
// the start-at-login checkbox and its hint, and the error when the system blocks the microphone. The Windows
// strings are the ones the app has always shown. Only Windows is supported for now; the others are ready for a
// port. Pure: a platform (process.platform) in, strings out.

export interface PlatformWords {
  /**
   * The microphone list's first entries, by the audio page's device id. 'meeting' (the meeting app's mic, S24) and
   * 'communications' exist on Windows only: only there can Turnwise see which device a meeting app records from.
   */
  micDefaults: readonly { id: string; label: string }[]
  /** Settings → General: the checkbox that opens Turnwise when you sign in. */
  autostart: string
  /** Under it, when the system has turned the entry off. Null where that isn't reported (only Windows reports it). */
  autostartBlocked: string | null
  /** The audio page's error when the system blocks microphone access. */
  micBlocked: string
}

const WINDOWS: PlatformWords = {
  micDefaults: [
    { id: 'meeting', label: 'Same as the meeting app' },
    { id: 'communications', label: 'Windows communications device' },
    { id: 'default', label: 'Windows default device' }
  ],
  autostart: 'Start with Windows',
  autostartBlocked: 'Turned off in Task Manager → Startup apps. Turn it on there to start with Windows.',
  micBlocked: 'Windows is blocking microphone access for desktop apps (Settings → Privacy & security → Microphone).'
}

const MAC: PlatformWords = {
  micDefaults: [{ id: 'default', label: 'System default device' }],
  autostart: 'Open at login',
  autostartBlocked: null,
  micBlocked: 'macOS is blocking microphone access for Turnwise (System Settings → Privacy & Security → Microphone).'
}

const LINUX: PlatformWords = {
  micDefaults: [{ id: 'default', label: 'System default device' }],
  autostart: 'Start at login',
  autostartBlocked: null,
  micBlocked: 'The system is blocking microphone access for Turnwise.'
}

/** Words for `platform` (a process.platform value); anything but Windows and macOS reads like Linux. */
export function platformWords(platform: string): PlatformWords {
  return platform === 'win32' ? WINDOWS : platform === 'darwin' ? MAC : LINUX
}

/**
 * The microphone a saved choice stands for. config.json's default, 'meeting' (until 0.4.2 'communications'), is the
 * default device where the system has neither; so a fresh install elsewhere doesn't read as a missing microphone.
 */
export function micChoice(platform: string, saved: string): string {
  const own = platformWords(platform).micDefaults.some((d) => d.id === saved)
  return (saved === 'meeting' || saved === 'communications') && !own ? 'default' : saved
}
