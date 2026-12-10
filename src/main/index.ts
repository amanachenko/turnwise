import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app, BrowserWindow } from 'electron'
import { EMPTY_SESSION_REPORT } from '../core/meeting-devices'
import type { MeetingLogEntry } from '../core/meetings'
import { parseJsonl } from '../core/today'
import { turnLogEntry, type TurnLogEntry } from '../core/turn-log'
import { welcomeDue } from '../core/welcome'
import { handleAppProtocol, preloadPath, registerAppScheme, rendererUrl } from './app-protocol'
import { Autostart } from './autostart'
import { ConfigStore } from './config-store'
import { Controller } from './controller'
import { lockDown } from './guard'
import { BufferedLog, JsonlLog, MEETINGS_LOG, TRACE_CLEAN_EVERY_MS, TraceCleaner, TURNS_LOG } from './logger'
import { removeDirAfterExit } from './powershell'
import { SettingsWindow } from './settings-window'
import { WelcomeWindow } from './welcome-window'

// A plain start runs the app: tray, stripe, meetings. TT_SMOKE=1 loads each page in a hidden window, reports and
// quits (`npm run smoke`; `npm run dist` runs it on the packaged app). Developer builds only (`npm run dist` leaves
// these out, see __TT_HARNESS__ in electron.vite.config.ts):
//   TT_E2E=1          drive the real app in a throwaway profile and check it (`npm run e2e`)
//   TT_PERF=1         measure the app's CPU use in a throwaway profile (`npm run perf`)
const runMode =
  process.env.TT_SMOKE === '1'
    ? 'smoke'
    : !__TT_HARNESS__
      ? 'app'
      : process.env.TT_E2E === '1'
        ? 'e2e'
        : process.env.TT_PERF === '1'
          ? 'perf'
          : 'app'
const testRun = runMode === 'e2e' || runMode === 'perf'

const APP_ID = 'app.turnwise'
const SMOKE_PAGES = ['overlay', 'settings', 'audio', 'panel', 'welcome'] as const

/** Each page in its own hidden window with its own preload, as the app opens them. */
function runSmoke(): void {
  const results: string[] = []
  const next = (i: number): void => {
    const page = SMOKE_PAGES[i]
    if (!page) {
      const ok = results.every((r) => r.endsWith('=yes'))
      const profile = app.getPath('userData')
      console.log(`SMOKE ${ok ? 'OK' : 'FAIL'} electron=${process.versions.electron} packaged=${app.isPackaged} ${results.join(' ')}`)
      // The installed app can't delete its own profile after it exits (powershell.ts); `npm run dist` does.
      if (app.isPackaged) console.log(`SMOKE PROFILE ${profile}`)
      else removeDirAfterExit(profile)
      app.exit(ok ? 0 : 1)
      return
    }
    const win = new BrowserWindow({
      show: false,
      webPreferences: { preload: preloadPath(page), sandbox: true, contextIsolation: true }
    })
    win.webContents.once('did-finish-load', async () => {
      const text = await win.webContents.executeJavaScript('document.body.dataset.ready ?? "missing"')
      results.push(`${page}=${text}`)
      // Kept until the end: closing the last window would quit the run (window-all-closed).
      next(i + 1)
    })
    win.webContents.once('did-fail-load', (_e, code, desc) => {
      console.log(`SMOKE FAIL ${page} load ${code} ${desc}`)
      app.exit(1)
    })
    void win.loadURL(rendererUrl(page))
  }
  next(0)
}

