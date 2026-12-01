// The welcome window (from 0.4.2): shown at start until it is answered, to fresh installs and to configs from before
// it alike. It says what Turnwise does and what it uses, and asks two things: Start with Windows, and the speaker
// sound. Closing it without answering saves nothing, so it comes back at the next start. Pure.

import type { Config } from './config-schema'
import { APP_LABEL, MEETING_APPS } from './meeting-apps'

export interface WelcomeChoices {
  autostart: boolean
  speakerSound: boolean
}

/** What the welcome page shows (main → page). */
export interface WelcomeInfo {
  /** When timing comes on by itself: the meeting apps chosen in Settings. */
  apps: string
  /** "Start with Windows" (core/platform-words.ts). */
  autostartLabel: string
  /** The boxes as they start. */
  choices: WelcomeChoices
}

/** Whether the welcome window shows at start. */
export const welcomeDue = (c: Config): boolean => !c.welcomeDone

/**
 * The boxes as the window opens: the current settings, except that Start with Windows is ticked while it hasn't
 * been chosen yet (a fresh install), since that is the usual way to run Turnwise.
 */
export function welcomeChoices(c: Config): WelcomeChoices {
  return { autostart: c.autostart ?? true, speakerSound: c.audio.speakerSound }
}

/** The answer: both choices, and the window doesn't show again. */
export function answerWelcome(draft: Config, choices: WelcomeChoices): void {
  draft.autostart = choices.autostart
  draft.audio.speakerSound = choices.speakerSound
  draft.welcomeDone = true
}

/**
 * What Start with Windows should be: on or off as chosen, or null to leave Windows' entry as it is while nothing has
 * been chosen. Until 0.4.1 the app turned itself on at first start; now a fresh install registers only once the user
 * says so, and a config that has it on (or off) keeps that.
 */
export const autostartEntry = (c: Config): boolean | null => c.autostart

/** "Teams", "Teams or Zoom", "Teams, Chrome, Edge, Slack or Zoom"; null for none. */
export function listOr(items: readonly string[]): string | null {
  if (items.length === 0) return null
  if (items.length === 1) return items[0]!
  return `${items.slice(0, -1).join(', ')} or ${items.at(-1)!}`
}

/** The welcome window's "when it comes on" line, from the meeting apps chosen in Settings. */
export function welcomeAppsLine(c: Config): string {
  const apps = listOr(MEETING_APPS.filter((a) => c.audio.listenToApps[a]).map((a) => APP_LABEL[a]))
  return apps
    ? `By itself while ${apps} uses your microphone, and it stops after the meeting. You can change the apps in Settings.`
    : 'No meeting apps are chosen yet: pick them in Settings, or start timing from the tray menu.'
}
