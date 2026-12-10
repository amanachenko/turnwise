# How Turnwise works

Turnwise is an Electron app written in TypeScript, built with electron-vite, tested with Vitest and packaged with
electron-builder (an NSIS installer). This note is for curious readers and contributors: what runs where, how a
turn is detected, and why some choices were made. The code comments go into more detail.

## Layout

```
src/core/       pure logic, no Electron imports, unit-tested: the turn machine, zones and escalation, budgets,
                meetings and meeting apps, the voice mixer and echo guard, silence skip, display placement,
                the tray icon and panel contents, today's numbers, the config schema (zod)
src/main/       the main process: app start, windows, tray, audio engine, meeting detection, config store,
                logs, autostart, the permission guard; the e2e and perf harnesses (developer builds only)
src/preload/    one small preload per page, each exposing only that page's part of window.tt
src/renderer/   the pages: overlay (the stripe), panel (the tray panel), settings, welcome, audio (hidden)
src/helper/     mic-watch.cs, a small Windows helper for meeting detection
scripts/        build steps: the helper, the installer, the icons, the test recording
```

## Processes and windows

- **Main** runs the app: the tray icon and its menu, the turn machine, meeting detection, the config and the logs.
  `src/main/controller.ts` ties them together.
- **The stripe** (`overlay`) is a frameless, transparent, always-on-top window along one edge of a display. It
  can't take focus, clicks go through it, it has no taskbar button, and by default it's excluded from screen
  capture (`setContentProtection`). Main sends it a small state (zones, fill, thickness, pill) only when something
  changes, about 10 times a second while the bar fills and 20 while it pulses, and it's drawn in software, which
  costs less than Chromium's GPU process for a few thin bars.
- **Placement** (`core/display-rule.ts`): with one display, its top edge (on a laptop, next to the webcam);
  otherwise the bottom edge of the largest external display. A manual choice in Settings is remembered per display
  arrangement.
- **The tray panel** is a small frameless window by the tray, like Windows' own flyouts. It's created once and kept
  ready, so a click shows it at once.
- **Settings** and **the welcome window** are ordinary windows.
- **The audio page** is a hidden window that exists only while timing. It opens the microphone and the speaker
  loopback, runs voice detection and sends the results to main. When timing stops, the window closes and the
  microphone is released.

## The audio path

1. **The microphone** opens with system-wide echo cancellation (`echoCancellation: 'all'`), so what the speakers
   play is mostly removed and your own voice stays during double talk. By default it's the microphone the meeting
   app is using (see below), else Windows' default communications device.
2. **The speaker loopback** (what the speakers play) comes from `getDisplayMedia` with `audio: 'loopback'`. Main
   answers that request only for the audio page (`src/main/loopback.ts`); the video track the API requires is
   stopped at once. A loopback that keeps ending right after it opens is retried after 2, 5 and 15 s and then
   dropped, and timing goes on with the microphone alone (`core/loopback-retry.ts`). The speaker sound can be
   switched off in Settings; then the loopback is never requested.
3. Both streams go into **one 16 kHz AudioContext** with no output device, rendering a quarter second at a time
   (cheaper than the default 10 ms), and an **AudioWorklet** cuts them into matching 512-sample frames (32 ms).
4. **Voice detection** is [Silero VAD](https://github.com/snakers4/silero-vad) (the 16 kHz ONNX model) on
   onnxruntime-web's WebAssembly build, one thread, both streams in one call. Each frame becomes a speech
   probability and a level, and the audio is dropped.
5. **Silence skip** (`core/silence-skip.ts`): once a stream has stayed below −60 dBFS for a moment and the model
   last called it silence, its frames skip the model and count as silence. In a meeting one stream or the other is
   quiet most of the time, so this saves a good share of the model's work.
6. The page sends main a burst of results about four times a second. **The voice mixer** (`core/voice-mixer.ts`)
   lines the two streams up on their shared clock and applies the **echo guard**:
   - `aec`: echo cancellation leaves only a faint rest of the far end, which voice detection may still call speech.
     So while others talk (or just did), microphone speech counts only if it's loud enough (`audio.echoBelowDb`,
     −40 dBFS by default).
   - `gate`, the fallback without system-wide echo cancellation: microphone speech doesn't count while others talk.
     It removes the echo, but also most of your speech when you talk over each other.
   - `none`: for headsets, or without a loopback.
7. Main also watches the microphone's level: a microphone that gives no sound for 90 s gets a warning in the tray
   (`MicSilence` in `core/meeting-devices.ts`).

Timing with the speaker sound costs roughly a tenth of one CPU core on a laptop, about a third of it Chromium's
echo cancellation and capture. `npm run perf` measures it.

## Turns

`core/turn-machine.ts` turns the mixer's speech flags into turns. It's pure: it never reads a clock.

```
idle → pending → talking ⇄ grace → holding → draining → idle
```

- **pending:** speech heard, but less than 0.7 s of it, or none of it confident yet (a frame at 0.98 or more).
  Echo and room noise rarely reach that; a real voice does in its first words. Once there's enough, the turn starts,
  backdated to where that speech began. Too little, and nothing is logged.
- **talking / grace:** gaps under 0.3 s are dips between words. A pause up to 2.5 s keeps the turn going, and the
  bar keeps moving.
- The turn **ends** after 2.5 s of silence, or after 1.5 s of someone else talking while you're silent. Others
  talking while you keep going doesn't end your turn.
- **holding / draining:** the bar shows the turn's length for 3 s, then empties over 1 s.

