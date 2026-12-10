// `npm run e2e`: drives the real app (tray actions, the tray panel, listening, voice turns, meetings, the settings
// window, config hand edits) in a throwaway profile and checks what the stripe page, the native window and the logs
// show. The panel and the settings window open without taking the keyboard, and notifications are recorded, not
// shown.
// The microphone is Chromium's fake device playing test/fixtures/tts-speech-16k.wav in a loop (speech 1.6–6.1 s
// with a 0.9 s pause, then 9.0–13.0 s, of 15.3 s), unless TT_E2E_REAL_AUDIO=1. Meetings are played by feeding
// the meeting detector made-up consent-store keys; the real store is only read (a real meeting on this machine
// doesn't arm the test run).
// Writes e2e-report.json in that profile, prints "E2E OK n/n" or "E2E FAIL", and exits. The stripe (and the
// settings window) are on screen while it runs. A passing run's profile is deleted afterwards.

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, globalShortcut, nativeTheme, screen, webContents, type BrowserWindow, type MenuItemConstructorOptions } from 'electron'
import type { Config } from '../core/config-schema'
import { edgeBand } from '../core/display-rule'
import {
  COMPUTER_CONTAINER,
  EMPTY_SESSION_REPORT,
  FORM,
  MIC_SILENT_AFTER_S,
  bareLabel,
  sameDevice,
  sessionApp,
  type AudioEndpoint,
  type AudioSessionReport
} from '../core/meeting-devices'
import type { MeetingLogEntry } from '../core/meetings'
import { TITLES_DECIDE_S, type AppWindow } from '../core/meeting-titles'
import type { PanelState } from '../core/panel'
import { dayOf } from '../core/today'
import { shiftDay, traceDay, traceFileName, type TraceEvent, type TraceLine } from '../core/trace'
import { isoLocal, type TurnLogEntry } from '../core/turn-log'
import type { TurnRecord } from '../core/turn-machine'
import { welcomeDue } from '../core/welcome'
import type { ListeningInfo, SettingsSnapshot } from '../preload/api'
import type { ConfigStore } from './config-store'
import type { Controller } from './controller'
import { MEETINGS_LOG, TURNS_LOG, type JsonlLog, type TraceCleaner } from './logger'
import { loopbackRequests } from './loopback'
import { isSelf, readMicConsumers } from './mic-watch-windows'
import { removeDirAfterExit, runPowerShell, runPowerShellFile } from './powershell'
import type { SettingsWindow } from './settings-window'
import { WELCOME_WIDTH, type WelcomeWindow } from './welcome-window'
import { trayMenu } from './tray'

interface Step {
  name: string
  ok: boolean
  detail?: unknown
}

interface StripeDom {
  phase?: string
  visible: boolean
  thicknessPx: number
  opacity: number
  zoneWidths: number[]
  fills: Record<string, number>
  pill: string | null
}

export interface E2EApp {
  controller: Controller
  store: ConfigStore
  settings: SettingsWindow
  welcome: WelcomeWindow
  log: JsonlLog
  traces: TraceCleaner
}

/** Consent-store keys for played meetings. */
const TEAMS_KEY = 'MSTeams_8wekyb3d8bbwe'
const CHROME_KEY = 'NonPackaged\\C:#Program Files#Google#Chrome#Application#chrome.exe'
const TELEGRAM_KEY = 'NonPackaged\\C:#Apps#Telegram Desktop#Telegram.exe'
const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const near = (a: number | undefined, b: number, tol: number): boolean => a !== undefined && Math.abs(a - b) <= tol

