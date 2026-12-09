# Turnwise

A visual cue of how long you've been talking in an online meeting.

## Why

Meetings go better when turns are short, and it's hard to notice your own turn running long while you're in it.
Turnwise shows it to you: while you talk, a thin stripe at the edge of your screen fills green, then amber, then
red. Only you see it, and it's a quiet nudge to wrap up and let others in. I built it for myself and share it as it
is.

<img src="docs/images/hero.png" alt="A video meeting on a desktop. Along the top edge of the screen runs the stripe: its green third is full and its amber third half full." width="800">

<sub>The stripe is drawn thicker here than it is on screen.</sub>

## What it does

- **It comes on by itself.** While Teams, Chrome, Edge, Slack or Zoom uses your microphone, Turnwise times your
  turns and the stripe shows. About ten seconds after the meeting app lets go of the microphone, it stops and the
  stripe hides.
- **Your voice starts and ends turns.** A turn starts once you've spoken for a moment, and ends after a pause of a
  couple of seconds or when someone else takes over. There are no buttons to press.
- **Turn budgets.** With the default budget, Coach, the first 20 seconds are green, the next 20 amber and the last
  20 red. Past the budget the stripe thickens, pulses and shows how far over you are. Lean (0:50) and Presenting
  (2:00) are built in, and you can add your own.

  <img src="docs/images/stripe-states.png" alt="The stripe at 0:09 (part of green filled), at 0:31 (green full, amber half) and at 1:12 (all three zones full, thicker, with a +0:12 badge below)." width="600">

- **The tray panel.** Click the speech-bubble icon by the clock for what Turnwise is doing, the current turn, the
  budgets, and today's numbers: how long you talked, your share of the talk and turns over budget. Right-click it
  for the menu: skip the rest of a meeting, start or stop timing by hand, the budgets, Settings and Quit.

  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/panel-dark.png">
    <img src="docs/images/panel.png" alt="The tray panel: On · Teams · 18 min, a turn at 0:31 in amber, the budgets Coach, Lean and Presenting, and today: 15 min talking, 27 % of the talk, 1 turn over budget." width="340">
  </picture>

- **A summary after each meeting,** if you switch it on: "Teams meeting · 30 min. You talked 25 % · 12 turns, 2
  over budget".
- **It stays out of your screen shares.** The stripe is hidden from screen sharing and screenshots (you can turn
  that off), and clicks go through it.
- **Light or dark.** The tray panel, Settings and the welcome window follow Windows' light or dark mode (Settings →
  Personalization → Colors).

## Install

