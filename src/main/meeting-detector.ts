// Picks this platform's mic watcher (core/mic-watcher.ts): which apps are using the microphone, so a meeting app
// taking it arms Turnwise. Only Windows has one so far; elsewhere nothing arms by itself and Start timing
// still works (docs/porting.md).

import { NoMicWatcher, type MicWatcher } from '../core/mic-watcher'
import { MicWatch, micWatchPath } from './mic-watch-windows'

/** Shown in Settings → Meetings after "Can't tell when meetings start:". */
const NO_WATCHER = 'only the Windows version can see which apps use the microphone.'

export function createMicWatcher(platform: NodeJS.Platform = process.platform): MicWatcher {
  return platform === 'win32' ? new MicWatch(micWatchPath()) : new NoMicWatcher(NO_WATCHER)
}
