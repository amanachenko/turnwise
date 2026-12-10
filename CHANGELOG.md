# Changelog

## 1.0.4 – 2026-12-10

- Meetings are noticed again after a Windows update. Since one in December 2026 (Windows 11 build 26300), Windows
  no longer notes in its privacy settings when an app uses the microphone, and that's what Turnwise watched: it
  didn't come on for a meeting at all. Now it also watches the microphone streams themselves, and a meeting app
  recording from a microphone starts a meeting, as before. It costs next to nothing between changes.

## 1.0.3 – 2026-12-09

- Back-to-back meetings in the same app now count as two meetings, each with its own numbers and summary: a Teams
  call, then the next Teams meeting a few seconds later, or one Meet call, then another in the same tab. Before, a
  gap of less than ten seconds made them one meeting. To tell the next meeting from rejoining the same one or
  switching devices, Turnwise reads the meeting app's window titles during a meeting in Teams, Chrome or Edge. They
  stay in memory and are never saved. Zoom's and the other apps' titles don't name the meeting, so for those a short
  gap still stays one meeting.

## 1.0.2 – 2026-12-02

- When the meeting app plays out loud on speakers that aren't Windows' output (say, a headset is still connected
  and is the output, but the call is on the laptop speakers), the microphone picks up the others' voices and they
  counted as yours. Now Turnwise shows "Can't time turns" with what to change: choose those speakers as Windows'
  output, or switch the meeting app to the headset. Timing comes back on its own after the change.
- Your share of the talk is now kept when the others' voices couldn't be counted for only a moment, say while the
  meeting app switched devices at the start. Before, a few seconds of that blanked the share for the whole meeting.

## 1.0.1 – 2026-12-02

- A call in one app straight after a call in another (a Meet call in Chrome, then a Teams call) now counts as two
  meetings, each with its own app, numbers and summary. Before, it was one long meeting named after the first app.
  Timing carries on across the switch.

## 1.0.0 – 2026-12-01

The first public release. Earlier versions were private.

- A thin always-on-top stripe on the edge of your screen fills green, then amber, then red while you talk in an
  online meeting; past the budget it thickens, pulses and shows the overtime.
- It comes on by itself while Teams, Chrome, Edge, Slack or Zoom uses the microphone (Telegram and TeamViewer
  optional), and turns off about ten seconds after the meeting.
- Your voice starts and ends turns: Silero VAD on the microphone, with echo cancellation and an echo guard; the
  speaker sound ends your turn when someone else takes over (optional).
- It uses the microphone the meeting app uses, and says when the meeting app plays somewhere the speaker sound
  can't reach or when the microphone gives no sound.
- Turn budgets: Coach (1:00), Lean (0:50), Presenting (2:00), and your own.
- A tray icon and panel with the running turn and today's numbers (talk time, share of the talk, turns over
  budget), and an optional summary after each meeting.
- The stripe is hidden from screen sharing and screenshots, and clicks go through it.
- A welcome window on first start; Start with Windows only once you say so.
- Works offline and records no sound. Logs of turns and meetings stay on your computer; an optional voice trace
  is kept for 14 days.
- Windows 10 and 11, per-user installer, not code-signed.