A **budget** is three zones in seconds (green, amber, red; Coach is 20/20/20). Past the whole budget the stripe
escalates (`core/escalation.ts`): with the default, it grows 4 px every 10 s over (up to 24 px) and pulses,
speeding up from once to twice a second, and a pill shows the overtime.

## Meetings

- **Which apps use the microphone:** Windows' privacy consent store
  (`HKCU\...\CapabilityAccessManager\ConsentStore\microphone`) lists every app that has used the microphone and
  whether it's using it now. `src/helper/mic-watch.cs` waits on registry change notifications and reports each
  change, so it costs nothing in between. It's built by `scripts/build-helper.mts` with the C# compiler that ships
  with Windows (.NET Framework), and runs only while Turnwise runs. If it can't start, Turnwise reads the registry
  every 5 s instead. After a Windows update (build 26300, December 2026) the consent store stopped noting
  microphone use, so the helper also reports Windows' audio sessions all along (see the meeting app's devices
  below), and a meeting app with a microphone stream running counts as using the microphone too.
- **Arming** (`core/meetings.ts`): while an app ticked in Settings uses the microphone, a meeting is on: Turnwise
  times turns and the stripe shows. It ends 10 s after the last such app lets go, since apps often drop the
  microphone for a moment. Turnwise's own entry is skipped. Each app is recognised by its consent-store key
  (`core/meeting-apps.ts`). If another meeting app has the microphone by then, that's the next meeting.
- **Back-to-back meetings in the same app** (`core/meeting-titles.ts`): a short gap looks the same whether it was
  the next meeting, a rejoin or a device switch. During a meeting in Teams, Chrome or Edge the helper reports that
  app's window titles every second, and they tell: Teams opens a window named after each meeting, and a Meet tab is
  titled with the meeting's name. If a name shown just before the gap doesn't come back within 5 s of the app taking
  the microphone back, and another one shows, the meeting ends where the app let go and the next one starts where
  it took the microphone back. Otherwise, or for apps whose titles don't name meetings (Zoom, Slack), it stays one
  meeting. The titles stay in memory and are never written anywhere.
- **The meeting app's devices** (`core/meeting-devices.ts`): the helper also reports Windows' audio sessions, that
  is, which app has a stream on which microphone or output, reading them again when Windows reports a change. So
  Turnwise opens the microphone the meeting app actually uses, and it says so when the meeting app plays on a
  device other than the default output,
  the only one the loopback can record. If that other device plays out loud (speakers or a display, by Windows'
  form factor, and not part of the same headset as the meeting app's microphone), the microphone picks up the
  others' voices and neither the loopback nor the echo cancellation can take them out, since both work on the
  default output. Turnwise then doesn't time turns, and says which output to choose.

## Settings, logs and data

- **Config:** `%APPDATA%\Turnwise\config.json`, checked against a zod schema (`core/config-schema.ts`). Invalid
  fields fall back to their defaults and the original is kept as `config.json.bak`. Hand edits are picked up while
  the app runs.
- **Logs** in `%APPDATA%\Turnwise\logs`: `turns.jsonl` (one line per turn: times, length, pauses, the zone it
  reached, how it ended, the budget) and `meetings.jsonl` (one line per meeting: app, times, turns, talk time, your
  share of the voices, Turnwise's CPU use). The optional voice trace, `trace-YYYY-MM-DD.jsonl`, has the detection
  results and levels ten times a second, and each day's file is deleted after 14 days. None of them holds audio.
- **Start with Windows** uses the per-user Run key, and only once the user has said so in the welcome window or in
  Settings. The uninstaller removes it.

## Security

The pages are the app's own and nothing is loaded from the network, so these are a second line of defence: if a
page ever misbehaved, it couldn't reach for more.

- Every page runs sandboxed with context isolation, and gets its own preload with only its own functions. The
  main-process handlers check which window is asking.
- Pages are served from a custom `app://` scheme, not `file://`, under a strict Content-Security-Policy.
- **Permissions** (`src/main/guard.ts`): only the hidden audio page may open the microphone (audio only) and the
  speaker loopback. Every other permission is refused for every page. No window can navigate away, open another
  window or embed a webview; Settings opens web links in the browser.
- **Electron fuses** in the installed app: it can't run as plain Node.js (`ELECTRON_RUN_AS_NODE`), take
  `NODE_OPTIONS` or a debugger (`--inspect`), or load anything but its own `app.asar`, whose integrity it checks.
- **No test code in the installer:** `npm run dist` builds without the e2e and perf harnesses (`__TT_HARNESS__`),
  checks the build for leftovers, and smoke-tests the packaged app.

## Testing and the build

- **Unit tests** (`npm test`) cover `src/core` and the pure parts of main and the audio page, including Silero on
  a recorded sentence.
- **End to end** (`npm run e2e`) drives the real app in a throwaway profile, without showing windows or taking
  focus. Its microphone is Chromium's fake device playing `test/fixtures/tts-speech-16k.wav`, which
  `npm run fixture` makes with Windows' speech synthesizer. Meetings are played with made-up consent-store
  entries. It checks the stripe, the tray and panel, voice turns, meetings, Settings, the welcome window, the
  lockdown and the logs.
- **Performance** (`npm run perf`) measures CPU and memory per process in each state: idle, a turn, over budget,
  timing.
- **Smoke** (`npm run smoke`, and on the packaged app during `npm run dist`) loads every page in a hidden window.
- **The installer** is built in a staging folder under `%TEMP%`, because an editor watching the project can lock
  `.asar` files. It's per-user, needs no admin rights, and isn't code-signed.

Other platforms: [`docs/porting.md`](docs/porting.md).