function startApp(): void {
  const store = new ConfigStore(join(app.getPath('userData'), 'config.json'))
  const log = new JsonlLog(join(app.getPath('userData'), 'logs'))
  const traceLog = new BufferedLog(log)
  // Voice-trace files are kept for 14 days: cleaned now, and again once the date changes.
  const traces = new TraceCleaner(log)
  traces.tick()
  setInterval(() => traces.tick(), TRACE_CLEAN_EVERY_MS)
  // Only the installed app registers itself with Windows; dev and e2e runs would register electron.exe.
  const autostart = new Autostart(app.isPackaged && !testRun)
  const controller = new Controller(store, autostart, !testRun)
  const settings = new SettingsWindow(controller, store, log, !testRun)
  const welcome = new WelcomeWindow(store)
  store.load()
  store.watch()
  // Today's numbers in the tray panel start from what the logs already hold.
  controller.seedDay(parseJsonl<MeetingLogEntry>(log.readTail(MEETINGS_LOG)), parseJsonl<TurnLogEntry>(log.readTail(TURNS_LOG)))
  log.onError = (message) => controller.notify("Turnwise can't write its log", message)
  controller.onTurnEnd = (record, ctx) => log.append(TURNS_LOG, turnLogEntry(record, ctx))
  controller.onMeetingEnd = (entry) => log.append(MEETINGS_LOG, entry)
  controller.onTrace = (file, line) => traceLog.add(file, line)
  controller.onOpenSettings = (section) => settings.open(section)
  controller.onOpenLogs = () => settings.openLogs()
  controller.onQuit = () => app.quit()
  // Launching the app again (Start menu) while it runs in the tray opens Settings.
  app.on('second-instance', () => settings.open())
  app.on('will-quit', () => {
    controller.stop()
    traceLog.flush()
    store.close()
  })
  // Test runs play meetings themselves; a real one on this machine mustn't arm them, by the consent store or by its
  // mic stream (the real-device e2e run, TT_E2E_REAL_AUDIO=1, checks the real stream reports).
  if (testRun) controller.mics.simulate([])
  if (testRun && process.env.TT_E2E_REAL_AUDIO !== '1') controller.mics.simulateSessions(EMPTY_SESSION_REPORT)
  controller.start()
  // Until it is answered (core/welcome.ts), for fresh installs and earlier configs alike. Never in test runs: e2e
  // opens it hidden.
  if (!testRun && welcomeDue(store.config)) welcome.open()
  if (__TT_HARNESS__ && runMode === 'e2e') void import('./e2e').then(({ runE2E }) => runE2E({ controller, store, settings, welcome, log, traces }))
  if (__TT_HARNESS__ && runMode === 'perf') void import('./perf').then(({ runPerf }) => runPerf({ controller, store }))
}

// A separate profile for test runs: their own config and logs, their own single-instance lock.
if (testRun || runMode === 'smoke') app.setPath('userData', mkdtempSync(join(tmpdir(), `tt-${runMode}-`)))

// The e2e microphone plays a speech recording in a loop, so voice turns can be checked without a person
// (TT_E2E_REAL_AUDIO=1 keeps the real devices).
if (
  __TT_HARNESS__ &&
  ((runMode === 'e2e' && process.env.TT_E2E_REAL_AUDIO !== '1') || (runMode === 'perf' && process.env.TT_PERF_FAKE_AUDIO === '1'))
) {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream')
  app.commandLine.appendSwitch('use-file-for-fake-audio-capture', join(app.getAppPath(), 'test', 'fixtures', 'tts-speech-16k.wav'))
}

registerAppScheme()

// The stripe is a few thin bars, and drawing them in software costs less than going through Chromium's GPU process:
// in `npm run perf`, about 25% less CPU for a running turn and 30–140 MB less memory, and it looks the same.
// TT_GPU=1 turns the GPU back on, for comparisons.
if (process.env.TT_GPU !== '1') app.disableHardwareAcceleration()

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  void app.whenReady().then(() => {
    app.setAppUserModelId(APP_ID)
    lockDown()
    handleAppProtocol()
    if (runMode === 'smoke') runSmoke()
    else startApp()
  })
  // The app lives in the tray; only the smoke run quits with its last window.
  app.on('window-all-closed', () => {
    if (runMode === 'smoke') app.quit()
  })
}