export async function runE2E({ controller, store, settings, welcome, log, traces }: E2EApp): Promise<void> {
  const steps: Step[] = []
  const check = (name: string, ok: unknown, detail?: unknown): void => {
    steps.push({ name, ok: Boolean(ok), detail })
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify(detail)}`}`)
  }
  const notes: { title: string; content: string; summary: boolean }[] = []
  controller.notifier = (title, content, summary) => notes.push({ title, content, summary })
  const turns: TurnRecord[] = []
  const logTurn = controller.onTurnEnd
  controller.onTurnEnd = (r, ctx) => {
    turns.push(r)
    logTurn(r, ctx)
  }
  const overlay = controller.overlay

  const dom = async (): Promise<StripeDom> =>
    (await overlay.window!.webContents.executeJavaScript('window.__stripeDebug()')) as StripeDom
  const waitFor = async <T>(probe: () => Promise<T> | T, ok: (v: T) => boolean, ms = 4000): Promise<T> => {
    const end = Date.now() + ms
    for (;;) {
      let v: T | undefined
      try {
        v = await probe()
      } catch {
        v = undefined
      }
      if (v !== undefined && ok(v)) return v
      if (Date.now() > end) return v as T
      await delay(50)
    }
  }
  const editConfig = (mutate: (c: Config) => void): void => {
    const c = JSON.parse(readFileSync(store.file, 'utf8')) as Config
    mutate(c)
    writeFileSync(store.file, JSON.stringify(c, null, 2))
  }
  const readJsonl = <T>(name: string): T[] => {
    try {
      return readFileSync(log.file(name), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as T)
    } catch {
      return []
    }
  }
  const loggedTurns = (): TurnLogEntry[] => readJsonl<TurnLogEntry>(TURNS_LOG)
  const probe = async (win: BrowserWindow): Promise<Record<string, unknown>> => {
    const target = overlay.target!
    const stripe = edgeBand(target.display.bounds, target.placement.edge, 6)
    const center = screen.dipToScreenPoint({ x: stripe.x + Math.floor(stripe.width / 2), y: stripe.y + 3 })
    // The script ships with the repo, not the installed app: there the native checks fail and the rest still runs.
    try {
      return JSON.parse(
        await runPowerShellFile(join(app.getAppPath(), 'scripts', 'win-probe.ps1'), [
          '-Hwnd',
          win.getNativeWindowHandle().readBigUInt64LE(0).toString(),
          '-X',
          String(center.x),
          '-Y',
          String(center.y)
        ])
      ) as Record<string, unknown>
    } catch (e) {
      return { error: String(e).slice(0, 300) }
    }
  }

  // Tray panel helpers. It opens without focus in test runs (PanelWindow's activate), like the settings window.
  const panel = controller.panel
  const pjs = async <T>(code: string): Promise<T> => (await panel.window!.webContents.executeJavaScript(code)) as T
  const panelDebug = (): Promise<{ state: PanelState | null; height: number }> => pjs('window.__panelDebug()')
  const pclick = (selector: string): Promise<unknown> => pjs(`document.querySelector(${JSON.stringify(selector)}).click(), true`)
  /** For what closes the panel: done after the call returns, or the closing window would cut it off. */
  const pclickClosing = (selector: string): Promise<unknown> =>
    pjs(`setTimeout(() => document.querySelector(${JSON.stringify(selector)}).click()), true`)
  const openPanel = async (): Promise<PanelState | null> => {
    if (!panel.isOpen) controller.togglePanel()
    await waitFor(() => panel.window?.isVisible() ?? false, (v) => v, 8000)
    return (await waitFor(panelDebug, (d) => d.state !== null, 5000))?.state ?? null
  }
  const panelClosed = (): Promise<boolean> => waitFor(() => !panel.isOpen, (v) => v, 3000)
  /**
   * With TT_E2E_SHOTS=<folder>, saves the panel in both themes there, and the screen around it as Windows draws it
   * (corners, shadow; only that rectangle is read).
   */
  const panelShots = async (tag: string): Promise<void> => {
    const dir = process.env.TT_E2E_SHOTS
    if (!dir || !panel.window) return
    mkdirSync(dir, { recursive: true })
    for (const theme of ['light', 'dark'] as const) {
      nativeTheme.themeSource = theme
      await delay(400)
      writeFileSync(join(dir, `panel-${tag}-${theme}.png`), (await panel.window.webContents.capturePage()).toPNG())
    }
    nativeTheme.themeSource = 'system'
    await delay(400)
    const b = panel.window.getBounds()
    const r = screen.dipToScreenRect(panel.window, { x: b.x - 24, y: b.y - 24, width: b.width + 48, height: b.height + 48 })
    const file = join(dir, `panel-${tag}-screen.png`)
    await runPowerShell(
      `Add-Type -AssemblyName System.Drawing; Add-Type -Name Dpi -Namespace TT -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'; ` +
        `[TT.Dpi]::SetProcessDPIAware() | Out-Null; $b = New-Object System.Drawing.Bitmap ${r.width}, ${r.height}; ` +
        `$g = [System.Drawing.Graphics]::FromImage($b); $g.CopyFromScreen(${r.x}, ${r.y}, 0, 0, $b.Size); $b.Save('${file}'); $g.Dispose(); $b.Dispose()`
    ).catch((e: unknown) => console.log(`panel screen shot: ${String(e).slice(0, 200)}`))
  }

  // Settings window helpers: drive the page like a user (set a value, fire input/change, click).
  const sjs = async <T>(code: string): Promise<T> => (await settings.window!.webContents.executeJavaScript(code)) as T
  const snapshot = (): Promise<SettingsSnapshot> => sjs<SettingsSnapshot>('window.__settingsDebug().snapshot')
  const setInput = (selector: string, value: string): Promise<unknown> =>
    sjs(
      `(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.value = ${JSON.stringify(value)};` +
        ` e.dispatchEvent(new Event('input')); e.dispatchEvent(new Event('change')); return true })()`
    )
  const click = (selector: string): Promise<unknown> => sjs(`document.querySelector(${JSON.stringify(selector)}).click(), true`)
  const text = (selector: string): Promise<string> => sjs<string>(`document.querySelector(${JSON.stringify(selector)}).textContent`)
  /** With TT_E2E_SHOTS=<folder>, saves the settings window in both themes there (for reviewing the layout). */
  const screenshots = async (tag: string): Promise<void> => {
    const dir = process.env.TT_E2E_SHOTS
    if (!dir) return
    mkdirSync(dir, { recursive: true })
    const win = settings.window!
    const [width, height] = win.getContentSize() as [number, number]
    const full = await sjs<number>('document.documentElement.scrollHeight')
    win.setContentSize(width, full)
    for (const theme of ['light', 'dark'] as const) {
      nativeTheme.themeSource = theme
      await delay(400)
      const image = await win.webContents.capturePage()
      writeFileSync(join(dir, `settings-${tag}-${theme}.png`), image.toPNG())
    }
    nativeTheme.themeSource = 'system'
    win.setContentSize(width, height)
  }

  try {
    const ready = await waitFor(dom, (d) => d.phase !== undefined, 10_000)
    check('stripe page loaded and got a state', ready?.phase === 'idle', ready)
    // G2 (guard.ts, one preload per page): the stripe page sees only its own API, can't open the microphone or the
    // speaker loopback (only the audio page can, which the voice-turn checks below use), open a window or navigate.
    const stripePage = overlay.window!.webContents
    const locked = (await stripePage.executeJavaScript(
      `(async () => {
        const tryIt = async (open) => {
          try {
            const s = await open()
            s.getTracks().forEach((t) => t.stop())
            return 'granted'
          } catch (e) {
            return e.name
          }
        }
        return {
          api: Object.keys(window.tt),
          mic: await tryIt(() => navigator.mediaDevices.getUserMedia({ audio: true })),
          loopback: await tryIt(() => navigator.mediaDevices.getDisplayMedia({ video: true, audio: true })),
          popup: window.open('app://renderer/panel/index.html') === null
        }
      })()`,
      true
    )) as { api: string[]; mic: string; loopback: string; popup: boolean }
    await stripePage.executeJavaScript(`location.href = 'app://renderer/settings/index.html'`)
    await delay(500)
    const stayed = stripePage.getURL().includes('/overlay/') && (await dom()).phase === 'idle'
    check(
      'lockdown: the stripe page gets only its API, no mic, no loopback, no window, no navigation',
      locked.api.join() === 'overlay' && locked.mic !== 'granted' && locked.loopback !== 'granted' && locked.popup && stayed,
      { ...locked, url: stripePage.getURL() }
    )
    // The welcome window (G3, core/welcome.ts). A fresh profile hasn't answered it, and nothing registered Start with
    // Windows. Test runs never show it: here it loads hidden (no focus taken) and is answered.
    const fresh = { welcomeDone: store.config.welcomeDone, autostart: store.config.autostart, open: welcome.window !== null }
    welcome.open(false)
    const welcomeWin = await waitFor(() => welcome.window, (w) => w !== null)
    const wjs = async <T>(code: string): Promise<T> => (await welcome.window!.webContents.executeJavaScript(code, true)) as T
    await waitFor(() => wjs<string>('document.body.dataset.loaded ?? ""'), (v) => v === 'yes', 10_000)
    const welcomePage = await wjs<Record<string, string | boolean | string[]>>(
      `(async () => {
        let mic
        try {
          ;(await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach((t) => t.stop())
          mic = 'granted'
        } catch (e) {
          mic = e.name
        }
        return {
          api: Object.keys(window.tt),
          mic,
          apps: document.getElementById('apps').textContent,
          text: document.body.innerText,
          autostart: document.getElementById('autostart').checked,
          speaker: document.getElementById('speaker-sound').checked,
          label: document.getElementById('autostart-label').textContent
        }
      })()`
    )
    check(
      'welcome: due on a fresh profile, Start with Windows not chosen; loaded hidden: the meeting apps, "No sound is recorded", both boxes ticked, only its own API, no mic',
      !fresh.welcomeDone &&
        fresh.autostart === null &&
        !fresh.open &&
        !welcomeWin?.isVisible() &&
        (welcomePage.api as string[]).join() === 'welcome' &&
        welcomePage.mic !== 'granted' &&
        String(welcomePage.apps).includes('Teams, Chrome, Edge, Slack or Zoom') &&
        String(welcomePage.text).includes('No sound is recorded') &&
        welcomePage.autostart === true &&
        welcomePage.speaker === true &&
        welcomePage.label === 'Start with Windows',
      { fresh, welcomePage, visible: welcomeWin?.isVisible() }
    )
    // With TT_E2E_SHOTS=<folder>, the welcome window in both themes, as it would show (it stays hidden here).
    const shotsDir = process.env.TT_E2E_SHOTS
    if (shotsDir && welcomeWin) {
      mkdirSync(shotsDir, { recursive: true })
      for (const theme of ['light', 'dark'] as const) {
        nativeTheme.themeSource = theme
        await delay(400)
        writeFileSync(join(shotsDir, `welcome-${theme}.png`), (await welcomeWin.webContents.capturePage()).toPNG())
      }
      nativeTheme.themeSource = 'system'
    }
    const welcomeSize = welcomeWin?.getContentSize()
    await wjs(`document.getElementById('autostart').click(); document.getElementById('speaker-sound').click(); document.getElementById('done').click(); true`)
    await waitFor(() => store.config.welcomeDone, (v) => v)
    const welcomeGone = await waitFor(() => welcome.window, (w) => w === null, 3000)
    check(
      'welcome: fitted to its page; unticking both and pressing Got it saves Start with Windows off, the speaker sound off and the answer; it closes and is not due again',
      // Display scaling rounds the size by a pixel or two.
      Math.abs((welcomeSize?.[0] ?? 0) - WELCOME_WIDTH) <= 4 &&
        (welcomeSize?.[1] ?? 0) >= 300 &&
        (welcomeSize?.[1] ?? 0) <= 700 &&
        store.config.autostart === false &&
        !store.config.audio.speakerSound &&
        store.config.welcomeDone &&
        welcomeGone === null &&
        !welcomeDue(store.config),
      { welcomeSize, autostart: store.config.autostart, speakerSound: store.config.audio.speakerSound, welcomeDone: store.config.welcomeDone }
    )
    store.update((c) => {
      c.audio.speakerSound = true
    })

    // The tray (S13): the icon's state, the tooltip, and a menu whose Listening item says what it does. No manual
    // turns (until 0.3.4: start/restart/stop, reset, pause, and a global shortcut, Ctrl+Alt+Shift+T); Start with
    // Windows is in Settings only.
    const trayCalls: string[] = []
    const menu = trayMenu(controller.trayModel()!, {
      setPreset: (id) => trayCalls.push(`preset:${id}`),
      setListening: (on) => trayCalls.push(`listen:${on}`),
      editBudgets: () => trayCalls.push('budgets'),
      openSettings: () => trayCalls.push('settings'),
      openLogs: () => trayCalls.push('logs'),
      quit: () => trayCalls.push('quit')
    })
    const labels = menu.filter((i) => i.label).map((i) => i.label!)
    const budgetItems = (menu.find((i) => i.label?.startsWith('Turn budget'))?.submenu ?? []) as MenuItemConstructorOptions[]
    const press = (item: MenuItemConstructorOptions | undefined): void => (item?.click as (() => void) | undefined)?.()
    press(menu[0])
    press(budgetItems.find((i) => i.label?.startsWith('Lean')))
    press(budgetItems.find((i) => i.label === 'Edit budgets…'))
    const idleModel = controller.trayModel()
    const onDisk = JSON.parse(readFileSync(store.file, 'utf8')) as Record<string, unknown>
    check(
      'tray: an outline, "Off · starts with your next call"; menu: Start timing · Turn budget: Coach · 1:00 ▸ · Settings… · Open log folder · Quit; no turn items or shortcut',
      labels.join(' | ') === 'Start timing | Turn budget: Coach · 1:00 | Settings… | Open log folder | Quit Turnwise' &&
        budgetItems.some((i) => i.label === 'Coach · 1:00 · amber 0:20 · red 0:40' && i.type === 'radio' && i.checked) &&
        budgetItems.some((i) => i.label === 'Lean · 0:50 · amber 0:30 · red 0:40' && !i.checked) &&
        trayCalls.join(' ') === 'listen:true preset:lean budgets' &&
        idleModel?.icon.kind === 'off' &&
        idleModel.style === 'bubble' &&
        idleModel.status === 'Off · starts with your next call' &&
        idleModel.turn === 'Turn budget: Coach 1:00' &&
        !controller.view().listening &&
        !globalShortcut.isRegistered('Ctrl+Alt+Shift+T') &&
        !('hotkey' in onDisk) &&
        !('mode' in onDisk),
      { labels, budgets: budgetItems.map((i) => i.label), trayCalls, model: idleModel }
    )

    // ---- The tray panel (S14): a left click opens it next to the tray, without focus in test runs ----
    let ps = await openPanel()
    const pwin = panel.window!
    const pbounds = pwin.getBounds()
    const work = screen.getDisplayMatching(pbounds).workArea
    const fits = (await panelDebug()).height === pwin.getContentBounds().height
    const shown = await pjs<Record<string, boolean | string>>(
      `({ turn: !document.getElementById('turn').hidden, last: !document.getElementById('today-last').hidden, action: !document.getElementById('action').hidden,` +
        ` marker: document.querySelector('#marker svg') !== null, cog: document.querySelector('#settings svg path') !== null,` +
        ` chips: document.querySelectorAll('#budgets .chip').length === 3, coach: document.querySelector("#budgets [data-id='coach']").getAttribute('aria-pressed') === 'true',` +
        ` gone: ['pill', 'listen', 'edit-budgets', 'logs', 'quit'].every((id) => !document.getElementById(id)),` +
        ` line: document.getElementById('status').textContent, empty: !document.getElementById('today-empty').hidden, tiles: !document.getElementById('today-tiles').hidden })`
    )
    check(
      'panel: opens next to the tray without taking focus, fitted to its page; the tray icon and "Off · starts with your next call", no button, bar or last meeting, the budgets as buttons, Today saying "No meetings yet" without its numbers; no switch, pill, Edit budgets, Open logs or Quit',
      ps !== null &&
        pwin.isVisible() &&
        !pwin.isFocused() &&
        // 340 px wide, give or take the rounding of the scale factor
        Math.abs(pwin.getContentBounds().width - 340) <= 2 &&
        pbounds.x >= work.x &&
        pbounds.y >= work.y &&
        pbounds.x + pbounds.width <= work.x + work.width &&
        pbounds.y + pbounds.height <= work.y + work.height &&
        fits &&
        ps.status.word === 'Off' &&
        shown.line === 'Off · starts with your next call' &&
        ps.icon.kind === 'off' &&
        ps.action === null &&
        shown.marker === true &&
        shown.cog === true &&
        !shown.action &&
        !shown.turn &&
        !shown.last &&
        shown.chips === true &&
        shown.coach === true &&
        shown.gone === true &&
        shown.empty === true &&
        shown.tiles === false &&
        ps.today.meetings === null &&
        ps.today.tiles === null,
      { ps, pbounds, work, tray: controller.trayModel()?.status, shown, height: (await panelDebug()).height, content: pwin.getContentBounds() }
    )
    await panelShots('idle')
    // Start timing from the menu (as its item does): the panel says so and offers Stop, which turns it off.
    controller.setListening(true)
    ps = (await waitFor(panelDebug, (d) => d.state?.status.word === 'On' && d.state.turn !== null, 15_000)).state
    // No screenshots here: they take long enough for the fake mic to start a turn, which later checks don't expect.
    const stopShown = await pjs<string | null>(`document.getElementById('action').hidden ? null : document.getElementById('action').textContent`)
    check(
      'panel: after Start timing (menu), "On · until you stop it", the turn bar at a grey 0:00 (or a turn), and Stop',
      controller.listeningInfo().reason === 'listen-now' &&
        ps?.status.detail === 'until you stop it' &&
        ps.action === 'stop' &&
        stopShown === 'Stop' &&
        ps.turn !== null &&
        (ps.turn.tone === null ? ps.turn.clock === '0:00' : true),
      { ps, stopShown, info: controller.listeningInfo() }
    )
    await pclick('#action')
    const stillOn = await waitFor(() => controller.listeningInfo().on, (on) => !on, 6000)
    ps = (await waitFor(panelDebug, (d) => d.state?.status.word === 'Off' && d.state.action === null, 3000)).state
    check('panel: Stop turns timing off; the panel says Off and the button goes', !stillOn && ps?.status.word === 'Off' && ps.action === null, { ps })
    await pclick("#budgets [data-id='lean']")
    ps = (await waitFor(panelDebug, (d) => d.state?.budgets.find((b) => b.active)?.id === 'lean')).state
    check(
      'panel: a budget button makes it the one in use',
      store.config.activePresetId === 'lean' && (await pjs<string>(`document.querySelector("#budgets [data-id='lean']").getAttribute('aria-pressed')`)) === 'true',
      { active: store.config.activePresetId, budgets: ps?.budgets }
    )
    await pclick("#budgets [data-id='coach']")
    await waitFor(() => store.config.activePresetId, (id) => id === 'coach')
    await pjs(`setTimeout(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))), true`)
    const escClosed = await panelClosed()
    await openPanel()
    await delay(500)
    controller.togglePanel()
    const clickClosed = await panelClosed()
    // The cog closes the panel and opens Settings (recorded, not done, here).
    const panelCalls: string[] = []
    const openSettings = controller.onOpenSettings
    controller.onOpenSettings = (section) => panelCalls.push(section ? `settings:${section}` : 'settings')
    await openPanel()
    await pclickClosing('#settings')
    if (!(await panelClosed())) panelCalls.push('#settings left it open')
    controller.onOpenSettings = openSettings
    check(
      'panel: Esc and a second click close it; the cog closes it and opens Settings',
      escClosed && clickClosed && panelCalls.join(' ') === 'settings',
      { escClosed, clickClosed, panelCalls }
    )

    // ---- S21: the panel is kept ready, hidden. From the click to the panel showing: cold (built on the click, as
    // until 0.3.12) and warm. A second click while it opens doesn't cancel it. ----
    panel.destroy()
    await waitFor(() => panel.window, (w) => w === null, 3000)
    controller.togglePanel()
    // The impatient second click, while the page still loads. Checked in the same tick as the click: after 100 ms
    // a cold open (126–133 ms) could already have shown, and then the click closes it as it should.
    await delay(20)
    const openingAtSecondClick = panel.isOpen && !(panel.window?.isVisible() ?? false)
    controller.togglePanel()
    const coldShown = await waitFor(() => panel.window?.isVisible() ?? false, (v) => v, 8000)
    const coldMs = panel.lastOpenMs
    panel.close()
    await panelClosed()
    const warmMs: number[] = []
    for (let i = 0; i < 5; i++) {
      await delay(400)
      await openPanel()
      warmMs.push(panel.lastOpenMs ?? -1)
      panel.close()
      await panelClosed()
    }
    const hiddenReady = panel.window !== null && !panel.window.isVisible()
    const pid = panel.window?.webContents.getOSProcessId()
    const mem = app.getAppMetrics().find((m) => m.pid === pid)?.memory
    const panelMb = mem ? { privateMb: Math.round((mem.privateBytes ?? 0) / 1024), workingSetMb: Math.round(mem.workingSetSize / 1024) } : null
    console.log(`panel open: cold ${coldMs} ms, warm ${warmMs.join(' / ')} ms; hidden panel process ${JSON.stringify(panelMb)}`)
    check(
      'panel: kept ready while hidden; warm opens show within 500 ms; a second click while it opens does not cancel it',
      openingAtSecondClick && coldShown && hiddenReady && warmMs.every((ms) => ms >= 0 && ms < 500),
      { openingAtSecondClick, coldShown, coldMs, warmMs, hiddenReady, panelMb }
    )

    // Native window properties.
    const target = overlay.target!
    const native = await probe(overlay.window!)
    check('placement', true, { display: target.display.label, edge: target.placement.edge, windowHeight: target.windowHeight })
    check(
      'window: excluded from capture, click-through, never focused, topmost',
      native.excludedFromCapture && native.noActivate && native.topmost && native.toolWindow && native.transparent && !native.hitIsStripe && !native.foregroundIsStripe,
      native
    )

    // Idle stripe.
    let d = await dom()
    check(
      'idle and not armed: three equal zones, empty, 6 px, no pill, hidden',
      d.zoneWidths.every((w) => near(w, 1 / 3, 0.01)) && d.fills.green === 0 && d.thicknessPx === 6 && d.pill === null && !d.visible,
      d
    )

    // Preset from the tray.
    controller.setPreset('lean')
    d = await waitFor(dom, (x) => near(x.zoneWidths[0], 0.6, 0.01))
    check('preset Lean: zones 60/20/20, saved to config.json', near(d.zoneWidths[0], 0.6, 0.01) && near(d.zoneWidths[1], 0.2, 0.01) && JSON.parse(readFileSync(store.file, 'utf8')).activePresetId === 'lean', d.zoneWidths)

    // Hand edit: a tiny preset to reach overtime fast.
    editConfig((c) => {
      c.presets.push({ id: 'quick', name: 'Quick', zones: { green: 0.5, amber: 0.5, red: 0.5 } })
      c.activePresetId = 'quick'
    })
    const model = await waitFor(() => controller.trayModel(), (m) => m?.budgets.some((p) => p.id === 'quick' && p.active) ?? false)
    check('hand edit of config.json is picked up', model?.budgets.some((p) => p.id === 'quick' && p.active), model?.budgets)

    // Stay on top without moving or taking focus.
    for (let i = 0; i < 3; i++) overlay.reassertTopmost()
    const after = await probe(overlay.window!)
    check('re-asserting topmost keeps the window in place and unfocused', JSON.stringify(after.rect) === JSON.stringify(native.rect) && !after.foregroundIsStripe && after.topmost, { before: native.rect, after: after.rect })

    // ---- Listening ----
    const fakeMic = process.env.TT_E2E_REAL_AUDIO !== '1'
    // Someone's real call on this machine must not steer the test: the session reports are played (S24), except
    // for the real-device check below.
    if (fakeMic) controller.mics.simulateSessions(EMPTY_SESSION_REPORT)
    controller.setPreset('coach')
    controller.setListening(true)
    const info = await waitFor(() => controller.listeningInfo(), (l) => l.state === 'running' || l.state === 'error', 15_000)
    check(
      'Listening on: the audio window opens the mic and the loopback; system-wide echo cancellation in effect',
      info.state === 'running' && info.mic !== null && info.loopback && info.method === 'aec' && controller.audio.windowOpen,
      info
    )
    const listeningModel = controller.trayModel()
    d = await dom()
    check(
      'listening: voice drives turns; the stripe shows; tray: green dots (or already a turn), "On · until you stop it", menu "Stop timing"',
      controller.view().listening &&
        d.visible &&
        (listeningModel?.icon.kind === 'listening' || listeningModel?.icon.kind === 'talking') &&
        listeningModel.status === 'On · until you stop it' &&
        listeningModel.listening.action.label === 'Stop timing' &&
        controller.listeningInfo().reason === 'listen-now',
      { listeningModel, visible: d.visible }
    )
    if (!fakeMic) {
      // The real microphone: Windows lists our own use in the consent store, and it must not count as a meeting.
      const keys = await waitFor(() => controller.mics.storeKeys ?? [], (k) => k.some(isSelf), 10_000)
      check('real mic: our own use shows in the consent store and arms no meeting', keys.some(isSelf) && controller.meetingInfo().app === null, keys)
      // The helper's audio sessions (S24): our own running capture, on the mic the audio page opened, by the name
      // Chromium gives it. That is how the meeting app's mic is found among the inputs.
      const ownCapture = await waitFor(
        () => controller.mics.sessions?.sessions.find((x) => x.flow === 'capture' && sessionApp(x, (k) => controller.mics.isSelf(k)) === 'self') ?? null,
        (x) => x !== null,
        10_000
      )
      const pageMic = controller.listeningInfo().mic
      check(
        "real mic: the helper reports our own running capture on the mic the audio page opened, under the name Chromium lists it by",
        ownCapture !== null &&
          pageMic !== null &&
          sameDevice(pageMic, ownCapture.device.name) &&
          controller.audio.devices.some((x) => x.id !== 'default' && x.id !== 'communications' && sameDevice(x.label, ownCapture.device.name)),
        { ownCapture, pageMic, devices: controller.audio.devices, report: controller.mics.sessions }
      )
      controller.mics.simulateSessions(EMPTY_SESSION_REPORT)
    }
    if (fakeMic) {
      // The fixture's first stretch: speech 1.6–2.5 s and 3.4–6.1 s, then 2.9 s of silence. It must log as one
      // 4.5 s turn with its 0.9 s pause inside. The fake device also feeds the loopback (out of phase), so the
      // "far end" may end it by takeover instead of silence; either way the turn ends at my last speech.
      const isFirstStretch = (e: TurnLogEntry): boolean =>
        e.startedBy === 'voice' && near(e.durationS, 4.5, 0.4) && (e.pauses ?? 0) >= 1 && near(e.longestPauseS ?? undefined, 0.9, 0.2)
      const phases = new Set<string>()
      const statuses = new Set<string>()
      const voiceLogged = await waitFor(
        async () => {
          phases.add((await dom()).phase ?? '')
          const m = controller.trayModel()
          if (m) statuses.add(`${m.icon.kind === 'talking' ? `talking:${m.icon.zone}` : m.icon.kind} ${m.turn.split(' ')[0]}`)
          return loggedTurns()
        },
        (l) => l.some(isFirstStretch),
        25_000
      )
      const v = voiceLogged.find(isFirstStretch)
      check(
        'voice: 4.5 s of speech with a 0.9 s pause is one 4.5 s turn (backfilled); the stripe fills; tray: a green bubble, "Talking"; it ends on silence or takeover',
        v !== undefined &&
          phases.has('talking') &&
          statuses.has('talking:green Talking') &&
          (v.endedBy === 'silence' || v.endedBy === 'takeover') &&
          near(v.speakingS, 3.6, 0.5) &&
          v.suppressedS === 0,
        { v: v ?? null, voiceTurns: voiceLogged, phases: [...phases], statuses: [...statuses] }
      )
      check(
        'turn written to logs/turns.jsonl (v 2, started by voice, no mode)',
        v !== undefined &&
          v.v === 2 &&
          !('mode' in v) &&
          v.preset === 'coach' &&
          v.startedBy === 'voice' &&
          v.peakZone === 'green' &&
          v.overtimeS === 0 &&
          v.app === null &&
          Math.abs(Date.parse(v.end) - Date.now()) < 60_000 &&
          near((Date.parse(v.end) - Date.parse(v.start)) / 1000, v.durationS, 0.02),
        v
      )
    }

    // The fixture is 40% digital silence: those stretches skip voice detection (0.3.3), on both streams.
    const audioPage = webContents.getAllWebContents().find((w) => w.getURL().includes('/audio/'))
    const vad = (await audioPage?.executeJavaScript('globalThis.__ttVad ?? null')) as { n: number; frames: number; skipped: number; sends: number; sent: number } | null
    check(
      'listening: silent stretches skip voice detection; the echo and silence levels are in config.json',
      vad !== null && vad.frames > 0 && (!fakeMic || vad.skipped > 0) && store.config.audio.echoBelowDb === -40 && store.config.audio.silenceBelowDb === -60,
      { vad, echoBelowDb: store.config.audio.echoBelowDb, silenceBelowDb: store.config.audio.silenceBelowDb }
    )
    // A quarter second rendered at a time (0.3.5): about eight frames per message.
    const perSend = vad ? vad.sent / Math.max(1, vad.sends) : 0
    check('listening: frames reach main in bursts, several to a message', perSend >= 4, { perSend, vad })

    // Over budget: Quick (1.5 s) and no silence or takeover ending, so the turn runs through the fixture's pauses.
    const rules = { ...store.config.rules }
    const beforeOff = turns.length
    if (fakeMic) {
      store.update((c) => {
        c.rules.maxPauseS = 30
        c.rules.takeoverS = 30
      })
      controller.setPreset('quick')
      d = await waitFor(dom, (x) => (x.fills.red ?? 0) > 0, 25_000)
      check(
        'over budget: zones fill in order; tray: the red bubble',
        d.fills.green === 1 && d.fills.amber === 1 && (d.fills.red ?? 0) > 0 && controller.trayModel()?.icon.kind === 'over',
        { fills: d.fills, icon: controller.trayModel()?.icon }
      )
      d = await waitFor(dom, (x) => x.pill === '+0:10', 15_000)
      check('10 s over: stripe grows to 10 px, pill shows +0:10', d.thicknessPx === 10 && d.pill === '+0:10', d)
      const opacities: number[] = []
      const trayOpacities = new Set<number>()
      for (let i = 0; i < 12; i++) {
        opacities.push((await dom()).opacity)
        const icon = controller.trayModel()?.icon
        if (icon?.kind === 'over') trayOpacities.add(icon.opacity)
        await delay(70)
      }
      check(
        'it pulses: the stripe, and the tray icon in two steps (full, and 40 % with Strong escalation)',
        Math.max(...opacities) - Math.min(...opacities) > 0.2 && [...trayOpacities].sort().join(' ') === '0.4 1',
        { opacities, trayOpacities: [...trayOpacities] }
      )
    }
    controller.setListening(false)
    const offTurns = await waitFor(() => turns.slice(beforeOff), (r) => !fakeMic || r.some((x) => x.endedBy === 'listen-off'))
    const offModel = controller.trayModel()
    check(
      'listening off: the running turn ends (listen-off), the audio window closes, tray "Off · starts with your next call", menu "Start timing"',
      (!fakeMic || offTurns.some((x) => x.endedBy === 'listen-off')) &&
        !controller.audio.windowOpen &&
        controller.listeningInfo().state === 'off' &&
        !controller.view().listening &&
        offModel?.status === 'Off · starts with your next call' &&
        offModel.listening.action.label === 'Start timing',
      { offTurns, info: controller.listeningInfo(), offModel }
    )
    if (fakeMic) {
      d = await waitFor(dom, (x) => x.phase === 'holding')
      check('stopped over budget: holds size and pill, no pulse', d.thicknessPx === 10 && d.pill?.startsWith('+0:1') && d.opacity === 1, d)
      const over = (await waitFor(loggedTurns, (l) => l.some((x) => x.endedBy === 'listen-off'))).find((x) => x.endedBy === 'listen-off')
      check(
        'over-budget turn logged: red, overtime = duration − 1.5 s budget',
        over?.peakZone === 'red' && over.overtimeS > 10 && near(over.overtimeS, over.durationS - 1.5, 0.02) && over.preset === 'quick',
        over
      )
    }
    store.update((c) => {
      c.rules = { ...rules }
    })
    controller.setPreset('coach')
    await waitFor(dom, (x) => x.phase === 'idle', 6000)

    // A loopback that keeps ending right after it opens (macOS without system-audio permission does that): three
    // tries, 2, 5 and 15 s after each end, then timing goes on with the mic alone and says why (0.3.10).
    const restarts: string[] = []
    const frames = { me: 0, far: 0 }
    const onRestart = controller.audio.onRestart
    const onVad = controller.audio.onVad
    controller.audio.onRestart = (why) => {
      restarts.push(why)
      onRestart(why)
    }
    controller.audio.onVad = (f, t) => {
      if (f.me !== null) frames.me++
      if (f.far !== null) frames.far++
      onVad(f, t)
    }
    controller.audio.testEndLoopbackAfterMs = 200
    controller.setListening(true)
    const gaveUp = await waitFor(() => controller.listeningInfo(), (l) => l.state === 'running' && l.warning?.includes('keeps ending') === true, 45_000)
    const restartsAtGiveUp = restarts.length
    await delay(1000) // frames cut before the loopback went may still be on their way
    frames.me = frames.far = 0
    await delay(3000)
    const alone = controller.listeningInfo()
    check(
      'loopback ending right after it opens: three tries, then timing goes on with the mic alone, with a warning, and no more restarts',
      restartsAtGiveUp === 3 &&
        restarts.length === 3 &&
        restarts.every((why) => why === 'loopback-ended') &&
        alone.state === 'running' &&
        !alone.loopback &&
        alone.warning === "Can't detect other voices (the speaker audio keeps ending right after it opens). Turns won't end early when someone else talks." &&
        frames.me > 0 &&
        frames.far === 0 &&
        controller.audio.windowOpen,
      { restarts, gaveUp, alone, frames }
    )
    controller.audio.testEndLoopbackAfterMs = null
    controller.audio.onRestart = onRestart
    controller.audio.onVad = onVad
    controller.setListening(false)
    await waitFor(() => controller.listeningInfo(), (l) => l.state === 'off')
    await waitFor(dom, (x) => x.phase === 'idle', 6000)

    // ---- Meetings ----
    // The consent store as it is: the helper reports it, and the reg.exe fallback reads it too.
    const storeKeys = await waitFor(() => controller.mics.storeKeys, (k) => k !== null, 5000)
    const viaReg = await readMicConsumers().catch((e: unknown) => String(e))
    check(
      'meeting watch: the mic-watch helper reports the consent store; reg.exe (the fallback) reads it too',
      controller.mics.method === 'helper' && storeKeys !== null && controller.mics.error === null && Array.isArray(viaReg) && viaReg.length > 0,
      { method: controller.mics.method, storeKeys, error: controller.mics.error, viaReg: Array.isArray(viaReg) ? viaReg.length : viaReg }
    )

    // From here on meetings are played: Teams takes the mic, then lets go. A meeting ends 1 s later (normally 10 s).
    controller.meetings.endDelayS = 1
    const meetingsBefore = readJsonl<MeetingLogEntry>(MEETINGS_LOG).length
    const turnsBeforeMeeting = turns.length
    controller.mics.simulate([TEAMS_KEY])
    const inMeeting = await waitFor(() => controller.listeningInfo(), (l) => l.state === 'running', 15_000)
    /** The mic a meeting opens when no app's mic is known (S24 checks that following picks another one). */
    const usualMic = inMeeting.mic
    d = await dom()
    check(
      'meeting: Teams using the mic starts timing and shows the stripe; tray "On · Teams", menu "Skip the rest of this meeting"',
      inMeeting.on &&
        inMeeting.reason === 'meeting' &&
        controller.meetingInfo().app === 'teams' &&
        controller.view().listening &&
        d.visible &&
        ['listening', 'talking', 'over'].includes(controller.trayModel()?.icon.kind ?? '') &&
        (controller.trayModel()?.status.startsWith('On · Teams') ?? false) &&
        controller.trayModel()?.listening.action.label === 'Skip the rest of this meeting',
      { inMeeting, meeting: controller.meetingInfo(), tray: controller.trayModel(), visible: d.visible }
    )
    if (fakeMic) {
      const inTeams = await waitFor(() => loggedTurns().filter((e) => e.app === 'teams' && e.startedBy === 'voice'), (l) => l.length > 0, 25_000)
      check('meeting: voice turns in it are logged with app "teams"', inTeams.length > 0, inTeams)
    }

    ps = await openPanel()
    ps = (await waitFor(panelDebug, (x) => x.state?.status.word === 'On' && x.state.turn !== null, 5000)).state
    check(
      'panel in a meeting: "On · Teams", the turn bar, no button, no last meeting; the meeting counted today',
      ps?.status.word === 'On' &&
        (ps.status.detail?.startsWith('Teams') ?? false) &&
        ps.turn !== null &&
        ps.action === null &&
        ps.today.last === null &&
        ps.today.tiles !== null &&
        ps.today.meetings === '1 meeting',
      ps
    )
    await panelShots('meeting')
    // Skip the rest of the meeting from the menu (as its item does): the panel says Paused and offers Resume.
    controller.setListening(false)
    d = await waitFor(dom, (x) => !x.visible, 6000)
    ps = (await waitFor(panelDebug, (x) => x.state?.status.word === 'Paused', 3000)).state
    const resumeShown = await pjs<string | null>(`document.getElementById('action').hidden ? null : document.getElementById('action').textContent`)
    await panelShots('paused')
    check(
      'meeting: Skip the rest of it (menu): mic released, stripe hidden; tray and panel "Paused · this Teams meeting", Resume in the panel, menu "Resume timing this meeting"',
      ps?.status.detail === 'this Teams meeting' &&
        ps.action === 'resume' &&
        resumeShown === 'Resume' &&
        ps.turn === null &&
        controller.meetingInfo().skipped &&
        !controller.audio.windowOpen &&
        !d.visible &&
        controller.trayModel()?.icon.kind === 'off' &&
        controller.trayModel()?.status === 'Paused · this Teams meeting' &&
        controller.trayModel()?.listening.action.label === 'Resume timing this meeting',
      { meeting: controller.meetingInfo(), visible: d.visible, tray: controller.trayModel(), panel: ps, resumeShown }
    )
    await pclick('#action')
    const again = await waitFor(() => controller.listeningInfo(), (l) => l.state === 'running', 15_000)
    ps = (await waitFor(panelDebug, (x) => x.state?.status.word === 'On', 3000)).state
    panel.close()
    check(
      "meeting: the panel's Resume times it again (as the meeting, so it stops with it); the button goes",
      again.reason === 'meeting' && !controller.meetingInfo().skipped && ps?.action === null,
      { again, panel: ps }
    )

    // A turn that only the meeting's end can end: no silence or takeover ending within the next few seconds.
    store.update((c) => {
      c.rules.maxPauseS = 30
      c.rules.takeoverS = 30
    })
    if (fakeMic) await waitFor(dom, (x) => x.phase === 'talking' || x.phase === 'grace', 20_000)
    // The summary notification (off by default); e2e meetings are shorter than the usual minute.
    store.update((c) => {
      c.notify.meetingSummary = true
    })
    controller.summaryMinS = 0
    const notesBefore = notes.length
    const beforeEnd = turns.length
    controller.mics.simulate([])
    const endTurns = await waitFor(() => turns.slice(beforeEnd), (r) => r.some((x) => x.endedBy === 'meeting-ended'), 5000)
    const meetingLines = await waitFor(() => readJsonl<MeetingLogEntry>(MEETINGS_LOG).slice(meetingsBefore), (l) => l.length > 0)
    const m = meetingLines[0]
    const meetingTurns = turns.length - turnsBeforeMeeting
    check(
      'meeting ends 1 s after Teams lets go: the running turn ends (meeting-ended); meetings.jsonl gets a line with its turns',
      (!fakeMic || (endTurns.some((x) => x.endedBy === 'meeting-ended') && loggedTurns().at(-1)?.app === 'teams')) &&
        meetingLines.length === 1 &&
        m?.app === 'teams' &&
        m.endedBy === 'released' &&
        m.listened &&
        m.turns === meetingTurns &&
        m.durationS > 3,
      { endTurns, meetingLines, meetingTurns }
    )
    check(
      'meetings.jsonl: voices heard, talk share, and the app’s own CPU use',
      m !== undefined &&
        m.v === 4 &&
        typeof m.cpuPct === 'number' &&
        m.cpuPct > 0 &&
        (fakeMic ? m.speakingS > 0 && m.talkShare !== null && m.talkShare > 0 : m.talkShare === null || (m.talkShare >= 0 && m.talkShare <= 1)),
      { speakingS: m?.speakingS, othersS: m?.othersS, talkShare: m?.talkShare, cpuPct: m?.cpuPct }
    )
    const summary = notes.slice(notesBefore).find((n) => n.summary)
    check(
      'summary after the meeting (when switched on): "Teams meeting · 1 min", "You talked n % · n turns, n over budget"',
      summary !== undefined && /^Teams meeting · \d+ min$/.test(summary.title) && (fakeMic ? /^You talked \d+ % · \d+ turns?, (none|\d+) over budget$/ : /turn/).test(summary.content),
      { notes: notes.slice(notesBefore) }
    )
    store.update((c) => {
      c.notify.meetingSummary = false
    })
    d = await waitFor(dom, (x) => x.phase === 'idle' && !x.visible, 8000)
    check(
      'after the meeting: the stripe hides once the bar has drained; tray: an outline, "Off · starts with your next call"',
      !d.visible && controller.trayModel()?.icon.kind === 'off' && controller.trayModel()?.status === 'Off · starts with your next call',
      { visible: d.visible, tray: controller.trayModel()?.status }
    )
    ps = await openPanel()
    const lastShown = await pjs<boolean>(`!document.getElementById('today-last').hidden && document.getElementById('turn').hidden`)
    // What the tiles and the last meeting say on the page.
    const todayShown = await pjs<Record<string, string | boolean>>(
      `({ talk: document.getElementById('tile-talk').textContent, share: document.getElementById('tile-share').textContent,` +
        ` over: document.getElementById('tile-over').textContent, red: document.getElementById('tile-over').classList.contains('over'),` +
        ` words: document.getElementById('tile-over-words').textContent, last: document.getElementById('last-title').textContent,` +
        ` numbers: document.getElementById('last-numbers').textContent, head: document.getElementById('today-meetings').textContent })`
    )
    await panelShots('after')
    panel.close()
    const clock = (iso: string | undefined): string => iso?.slice(11, 16) ?? '?'
    check(
      'panel after the meeting: Off, no bar; "Today · 1 meeting", the tiles (n min talking, n % of the talk, turns over budget, red when any), and the last one ("Teams hh:mm–hh:mm", "n min · you n %")',
      lastShown &&
        ps?.status.word === 'Off' &&
        ps.today.meetings === '1 meeting' &&
        todayShown.head === ' · 1 meeting' &&
        ps.today.tiles !== null &&
        /^\d+ min$/.test(ps.today.tiles.talk) &&
        todayShown.talk === ps.today.tiles.talk &&
        todayShown.over === String(ps.today.tiles.over) &&
        todayShown.red === ps.today.tiles.over > 0 &&
        /^turns? over budget$/.test(String(todayShown.words)) &&
        ps.today.last?.title === `Teams ${clock(m?.start)}–${clock(m?.end)}` &&
        todayShown.last === ps.today.last.title &&
        /^\d+ min/.test(String(todayShown.numbers)) &&
        (fakeMic ? /^\d+ %$/.test(ps.today.tiles.share ?? '') && todayShown.share === ps.today.tiles.share && / · you \d+ %$/.test(String(todayShown.numbers)) : true),
      { ps, lastShown, todayShown, meeting: m }
    )
    store.update((c) => {
      c.rules = { ...rules }
    })

    // A meeting timed with the speaker sound off (G3): the loopback isn't asked for, and the others' time and the
    // share are unknown, so they're logged as null.
    store.update((c) => {
      c.audio.speakerSound = false
    })
    const requestsBefore = loopbackRequests()
    const offMeetingsBefore = readJsonl<MeetingLogEntry>(MEETINGS_LOG).length
    controller.mics.simulate([TEAMS_KEY])
    const offRunning = await waitFor(() => controller.listeningInfo(), (l) => l.state === 'running', 15_000)
    // The fixture speaks in every 7 s stretch of it.
    await delay(fakeMic ? 7000 : 3000)
    controller.mics.simulate([])
    const offLine = (await waitFor(() => readJsonl<MeetingLogEntry>(MEETINGS_LOG).slice(offMeetingsBefore), (l) => l.length > 0, 8000))[0]
    check(
      "meeting with the speaker sound off: no loopback asked for; meetings.jsonl (v 4) has my speaking time but no others' time or share",
      offRunning.state === 'running' &&
        !offRunning.loopback &&
        loopbackRequests() === requestsBefore &&
        offLine?.v === 4 &&
        offLine.othersS === null &&
        offLine.talkShare === null &&
        offLine.listened &&
        (!fakeMic || offLine.speakingS > 0),
      { offRunning, requests: loopbackRequests() - requestsBefore, offLine }
    )
    store.update((c) => {
      c.audio.speakerSound = true
    })
    await waitFor(dom, (x) => x.phase === 'idle' && !x.visible, 8000)

    // One meeting app handing over to another (a Meet call, then a Teams call straight after, 1.0.1): two
    // meetings, and timing carries on across the switch, the mic never closed.
    const handoffBefore = readJsonl<MeetingLogEntry>(MEETINGS_LOG).length
    controller.mics.simulate([CHROME_KEY])
    await waitFor(() => controller.listeningInfo(), (l) => l.state === 'running' && controller.meetingInfo().app === 'chrome', 15_000)
    let handoffStops = 0
    const stopAudio = controller.audio.stop
    controller.audio.stop = function (this: typeof controller.audio) {
      handoffStops++
      stopAudio.call(this)
    }
    controller.mics.simulate([TEAMS_KEY])
    const firstCall = (await waitFor(() => readJsonl<MeetingLogEntry>(MEETINGS_LOG).slice(handoffBefore), (l) => l.length > 0, 8000))[0]
    const handedOver = { info: controller.listeningInfo(), app: controller.meetingInfo().app, tray: controller.trayModel()?.status, windowOpen: controller.audio.windowOpen }
    controller.audio.stop = stopAudio
    controller.mics.simulate([])
    const handoffLines = await waitFor(() => readJsonl<MeetingLogEntry>(MEETINGS_LOG).slice(handoffBefore), (l) => l.length > 1, 8000)
    const secondCall = handoffLines[1]
    check(
      'meetings: Chrome handing the mic to Teams logs two meetings, the second starting as the first ends; timing carries on, the mic never closed',
      handoffLines.length === 2 &&
        firstCall?.app === 'chrome' &&
        firstCall.apps.join() === 'chrome' &&
        secondCall?.app === 'teams' &&
        secondCall.apps.join() === 'teams' &&
        Math.abs(Date.parse(secondCall.start) - Date.parse(firstCall.end)) < 1000 &&
        handoffStops === 0 &&
        handedOver.windowOpen &&
        handedOver.info.on &&
        handedOver.info.state === 'running' &&
        handedOver.app === 'teams' &&
        (handedOver.tray?.startsWith('On · Teams') ?? false),
      { handoffLines, handedOver, handoffStops }
    )
    await waitFor(dom, (x) => x.phase === 'idle' && !x.visible, 8000)

    // Back-to-back meetings in the same app (S27, 1.0.3): Teams lets go of the mic for a moment (here 0.4 s, under
    // the test runs' 1 s end delay) and takes it back. Its window titles (played, with made-up names) name another
    // meeting: two meetings, split where it let go and where it took the mic back, and timing carries on. A rejoin
    // (the same meeting's window back) stays one meeting.
    const teamsMain: AppWindow = { exe: 'ms-teams.exe', title: 'Chat | Planning | Microsoft Teams' }
    const teamsMeeting = (name: string): AppWindow => ({ exe: 'ms-teams.exe', title: `${name} | Microsoft Teams` })
    const splitBefore = readJsonl<MeetingLogEntry>(MEETINGS_LOG).length
    controller.mics.simulate([TEAMS_KEY])
    await waitFor(() => controller.listeningInfo(), (l) => l.state === 'running' && controller.meetingInfo().app === 'teams', 15_000)
    // The helper reports the windows once asked, as the meeting starts.
    controller.mics.simulateWindows([teamsMain, teamsMeeting('Weekly planning')])
    await delay(1500)
    let splitStops = 0
    const stopForSplit = controller.audio.stop
    controller.audio.stop = function (this: typeof controller.audio) {
      splitStops++
      stopForSplit.call(this)
    }
    const leftAt = Date.now()
    controller.mics.simulateWindows([teamsMain])
    controller.mics.simulate([])
    await delay(400)
    const joinedAt = Date.now()
    controller.mics.simulateWindows([teamsMain, { exe: 'ms-teams.exe', title: 'Meeting join | Design review | Microsoft Teams' }])
    controller.mics.simulate([TEAMS_KEY])
    await delay(500)
    controller.mics.simulateWindows([teamsMain, teamsMeeting('Design review')])
    const splitFirst = (await waitFor(() => readJsonl<MeetingLogEntry>(MEETINGS_LOG).slice(splitBefore), (l) => l.length > 0, (TITLES_DECIDE_S + 4) * 1000))[0]
    const afterSplit = { info: controller.listeningInfo(), app: controller.meetingInfo().app }
    // A rejoin: the meeting's window closes and comes back.
    controller.mics.simulateWindows([teamsMain])
    controller.mics.simulate([])
    await delay(400)
    controller.mics.simulateWindows([teamsMain, teamsMeeting('Design review')])
    controller.mics.simulate([TEAMS_KEY])
    await delay((TITLES_DECIDE_S + 1.5) * 1000)
    const linesAfterRejoin = readJsonl<MeetingLogEntry>(MEETINGS_LOG).slice(splitBefore).length
    controller.audio.stop = stopForSplit
    controller.mics.simulate([])
    controller.mics.simulateWindows(null)
    const splitLines = await waitFor(() => readJsonl<MeetingLogEntry>(MEETINGS_LOG).slice(splitBefore), (l) => l.length > 1, 8000)
    const splitSecond = splitLines[1]
    check(
      "meetings: Teams taking the mic back with another meeting's window logs two meetings, split where it let go and took it back; a rejoin stays one; timing carries on",
      splitLines.length === 2 &&
        linesAfterRejoin === 1 &&
        splitFirst?.app === 'teams' &&
        splitSecond?.app === 'teams' &&
        Math.abs(Date.parse(splitFirst.end) - leftAt) < 600 &&
        Math.abs(Date.parse(splitSecond.start) - joinedAt) < 600 &&
        splitStops === 0 &&
        afterSplit.info.on &&
        afterSplit.info.state === 'running' &&
        afterSplit.app === 'teams',
      { splitLines, linesAfterRejoin, afterSplit, splitStops, leftAt: isoLocal(leftAt), joinedAt: isoLocal(joinedAt) }
    )
    await waitFor(dom, (x) => x.phase === 'idle' && !x.visible, 8000)

    // ---- The meeting app's devices (S24) ----
    // Session reports are played as well: which app records from and plays on which device.
    const realInputs = (): { id: string; label: string }[] => controller.audio.devices.filter((x) => x.id !== 'default' && x.id !== 'communications')
    const inputs = realInputs()
    const teamsExe = 'C:\\Program Files\\WindowsApps\\MSTeams_25.1.0_x64__8wekyb3d8bbwe\\ms-teams.exe'
    const webviewExe = 'C:\\Program Files (x86)\\Microsoft\\EdgeWebView\\Application\\131.0\\msedgewebview2.exe'
    const speakersEp: AudioEndpoint = { id: 'out-speakers', name: 'Speakers (Test Audio)', formFactor: FORM.speakers, container: COMPUTER_CONTAINER }
    const headphonesEp: AudioEndpoint = { id: 'out-headphones', name: 'Headphones (Test Headset)', formFactor: FORM.headphones, container: '{7e57}' }
    const teamsUses = (mic: AudioEndpoint, output: AudioEndpoint, defaultOutput: AudioEndpoint): AudioSessionReport => ({
      defaultRender: defaultOutput,
      defaultCapture: null,
      communicationsCapture: null,
      sessions: [
        { flow: 'capture', device: mic, pid: 101, exes: [teamsExe] },
        { flow: 'render', device: output, pid: 102, exes: [webviewExe, webviewExe, teamsExe] }
      ]
    })
    // Not the mic a meeting opens without a session report (the communications or default one), so following shows.
    const appInput = inputs.find((x) => usualMic === null || !sameDevice(usualMic, bareLabel(x.label))) ?? inputs.at(-1)
    const appMicEp: AudioEndpoint = { id: 'in-app', name: bareLabel(appInput?.label ?? 'Fake Audio Input') }
    const runningInfo = (ok: (l: ListeningInfo) => boolean, ms = 15_000): Promise<ListeningInfo> =>
      waitFor(() => controller.listeningInfo(), (l) => l.state === 'running' && ok(l), ms)
    const endPlayedMeeting = async (): Promise<MeetingLogEntry | undefined> => {
      const before = readJsonl<MeetingLogEntry>(MEETINGS_LOG).length
      // Teams lets go of the mic: its mic stream stops (it still plays), and the consent store says so (S28).
      const report = controller.mics.sessions
      if (report) controller.mics.simulateSessions({ ...report, sessions: report.sessions.filter((x) => x.flow !== 'capture') })
      controller.mics.simulate([])
      const line = (await waitFor(() => readJsonl<MeetingLogEntry>(MEETINGS_LOG).slice(before), (l) => l.length > 0, 8000))[0]
      await waitFor(() => controller.listeningInfo(), (l) => !l.on, 6000)
      return line
    }

    // "Same as the meeting app" (the default): the meeting opens the input Teams records from.
    controller.mics.simulateSessions(teamsUses(appMicEp, speakersEp, speakersEp))
    controller.mics.simulate([TEAMS_KEY])
    const followed = await runningInfo((l) => l.mic !== null && sameDevice(l.mic, appMicEp.name))
    check(
      "devices: with “Same as the meeting app” (the default) timing opens the mic Teams records from, not the usual one, and marks it as Teams' mic; no warning",
      store.config.audio.micDeviceId === 'meeting' &&
        inputs.length > 0 &&
        usualMic !== null &&
        // With the real devices there may be one input only (TT_E2E_REAL_AUDIO=1 on a laptop): then it's the same.
        (!sameDevice(usualMic, appMicEp.name) || (!fakeMic && inputs.length === 1)) &&
        followed.mic !== null &&
        sameDevice(followed.mic, appMicEp.name) &&
        followed.micApp === 'Teams' &&
        followed.loopback &&
        followed.warnings.length === 0,
      { followed, usualMic, appMic: appMicEp.name, inputs }
    )

    // Teams plays out loud on the speakers while the default output (what the loopback records, and what the mic's
    // echo cancellation takes out) is a headset (12-02, S26): the mic would take the others for me, so no turns.
    const notesBeforeLoud = notes.length
    const turnsBeforeLoud = loggedTurns().length
    controller.mics.simulateSessions(teamsUses(appMicEp, speakersEp, headphonesEp))
    const loud = await runningInfo((l) => l.outLoud, 8000)
    const loudText =
      "Teams plays on Speakers (Test Audio), not on the default output, Headphones (Test Headset), so others' voices would count as yours. " +
      "Choose Speakers (Test Audio) as Windows' output (the speaker icon on the taskbar), or switch Teams to Headphones (Test Headset)."
    const loudTray = controller.trayModel()
    ps = await openPanel()
    ps = (await waitFor(panelDebug, (x) => x.state?.status.word === "Can't time turns", 3000)).state
    panel.close()
    await delay(fakeMic ? 7000 : 2000) // the fixture speaks in every 7 s
    const loudView = controller.view()
    const loudNote = notes.slice(notesBeforeLoud).find((n) => n.title === "Turnwise can't time turns")
    check(
      "devices: Teams playing out loud on another output than the default one: “Can't time turns” with what to change, in the tooltip, the panel and a notification; no turns meanwhile",
      loud.outLoud &&
        !loud.loopback &&
        loud.error === loudText &&
        loud.warnings.length === 0 &&
        loudTray?.icon.kind === 'error' &&
        loudTray.status.startsWith("Can't time turns: Teams plays on Speakers") &&
        ps?.problems[0] === loudText &&
        loudNote?.content === loudText &&
        loudView.phase === 'idle' &&
        loggedTurns().length === turnsBeforeLoud,
      { loud, loudTray, panelProblems: ps?.problems, loudNote, phase: loudView.phase, turns: loggedTurns().length - turnsBeforeLoud }
    )

    // Teams moves into the headset, which still isn't the default output: timing again, without the others' voices.
    controller.mics.simulateSessions(teamsUses(appMicEp, headphonesEp, speakersEp))
    const mismatched = await runningInfo((l) => !l.outLoud && !l.loopback && l.warnings.length > 0, 8000)
    const mismatchText =
      "Others' voices aren't counted: Teams plays on Headphones (Test Headset), not on the default output, Speakers (Test Audio). Turns end when you pause."
    ps = await openPanel()
    ps = (await waitFor(panelDebug, (x) => x.state?.problems.includes(mismatchText) ?? false, 3000)).state
    panel.close()
    await delay(fakeMic ? 7000 : 2000)
    const mismatchLine = await endPlayedMeeting()
    check(
      'devices: Teams playing in a headset that is not the default output: timing goes on, the loopback no longer counts, a warning in the panel and the menu, and the meeting logs no others or share',
      !mismatched.loopback &&
        mismatched.error === null &&
        mismatched.warning === mismatchText &&
        controller.trayModel() !== null &&
        (ps?.problems.includes(mismatchText) ?? false) &&
        mismatchLine?.v === 4 &&
        mismatchLine.othersS === null &&
        mismatchLine.talkShare === null &&
        (!fakeMic || mismatchLine.speakingS > 0),
      { mismatched, panelProblems: ps?.problems, mismatchLine }
    )

    // A mic chosen in Settings stays, and says so when Teams uses another one.
    const chosen = inputs.find((x) => !sameDevice(x.label, appMicEp.name))
    if (chosen) {
      store.update((c) => {
        c.audio.micDeviceId = chosen.id
      })
      controller.mics.simulateSessions(teamsUses(appMicEp, speakersEp, speakersEp))
      controller.mics.simulate([TEAMS_KEY])
      const kept = await runningInfo((l) => l.warnings.length > 0)
      await endPlayedMeeting()
      check(
        'devices: a mic chosen in Settings stays chosen; when Teams uses another one, a warning names both',
        kept.mic !== null &&
          sameDevice(kept.mic, chosen.label) &&
          kept.micApp === null &&
          kept.warning === `Teams uses ${appMicEp.name}, but Turnwise is set to ${bareLabel(kept.mic)} (Settings → Timing → Microphone).`,
        { kept, chosen, appMic: appMicEp.name }
      )
    } else if (fakeMic) check('devices: a second input to choose in Settings', false, { inputs })
    store.update((c) => {
      c.audio.micDeviceId = 'meeting'
    })
    // Teams on a mic that isn't among the inputs: the usual one is timed, and the warning says so.
    const missingEp: AudioEndpoint = { id: 'in-missing', name: 'USB Headset (Not Here)' }
    controller.mics.simulateSessions(teamsUses(missingEp, speakersEp, speakersEp))
    controller.mics.simulate([TEAMS_KEY])
    const missing = await runningInfo((l) => l.warnings.length > 0)
    await endPlayedMeeting()
    check(
      "devices: Teams on a mic that isn't in the list: the usual one is timed, with a warning",
      missing.mic !== null && missing.warning === `Teams uses USB Headset (Not Here), which isn't in the microphone list; timing uses ${bareLabel(missing.mic)} instead.`,
      missing
    )

    // A meeting from the mic stream alone (S28, 1.0.4): after a Windows update (build 26300) the consent store no
    // longer notes mic use, so Teams' capture stream starts the meeting, and its end ends it.
    const streamBefore = readJsonl<MeetingLogEntry>(MEETINGS_LOG).length
    controller.mics.simulate([])
    controller.mics.simulateSessions(teamsUses(appMicEp, speakersEp, speakersEp))
    const fromStream = await runningInfo(() => controller.meetingInfo().app === 'teams')
    const streamMeeting = controller.meetingInfo()
    const streamLine = await endPlayedMeeting()
    check(
      "meetings: Teams' mic stream alone starts a meeting (the consent store silent, as since Windows build 26300), and the stream stopping ends it",
      fromStream.on &&
        fromStream.reason === 'meeting' &&
        streamMeeting.app === 'teams' &&
        streamMeeting.micApps.join() === 'teams' &&
        streamLine?.app === 'teams' &&
        readJsonl<MeetingLogEntry>(MEETINGS_LOG).length === streamBefore + 1,
      { fromStream, streamMeeting, streamLine }
    )
    controller.mics.simulateSessions(EMPTY_SESSION_REPORT)
    await waitFor(dom, (x) => x.phase === 'idle' && !x.visible, 8000)

    // A mic that gives no sound (here its track turned off for a while): "Can't time turns" while it lasts.
    if (fakeMic) {
      controller.audio.silence.afterS = 4
      controller.audio.testSilenceMicMs = [100, 9000]
      const notesBeforeSilence = notes.length
      controller.setListening(true)
      const silent = await waitFor(() => controller.listeningInfo(), (l) => l.micSilent, 15_000)
      const silentTray = controller.trayModel()
      ps = await openPanel()
      ps = (await waitFor(panelDebug, (x) => x.state?.status.word === "Can't time turns", 3000)).state
      panel.close()
      const sound = await waitFor(() => controller.listeningInfo(), (l) => !l.micSilent, 15_000)
      const soundTray = controller.trayModel()
      const silenceNote = notes.slice(notesBeforeSilence).find((n) => n.title === "Turnwise can't time turns")
      controller.setListening(false)
      controller.audio.silence.afterS = MIC_SILENT_AFTER_S
      controller.audio.testSilenceMicMs = null
      check(
        "silent mic: after a while without sound, “Can't time turns: No sound comes from …” in the tooltip, the panel and a notification, with the ! icon; it clears at the first sound",
        silent.micSilent &&
          silent.state === 'running' &&
          silent.error === `No sound comes from ${bareLabel(silent.mic ?? '')}.` &&
          silentTray?.icon.kind === 'error' &&
          silentTray.status === `Can't time turns: ${silent.error}` &&
          silentTray.listening.problem === silent.error &&
          ps?.problems[0] === silent.error &&
          silenceNote !== undefined &&
          silenceNote.content.startsWith(silent.error) &&
          !sound.micSilent &&
          soundTray?.icon.kind !== 'error',
        { silent, silentTray, panel: ps, silenceNote, sound, soundTray: soundTray?.icon }
      )
      await waitFor(dom, (x) => x.phase === 'idle' && !x.visible, 8000)
    }
    controller.setPreset('quick')

    // ---- Settings window ----
    const turnsBefore = loggedTurns().length
    controller.onOpenSettings()
    await waitFor(() => settings.window, (w) => w !== null)
    const loaded = await waitFor(() => sjs<string>('document.body.dataset.loaded ?? ""'), (v) => v === 'yes', 10_000)
    await screenshots('idle')
    let s = await snapshot()
    const quickChecked = await sjs<boolean>(`document.querySelector("[data-id='quick'] input[type=radio]").checked`)
    const noMode = await sjs<boolean>(`document.getElementById('mode') === null && document.getElementById('hotkey') === null`)
    controller.onOpenSettings('budgets')
    const section = await waitFor(() => sjs<string>('document.body.dataset.section ?? ""'), (v) => v === 'budgets', 5000)
    const wording = await sjs<string>(
      `[document.getElementById('h-timing').textContent, document.getElementById('add-preset').textContent, document.querySelector('.preset-head').textContent.trim()].join('|')`
    )
    check(
      'settings: "Edit budgets…" scrolls to the Turn budgets section; Preset is called Turn budget',
      section === 'budgets' && wording === 'Turn budgets|Add budget|BudgetGreenAmberRed',
      { section, wording }
    )
    check(
      'settings: opens on the current settings (Quick active, no Mode or Shortcut, autostart only when installed)',
      loaded === 'yes' && quickChecked && noMode && s.placement !== null && !s.placement.pinned && !s.autostart.supported,
      { loaded, quickChecked, noMode, placement: s.placement, autostart: s.autostart }
    )
    // The words that name the system come from core/platform-words.ts (0.3.11); on Windows they read as before.
    const systemWords = await sjs<string>(
      `[document.getElementById('autostart-label').textContent, ...[...document.querySelectorAll('#mic option')].slice(0, 3).map((o) => o.textContent.split(' (')[0])].join('|')`
    )
    check(
      'settings: Windows wording: "Start with Windows", and "Same as the meeting app" (chosen), the communications and default devices head the microphone list',
      s.platform === 'win32' &&
        systemWords === 'Start with Windows|Same as the meeting app|Windows communications device|Windows default device' &&
        (await sjs<string>(`document.getElementById('mic').value`)) === 'meeting',
      { platform: s.platform, systemWords }
    )

    await click('#summary')
    const summaryOn = await waitFor(() => store.config.notify.meetingSummary, (v) => v)
    await click('#summary')
    const summaryOff = await waitFor(() => store.config.notify.meetingSummary, (v) => !v)
    check('settings: "Show a summary notification" after a meeting is saved (off by default)', summaryOn && !summaryOff, { summaryOn, summaryOff })

    await setInput('#thickness', '10')
    d = await waitFor(dom, (x) => x.thicknessPx === 10)
    check('settings: thickness 10 px is saved and the stripe redraws', store.config.stripe.thicknessPx === 10 && d.thicknessPx === 10, { saved: store.config.stripe.thicknessPx, dom: d.thicknessPx })
    await setInput('#thickness', '6')
    await waitFor(dom, (x) => x.thicknessPx === 6)

    await setInput("[data-id='quick'] input[data-zone='green']", '1')
    d = await waitFor(dom, (x) => near(x.zoneWidths[0], 0.5, 0.01))
    check('settings: editing a zone saves the preset and resizes the stripe zones', store.config.presets.find((p) => p.id === 'quick')?.zones.green === 1 && near(d.zoneWidths[0], 0.5, 0.01), d.zoneWidths)

    await setInput("[data-id='quick'] input[data-zone='red']", '-3')
    const zoneError = await waitFor(() => text("[data-id='quick'] .error"), (t) => t !== '')
    check('settings: an invalid zone value shows an error and saves nothing', zoneError.includes('0 to 600') && store.config.presets.find((p) => p.id === 'quick')?.zones.red === 0.5, zoneError)
    await setInput("[data-id='quick'] input[data-zone='red']", '0.5')

    // Preview: Quick is now 1/0.5/0.5 s; at 4× it passes the budget in 0.5 s and runs 20 s over in 5 s more.
    await click('#preview-4')
    d = await waitFor(dom, (x) => x.phase === 'talking')
    await delay(1500)
    d = await dom()
    s = await snapshot()
    check(
      'preview 4×: shows the stripe and runs past the budget (pill), tray status unchanged',
      d.phase === 'talking' && d.visible && d.pill !== null && d.pill.startsWith('+0:') && s.preview === 4 && controller.trayModel()?.status === 'Off · starts with your next call',
      { d, preview: s.preview, tray: controller.trayModel()?.status }
    )
    await click('#preview-stop')
    d = await waitFor(dom, (x) => x.phase === 'idle')
    s = await snapshot()
    check('preview: Stop clears the stripe; no turn is logged', d.phase === 'idle' && s.preview === null && loggedTurns().length === turnsBefore, { phase: d.phase, preview: s.preview })

    // Presets: add (becomes active), delete it, pick Quick again with its radio button.
    await click('#add-preset')
    s = await waitFor(snapshot, (x) => x.config.presets.length === 5)
    const rows = await sjs<number>(`document.querySelectorAll('#presets .preset-wrap').length`)
    check('settings: Add budget copies the active one and selects it', s.config.activePresetId === 'my-budget' && rows === 5 && s.config.presets.at(-1)?.zones.green === 1, { active: s.config.activePresetId, rows })
    await sjs('window.confirm = () => true; true')
    await click("[data-id='my-budget'] [data-action=delete]")
    s = await waitFor(snapshot, (x) => x.config.presets.length === 4)
    await click("[data-id='quick'] input[type=radio]")
    s = await waitFor(snapshot, (x) => x.config.activePresetId === 'quick')
    check('settings: delete a budget; choose the active one with its radio button', s.config.presets.every((p) => p.id !== 'my-budget') && store.config.activePresetId === 'quick', s.config.presets.map((p) => p.id))

    // Listening section: Listen now, the level meter, sensitivity, echo guard (with the voice trace on).
    await click('#trace')
    await waitFor(() => store.config.logging.trace, (v) => v)
    await click('#listen')
    s = await waitFor(snapshot, (x) => x.listening.state === 'running', 15_000)
    const widths: number[] = []
    for (let i = 0; i < 40 && fakeMic; i++) {
      widths.push(await sjs<number>(`parseFloat(document.querySelector('#level-me i').style.width) || 0`))
      await delay(100)
    }
    if (!fakeMic) await delay(3000) // listen long enough for the trace check below
    await screenshots('listening')
    const micOptionCount = await sjs<number>(`document.querySelectorAll('#mic option').length`)
    check(
      'settings: Start timing starts it; the You meter moves; the microphone list is filled',
      s.listening.on && (await text('#listen')) === 'Stop timing' && (!fakeMic || Math.max(...widths) > 50) && micOptionCount >= 2 && s.devices.length > 0,
      { listening: s.listening, maxWidth: Math.max(0, ...widths), micOptionCount, devices: s.devices.length }
    )
    await setInput('#sensitivity', '60')
    await waitFor(() => store.config.audio.vadThreshold, (v) => v === 0.4)
    const mark = await sjs<string>(`document.querySelector('#level-me b').style.left`)
    check('settings: sensitivity 60% saves threshold 0.4 and moves the mark', store.config.audio.vadThreshold === 0.4 && mark === '40%', { saved: store.config.audio.vadThreshold, mark })
    await setInput('#sensitivity', '50')
    await click('#echo-guard input[value=gate]')
    const gated = await waitFor(() => controller.listeningInfo(), (l) => l.state === 'running' && l.method === 'gate', 15_000)
    check('settings: echo guard Gate reopens the mic and gates on the loopback', store.config.audio.echoGuard === 'gate' && gated.method === 'gate', gated)
    await click('#echo-guard input[value=auto]')
    await waitFor(() => controller.listeningInfo(), (l) => l.state === 'running' && l.method === 'aec', 15_000)
    // The speaker sound (G3): unticked, the audio reopens at once with the mic alone; ticked, the loopback is back.
    const loopbackBefore = loopbackRequests()
    await click('#speaker-sound')
    const micOnly = await waitFor(
      () => controller.listeningInfo(),
      (l) => l.state === 'running' && !l.loopback && !store.config.audio.speakerSound,
      15_000
    )
    await delay(1500)
    const offRequests = loopbackRequests() - loopbackBefore
    const farIdle = await sjs<string>(`document.getElementById('level-far').dataset.idle`)
    const gateOff = await sjs<boolean>(`document.querySelector('#echo-guard input[value=gate]').disabled`)
    check(
      'settings: unticking "Use speaker sound to tell when others talk" reopens the mic alone at once: no loopback asked for, the Others meter idle, Gate unavailable',
      !store.config.audio.speakerSound && micOnly.state === 'running' && !micOnly.loopback && offRequests === 0 && farIdle === 'true' && gateOff,
      { micOnly, offRequests, farIdle, gateOff }
    )
    await click('#speaker-sound')
    const both = await waitFor(() => controller.listeningInfo(), (l) => l.state === 'running' && l.loopback, 15_000)
    check('settings: ticking it again brings the loopback back', store.config.audio.speakerSound && both.loopback && loopbackRequests() > loopbackBefore, both)
    await click('#listen')
    s = await waitFor(snapshot, (x) => !x.listening.on)
    check('settings: Stop timing releases the mic', !s.listening.on && !controller.audio.windowOpen && store.config.audio.echoGuard === 'auto', s.listening)
    await click('#trace')
    await waitFor(() => store.config.logging.trace, (v) => !v)
    const traceName = traceFileName(Date.now())
    // Event lines (an audio restart) may sit between the summary lines.
    const isLine = (l: TraceLine | TraceEvent): l is TraceLine => !('event' in l)
    const trace = await waitFor(() => readJsonl<TraceLine | TraceEvent>(traceName).filter(isLine), (l) => l.length >= 20, 5000)
    // Frames come in bursts (0.3.5), but each line covers 100 ms of audio: most lines are 100 ms apart.
    const steps = trace.slice(1).map((l, i) => Date.parse(l.t) - Date.parse(trace[i]!.t))
    const even = steps.filter((ms) => Math.abs(ms - 100) <= 5).length / Math.max(1, steps.length)
    check(
      'settings: the voice trace is written while listening (a line per 100 ms of audio: probabilities, speech flags, phase)',
      trace.length >= 20 &&
        even >= 0.8 &&
        trace.every((l) => typeof l.me === 'number' && typeof l.far === 'number' && typeof l.phase === 'string') &&
        (!fakeMic || trace.some((l) => l.meSpeech)) &&
        (await text('#trace-path')) === log.file(traceName),
      { lines: trace.length, even, steps: steps.slice(0, 30), sample: trace.slice(0, 3), path: await text('#trace-path') }
    )
    await waitFor(dom, (x) => x.phase === 'idle', 6000)

    // Meetings section: Telegram (not ticked by default) using the mic shows as in use and arms nothing; ticked, it does.
    controller.mics.simulate([TELEGRAM_KEY])
    s = await waitFor(snapshot, (x) => x.meeting.micApps.includes('telegram'))
    const telegramBadge = await sjs<boolean>(`!document.querySelector('#meeting-apps input[data-app=telegram]').parentElement.querySelector('.badge').hidden`)
    const ignoredStatus = await text('#meeting-status')
    check(
      'settings: an app that is not ticked shows "in use" and arms nothing',
      s.meeting.app === null && !s.listening.on && telegramBadge && ignoredStatus.includes('Telegram'),
      { meeting: s.meeting, telegramBadge, ignoredStatus }
    )
    await click('#meeting-apps input[data-app=telegram]')
    s = await waitFor(snapshot, (x) => x.meeting.app === 'telegram' && x.listening.on)
    check(
      'settings: ticking Telegram saves it, and its use of the mic becomes a meeting',
      store.config.audio.listenToApps.telegram && s.meeting.app === 'telegram' && s.listening.reason === 'meeting' && (await text('#meeting-status')).includes('Telegram'),
      s.meeting
    )
    await click('#meeting-apps input[data-app=telegram]')
    s = await waitFor(snapshot, (x) => x.meeting.app === null && !x.listening.on, 6000)
    check('settings: unticking it ends that meeting', !store.config.audio.listenToApps.telegram && s.meeting.app === null && !s.listening.on, s.meeting)
    controller.mics.simulate([])
    await waitFor(dom, (x) => x.phase === 'idle', 6000)

    // Placement: pin the top edge of this display, then back to Automatic.
    const autoTarget = overlay.target!
    await click('#edge input[value=top]')
    await waitFor(() => overlay.target?.placement.edge, (e) => e === 'top')
    await waitFor(() => overlay.window?.getBounds().y, (y) => y === autoTarget.display.bounds.y)
    s = await snapshot()
    check(
      'settings: Edge → Top moves the stripe and pins it for this display setup',
      overlay.target?.placement.edge === 'top' && overlay.window?.getBounds().y === autoTarget.display.bounds.y && s.placement?.pinned === true && Object.keys(store.config.placement.overrides).length === 1,
      { target: overlay.target?.placement, bounds: overlay.window?.getBounds(), pinned: s.placement?.pinned }
    )
    await setInput('#display', 'auto')
    await waitFor(() => overlay.target?.placement.edge, (e) => e === autoTarget.placement.edge)
    s = await waitFor(snapshot, (x) => x.placement?.pinned === false)
    check('settings: Automatic puts it back and forgets the pin', overlay.target?.key === autoTarget.key && Object.keys(store.config.placement.overrides).length === 0 && s.placement?.pinned === false, overlay.target?.placement)

    // Screen-capture exclusion, checked on the native window.
    await waitFor(() => overlay.window, (w) => w !== null)
    await click('#capture')
    await waitFor(() => store.config.stripe.excludeFromCapture, (v) => v === false)
    const shared = await probe(overlay.window!)
    await click('#capture')
    await waitFor(() => store.config.stripe.excludeFromCapture, (v) => v === true)
    const hidden = await probe(overlay.window!)
    check('settings: "Hide from screen sharing" toggles the capture exclusion', shared.excludedFromCapture === false && hidden.excludedFromCapture === true, { off: shared.excludedFromCapture, on: hidden.excludedFromCapture })

    // Closing the window ends a running preview.
    await click('#preview-1')
    await waitFor(dom, (x) => x.phase === 'talking')
    settings.close()
    d = await waitFor(dom, (x) => x.phase === 'idle')
    check('closing settings stops the preview', settings.window === null && controller.previewSpeed === null && d.phase === 'idle', { phase: d.phase })

    // Voice-trace files are kept for 14 days (G4): today's and the 14 days before it stay, older ones go, nothing
    // else in the folder is touched, and a file dated after today (a clock set back) stops the cleaning.
    const today = dayOf(isoLocal(Date.now()))
    const traceOf = (days: number): string => `trace-${shiftDay(today, days)}.jsonl`
    const goes = [traceOf(-30), traceOf(-15)]
    const stays = [traceOf(-14), traceFileName(Date.now())]
    const decoys = ['trace-2020-01-01.jsonl.bak', 'trace-2020-02-30.jsonl', 'old-trace-2020-01-01.jsonl']
    for (const name of [...goes, ...stays, ...decoys]) appendFileSync(log.file(name), '')
    const others = readdirSync(log.dir).filter((n) => traceDay(n) === null)
    const future = traceOf(2)
    appendFileSync(log.file(future), '')
    const whileFuture = traces.clean()
    unlinkSync(log.file(future))
    const removed = traces.clean().sort()
    check(
      'trace files: older than 14 days deleted, the rest (and turns, meetings, look-alikes) kept; none while one is dated after today',
      whileFuture.length === 0 &&
        JSON.stringify(removed) === JSON.stringify([...goes].sort()) &&
        goes.every((n) => !existsSync(log.file(n))) &&
        [...stays, ...others].every((n) => existsSync(log.file(n))) &&
        (!fakeMic || others.includes(TURNS_LOG)) &&
        decoys.every((n) => others.includes(n)),
      { whileFuture, removed, others, left: readdirSync(log.dir) }
    )

    // A broken hand edit is ignored.
    writeFileSync(store.file, '{ "presets": ')
    const noticed = await waitFor(() => controller.trayModel()?.notice ?? null, (n) => n !== null)
    check('broken config edit: ignored, notice in the tray menu', noticed !== null && store.config.activePresetId === 'quick', noticed)
  } catch (e) {
    check('no exceptions', false, String(e instanceof Error ? e.stack : e))
  }

  const failed = steps.filter((s) => !s.ok)
  const report = { finishedAt: new Date().toISOString(), electron: process.versions.electron, steps, turns, logged: loggedTurns() }
  const file = join(app.getPath('userData'), 'e2e-report.json')
  writeFileSync(file, JSON.stringify(report, null, 2))
  console.log(failed.length === 0 ? `E2E OK ${steps.length}/${steps.length}` : `E2E FAIL ${failed.length} of ${steps.length} (report: ${file})`)
  if (failed.length === 0) removeDirAfterExit(app.getPath('userData'))
  app.exit(failed.length === 0 ? 0 : 1)
}