Turnwise runs on Windows 10 and 11. It works offline, records no sound (see [Privacy](#privacy)), and is free and
open source under the MIT licence.

1. Download `Turnwise-Setup-<version>.exe` from [Releases](https://github.com/amanachenko/turnwise/releases/latest).
2. Run it. It installs for your Windows user only, with no admin rights, and starts Turnwise.
3. Windows will most likely warn you first. Turnwise isn't code-signed (signing costs money every year, and this is
   a free hobby project), so SmartScreen says **"Windows protected your PC"**. Click **More info**, then **Run
   anyway**. Your browser may also say the file isn't commonly downloaded; choose to keep it.
   - On a PC with **Smart App Control** turned on, Windows blocks unsigned apps outright, with no way around it, so
     Turnwise won't run there.
4. To uninstall, use Settings → Apps → Installed apps. Your settings and logs stay in `%APPDATA%\Turnwise` until
   you delete that folder.

## First start

A welcome window says what Turnwise does and what it uses, and asks two things: whether to start with Windows, and
whether to use the speaker sound (more on that below). Both are ticked, and both are in Settings later. Turnwise
doesn't add itself to Windows' startup apps until you say so.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/welcome-dark.png">
  <img src="docs/images/welcome.png" alt="The welcome window: what Turnwise does, when it comes on, what it uses, where to find it, and two ticked boxes, Start with Windows and Use speaker sound to tell when others talk." width="440">
</picture>

After that it lives in the notification area by the clock. Windows 11 may tuck new icons behind the ^ arrow; drag
it out to keep it in view.

## Privacy

- **Nothing leaves your computer.** Turnwise has no account, no telemetry and no update checks, and never
  connects to the internet.
- **What it uses:** your microphone, to tell when you're talking, and the sound your speakers play, to tell when
  others are. Both are checked moment by moment on your computer, as "speech or not" and a loudness level, and
  thrown away. No sound is ever recorded or stored, and voices are never recognised.
- **Window titles, during a meeting in Teams, Chrome or Edge:** Turnwise reads that app's window titles, to tell
  back-to-back meetings apart (another meeting's name after a short gap means the next meeting). They stay in
  memory and are never saved.
- **The speaker sound is optional.** Settings → Timing → "Use speaker sound to tell when others talk". With it off,
  your turn ends only once you go quiet, and your share of the talk isn't counted.
- **What it keeps,** in `%APPDATA%\Turnwise`:
  - `config.json`, your settings;
  - `logs\turns.jsonl`, one line per turn: when it started, how long it ran, how it ended;
  - `logs\meetings.jsonl`, one line per meeting: the app, when, how many turns, your share of the talk, and
    Turnwise's own CPU use.
- **An optional voice trace** (Settings → General, off by default) writes what voice detection found ten times a
  second while timing, for tuning. It holds numbers, never audio, and each day's file is deleted after 14 days.

## Settings

Open Settings from the cog in the tray panel, Settings… in the right-click menu, or by starting Turnwise again.

- **Turn budgets:** the seconds in each zone, your own budgets, and a preview of the stripe.
- **Timing:** start or stop timing by hand, which meeting apps turn it on, the microphone (by default the one the
  meeting app uses), the speaker sound, and the sensitivity, with live meters.
- **Stripe:** which display, how thick, how strongly it escalates past the budget, and whether screen sharing hides
  it.
- **General:** Start with Windows, the meeting summary, the log folder and the voice trace.

Everything is also in `config.json`, and hand edits apply when you save the file. For example,
`"tray": {"icon": "ring"}` swaps the speech bubble in the tray for a ring.

## Requirements and limits

- Windows 10 or 11, 64-bit. English only.
- Not code-signed: see [Install](#install).
- It recognises Teams, Chrome, Edge, Slack and Zoom, plus Telegram and TeamViewer (off by default). Other apps,
  such as Firefox, Webex or Discord, aren't recognised yet; start timing from the tray menu for those. Adding one is
  a small change in `src/core/meeting-apps.ts`, and issues and pull requests are welcome.
- With speakers rather than a headset, Windows' echo cancellation keeps the meeting's sound from counting as you.
  If it still does, a headset helps. This works only when the meeting plays on Windows' output (the speaker icon
  on the taskbar). If the meeting app plays out loud somewhere else, Turnwise shows "Can't time turns" and says
  what to change.
- macOS and Linux aren't supported. [`docs/porting.md`](docs/porting.md) lists what a port would need.

## Support

Best effort, through [GitHub Issues](https://github.com/amanachenko/turnwise/issues). Turnwise is a personal project
shared as it is, so there are no promises about fixes or timelines.

## Building from source

You need Windows 10 or 11 and Node.js 24 or later (tested with 26). The meeting-detection helper is built with the
C# compiler that comes with Windows (.NET Framework 4), so no SDK is needed.

```sh
npm ci
npm run dev        # run the app with hot reload
npm test           # unit tests
npm run typecheck
npm run smoke      # load each page in a hidden window, report, quit
npm run e2e        # drive the real app in a throwaway profile: stripe, tray, panel, voice turns, meetings, settings, logs (~3 min)
npm run perf       # CPU and memory per process: idle, a turn, over budget, timing (~2 min)
npm run dist       # build the installer into release/, then smoke-test the packaged app
npm run icons      # redraw build/icon.ico and build/icon.png from src/main/app-icon.ts
```

The voice tests and `npm run e2e` play a speech recording, `test/fixtures/tts-speech-16k.wav`. It isn't in the
repository: `npm run fixture` (run by `npm test`, `e2e` and `perf`) makes it with Windows' built-in speech
synthesizer, writing straight to the file. The tests' timings expect the default English voice.

`npm run e2e` uses its own profile, so it can run next to an installed copy of the app. Its microphone is
Chromium's fake device playing that recording; `TT_E2E_REAL_AUDIO=1` uses the real devices and skips the voice-turn
checks. `npm run perf` uses the real microphone and speakers unless `TT_PERF_FAKE_AUDIO=1`. Neither keeps any audio.
`npm run dist` builds without the test harnesses and stops if any of their code is left in.

How it works, from the audio path to the security model: [`DESIGN.md`](DESIGN.md). What changed:
[`CHANGELOG.md`](CHANGELOG.md).

## Licence and credits

Turnwise is MIT-licensed; see [`LICENSE`](LICENSE). It is built on [Electron](https://www.electronjs.org/), detects
speech with [Silero VAD](https://github.com/snakers4/silero-vad) running on
[ONNX Runtime Web](https://onnxruntime.ai/), and checks its settings with [Zod](https://zod.dev/). Their licences
are in [`THIRD-PARTY-NOTICES.txt`](THIRD-PARTY-NOTICES.txt), which the installer also puts next to Turnwise.exe.
