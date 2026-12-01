# Porting notes (macOS, Linux)

What a Turnwise build for another platform would need: where the Windows-only parts sit and what each
platform offers in their place. Nothing here has been tried on a Mac or on Linux.

## 1. Status

Turnwise runs on Windows 10/11 only. Off Windows today:

- `npm run dev` starts: `scripts/build-helper.mts` skips the Windows helper.
- Start timing (the tray menu, Settings) works by hand.
- Nothing arms by itself. There's no mic watcher, so Settings → Meetings says "only the Windows version can see
  which apps use the microphone".
- `npm run e2e` and `npm run perf` are Windows-only harnesses (consent-store keys, PowerShell).

## 2. What's portable

- `src/core/`: the turn machine, zones, escalation, meetings, the voice mixer and echo guard, the trace, today's
  numbers, panel and tray-icon logic, platform wording. Pure TypeScript with unit tests and no Electron imports.
- The renderers: stripe, panel, Settings, and the hidden audio page.
- Voice detection: Silero VAD on onnxruntime-web (WASM).
- Config and logs under `app.getPath('userData')`.
- Autostart through `app.setLoginItemSettings` (`src/main/autostart.ts`).

## 3. The seams

| Seam | Where | Windows today | Another platform |
|---|---|---|---|
| Which apps use the mic | `core/mic-watcher.ts` (`MicWatcher`), `main/meeting-detector.ts` (`createMicWatcher`) | `main/mic-watch-windows.ts`: the privacy consent store, watched by `src/helper/mic-watch.cs` | A watcher that reports the apps using an input device as keys, plus rules for those keys in `core/meeting-apps.ts` (`APP_RULES`), and `isSelf` for our own process. Until then `NoMicWatcher` (no apps). |
| Speaker loopback | `main/loopback.ts`, `openLoopback` in `renderer/audio/capture.ts` | `getDisplayMedia` with `audio: 'loopback'` | Same call; Electron does the platform part. A loopback that keeps ending right after it opens is retried after 2, 5 and 15 s, then dropped, and timing goes on with the mic alone (`core/loopback-retry.ts`). |
| Echo guard | `guardMethod` in `core/voice-mixer.ts`, `openMic` in `renderer/audio/capture.ts` | The mic reports `echoCancellation: 'all'` (system-wide echo cancellation) | Without `'all'`, the guard falls back to the loopback gate; without a loopback too, to none. |
| The stripe window | `main/overlay-window.ts` | `type: 'toolbar'`, `setAlwaysOnTop(true, 'screen-saver')`, click-through, `setContentProtection` | Platform window options (below). |
| The tray panel's place | `panelPosition` in `core/panel.ts`, `main/panel-window.ts` | Against the taskbar, centred on the icon | `panelPosition` already handles a bar on any edge, so a menu bar at the top should work as is. |
| System words | `core/platform-words.ts` | "Start with Windows", the communications device, Task Manager | macOS and Linux strings are there already. |
| Packaging | `scripts/build-helper.mts`, `electron-builder.yml`, `build/installer.nsh` | NSIS, per-user, unsigned; the helper as `resources\mic-watch.exe` | A platform section in `electron-builder.yml` (below). |

## 4. macOS, area by area

**Meeting detection.** Core Audio process objects (macOS 14+) say which processes are using audio input:
`kAudioHardwarePropertyProcessObjectList`, then per process `kAudioProcessPropertyIsRunningInput`, its PID and its
bundle ID (`kAudioProcessPropertyPID`, `kAudioProcessPropertyBundleID`). Property listeners for
`IsRunningInput` are reported unreliable, so poll it (the Windows fallback polls every 5 s, in `main/mic-watch-windows.ts`). That needs a small native helper (Swift) or a Node addon, which would play the part `mic-watch.cs` plays
on Windows. Browsers and Electron apps capture from helper processes, so map a helper back to its app (by bundle
ID prefix or parent PID). Likely bundle IDs, to check on a Mac:

| App | Bundle ID |
|---|---|
| Zoom | `us.zoom.xos` |
| Teams (new) | `com.microsoft.teams2` |
| Slack | `com.tinyspeck.slackmacgap` |
| Chrome | `com.google.Chrome` (helpers `com.google.Chrome.helper…`) |
| Edge | `com.microsoft.edgemac` (helpers `com.microsoft.edgemac.helper…`) |
| Telegram | `ru.keepcoder.Telegram` (App Store), `org.telegram.desktop` |
| TeamViewer | `com.teamviewer.TeamViewer` |

**Loopback.** Electron 39+ captures system audio through Core Audio taps on macOS 14.2+. The app needs
`NSAudioCaptureUsageDescription` in Info.plist. If the user denies "System Audio Recording", the track opens and
then ends without an error; the retry guard above stops that from resetting timing every few seconds. The
`desktopCapturer.getSources({ types: ['screen'] })` call in `main/loopback.ts` may add a Screen Recording prompt.

**Echo cancellation.** Chrome has native echo cancellation on macOS, but nothing shows that `echoCancellation:
'all'` (cancel everything the system plays) exists there. Expect the loopback gate fallback, which drops more of
your own speech while others talk (see the echo guard in [`DESIGN.md`](../DESIGN.md)).

**Screen-share exclusion.** `setContentProtection(true)` sets the window's sharing type to none. From macOS 15.4,
ScreenCaptureKit captures (Zoom, Teams, QuickTime and others) include such windows anyway, and Apple has no public
fix. The stripe would show in shares.

**The stripe window.** Probably `type: 'panel'`, `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })`
to show on every Space and over full-screen apps, and `setAlwaysOnTop(true, 'screen-saver')`. On a laptop with
a notch, the top edge (the fallback when only the laptop screen is connected) sits under the menu bar and the
notch: use the bottom edge there, or keep clear of the notch.

**The tray.** The menu bar is at the top. Menu bar icons are template images (black with alpha, with an @2x
version for Retina) that macOS tints for light and dark; the bubble icon is drawn in code (`main/tray-icon.ts`),
so it needs a template variant. Clicks behave differently from Windows: once `tray.setContextMenu` is set, a
plain click opens the menu too. So don't set it: open the panel on `click`, and call `tray.popUpContextMenu` on
`right-click` (`main/tray.ts` sets it today). No Dock icon: `LSUIElement` in Info.plist or `app.dock.hide()`.

**Packaging.** A sketch of the `mac:` section for `electron-builder.yml`:

```yaml
mac:
  target: dmg
  category: public.app-category.productivity
  icon: build/icon.icns
  extendInfo:
    LSUIElement: true
    NSMicrophoneUsageDescription: Turnwise uses the microphone to time your turns. Nothing is recorded.
    NSAudioCaptureUsageDescription: Turnwise uses the sound your speakers play to end your turn when someone else talks. Nothing is recorded.
```

- Gatekeeper on Sequoia: an unsigned app no longer opens from Control-click → Open; the user goes to System
  Settings → Privacy & Security → Open Anyway.
- With ad-hoc signing, the app's identity changes with every build, so macOS may ask for the microphone and
  audio permissions again after each update.
- Signing with a Developer ID and notarization need the Apple Developer Program (paid, yearly).
- A dmg can only be built on macOS. A macOS CI job (`npm ci`, typecheck, tests, smoke, `electron-builder --mac`)
  would be the first step of a port.

## 5. Linux (short)

- Meeting detection: PipeWire and PulseAudio list recording streams with the app's name and binary
  (`pactl list source-outputs`, or `pw-dump`), so a watcher can poll or subscribe (`pactl subscribe`).
- Loopback: the output's monitor source gives what the speakers play, without a special permission.
- Tray: depends on the desktop. GNOME needs the AppIndicator extension; click handling differs between
  desktops.
- Wayland limits always-on-top, positioning and click-through windows; under X11 (or XWayland) they work.

## 6. A ~20-minute Mac session

Against the unported app, on macOS 14.2 or later, with a meeting app installed:

1. `npm install`, `npm run dev`: does it start? Any errors in the terminal?
2. The tray icon: does it show and look right in the light and dark menu bar? Does a click open the panel just
   under the icon? Does a right-click open the menu?
3. Timing on (Start timing in the menu): which permission prompts appear (Microphone, System Audio Recording, Screen
   Recording)? Does the loopback open, end or stay on? Settings → Timing shows both meters and any warning.
4. Settings → Timing: which echo guard is in effect? The status line ends in "echo guard: echo cancellation"
   only if the mic reported `echoCancellation: 'all'`; "the gate" means the fallback.
5. The stripe: does it show over a full-screen app and on other Spaces? Where does it sit with only the laptop
   screen (notch)?
6. Start a Zoom or Teams screen share: does the stripe show in it?

## 7. Sources

- [Electron: desktopCapturer (macOS loopback, Core Audio taps, `NSAudioCaptureUsageDescription`, content protection)](https://www.electronjs.org/docs/latest/api/desktop-capturer)
- [Apple: kAudioProcessPropertyIsRunningInput](https://developer.apple.com/documentation/coreaudio/kaudioprocesspropertyisrunninginput)
- [Apple forums: PID on Core Audio process objects](https://developer.apple.com/forums/thread/798884)
- [Apple forums: listeners for IsRunningInput/Output](https://developer.apple.com/forums/thread/770348)
- [Apple forums: sharingType none still captured by ScreenCaptureKit on 15.4+](https://developer.apple.com/forums/thread/792152)
- [How apps hide windows from screen capture and what broke in macOS 15](https://www.producthunt.com/p/jobpath/how-apps-hide-windows-from-screen-capture-and-what-broke-in-macos-15)
- [MacRumors: Sequoia makes it harder to override Gatekeeper](https://www.macrumors.com/2024/08/06/macos-sequoia-gatekeeper-security-change/)
- [Chrome: macOS native echo cancellation](https://developer.chrome.com/blog/macos-native-echo-cancellation)
- [Recall.ai: desktop recording APIs compared](https://docs.recall.ai/docs/desktop-recording-sdk-vs-native-and-cross-platform-apis)
