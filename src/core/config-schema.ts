// %APPDATA%\Turnwise\config.json. parseConfig never fails: a bad field falls back to its default (a bad
// preset is dropped) and the rest of the file is kept, so a hand edit can't wipe the whole configuration.
// Unknown keys are dropped quietly: that's how the `mode` of configs before 0.3.2 and the `hotkey` of configs
// before 0.3.4 go away.

import { z } from 'zod'
import type { EscalationIntensity } from './escalation'
import type { MeetingApp } from './meeting-apps'
import { builtinPresets, DEFAULT_PRESET_ID, MAX_PRESETS, type Preset } from './presets'
import { DEFAULT_TURN_RULES, type TurnRules } from './turn-machine'
import { DEFAULT_SILENCE_BELOW_DB } from './silence-skip'
import { TRAY_ICON_STYLES, type TrayIconStyle } from './tray-look'
import { DEFAULT_ECHO_BELOW_DB, ECHO_GUARDS, type EchoGuard } from './voice-mixer'

export const CONFIG_VERSION = 2

const zoneSeconds = z.number().min(0).max(600)

export const ZonesSchema = z
  .object({ green: zoneSeconds, amber: zoneSeconds, red: zoneSeconds })
  .refine((d) => d.green + d.amber + d.red > 0, 'The zones must add up to more than 0 seconds')

export const PresetSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
  name: z.string().trim().min(1).max(40),
  zones: ZonesSchema
})

const seconds = (key: keyof TurnRules, min: number, max: number) =>
  z.number().min(min).max(max).default(DEFAULT_TURN_RULES[key])

export const TurnRulesSchema = z
  .object({
    startAfterS: seconds('startAfterS', 0.1, 5),
    startConfidence: z.number().min(0).max(1).default(DEFAULT_TURN_RULES.startConfidence),
    gapS: seconds('gapS', 0, 2),
    resumeS: seconds('resumeS', 0, 2),
    maxPauseS: seconds('maxPauseS', 0.5, 30),
    takeoverS: seconds('takeoverS', 0.3, 30),
    holdS: seconds('holdS', 0, 30),
    drainS: seconds('drainS', 0, 10),
    shortTurnS: seconds('shortTurnS', 0, 120)
  })
  .refine((r) => r.gapS < r.maxPauseS, { message: 'gapS must be shorter than maxPauseS', path: ['gapS'] })

export const PlacementOverrideSchema = z.object({
  index: z.number().int().min(0).max(15),
  edge: z.enum(['top', 'bottom'])
})

const on = (value: boolean) => z.boolean().default(value)

/** Apps whose mic use arms listening. Browsers count because Meet and Teams on the web run there. */
const ListenToAppsSchema = z.object({
  teams: on(true),
  chrome: on(true),
  edge: on(true),
  slack: on(true),
  zoom: on(true),
  telegram: on(false),
  teamviewer: on(false)
} satisfies Record<MeetingApp, z.ZodType>)

export const ConfigSchema = z.object({
  version: z.literal(CONFIG_VERSION).default(CONFIG_VERSION),
  presets: z
    .array(PresetSchema)
    .min(1)
    .max(MAX_PRESETS)
    .superRefine((ps, ctx) => {
      const seen = new Set<string>()
      ps.forEach((p, i) => {
        if (seen.has(p.id)) ctx.addIssue({ code: 'custom', message: 'Duplicate preset id', path: [i, 'id'] })
        seen.add(p.id)
      })
    })
    .default(builtinPresets),
  activePresetId: z.string().default(DEFAULT_PRESET_ID),
  rules: TurnRulesSchema.prefault({}),
  stripe: z
    .object({
      thicknessPx: z.number().int().min(2).max(24).default(6),
      escalation: z.enum(['off', 'gentle', 'strong']).default('strong'),
      /** Hide the stripe from screen sharing and screenshots. */
      excludeFromCapture: on(true)
    })
    .prefault({}),
  placement: z
    .object({ overrides: z.record(z.string(), PlacementOverrideSchema).default({}) })
    .prefault({}),
  audio: z
    .object({
      /** 'meeting': the mic the meeting app records from, else Windows' default communications device (from 0.4.3;
       *  elsewhere the default device: core/platform-words.ts). 'communications', 'default' or a device id: that
       *  one. Until 0.4.2 the default was 'communications' (config version 1, migrated in parseConfig). */
      micDeviceId: z.string().min(1).default('meeting'),
      /** VAD speech probability threshold (sensitivity). */
      vadThreshold: z.number().min(0.1).max(0.95).default(0.5),
      /** 'auto': system-wide echo cancellation, the loopback gate if that's unavailable; 'gate': always the
       *  gate; 'off': neither (headsets). Early configs stored a boolean. */
      echoGuard: z.preprocess((v) => (v === true ? 'auto' : v === false ? 'off' : v), z.enum(ECHO_GUARDS).default('auto')),
      /** With echo cancellation: while the other side talks, mic speech quieter than this (dBFS) is taken for
       *  echo (core/voice-mixer.ts). -100 turns it off. */
      echoBelowDb: z.number().min(-100).max(0).default(DEFAULT_ECHO_BELOW_DB),
      /** Silent stretches below this (dBFS) skip voice detection to save CPU (core/silence-skip.ts). -100 turns it
       *  off. */
      silenceBelowDb: z.number().min(-100).max(0).default(DEFAULT_SILENCE_BELOW_DB),
      /** What the speakers play (the loopback) tells when others talk: a turn ends when someone takes over, the
       *  share of the talk is counted, and the gate echo guard works. Off: the microphone alone (from 0.4.2). */
      speakerSound: on(true),
      listenToApps: ListenToAppsSchema.prefault({})
    })
    .prefault({}),
  /** Start with Windows. null until the user has chosen (the welcome window or Settings): Turnwise doesn't register
   *  itself before that. Until 0.4.1 it defaulted to true and turned itself on at first start. */
  autostart: z.boolean().nullable().default(null),
  /** The welcome window was answered (from 0.4.2); until then it shows at each start (core/welcome.ts). */
  welcomeDone: on(false),
  logging: z.object({ trace: on(false) }).prefault({}),
  /** A summary notification after each meeting (from 0.3.7; opt-in). */
  notify: z.object({ meetingSummary: on(false) }).prefault({}),
  tray: z
    .object({
      /** The tray icon: 'bubble' (from 0.3.6), or 'ring', the runner-up. No Settings UI. */
      icon: z.enum(TRAY_ICON_STYLES).default('bubble')
    })
    .prefault({})
})

export type Config = z.infer<typeof ConfigSchema>

// Compile-time checks that the schema and the core types agree (both directions for the enums).
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
const _checks: [
  Same<Config['stripe']['escalation'], EscalationIntensity>,
  Same<keyof Config['audio']['listenToApps'], MeetingApp>,
  Same<Config['rules'], TurnRules>,
  Same<Config['presets'][number], Preset>,
  Same<Config['audio']['echoGuard'], EchoGuard>,
  Same<Config['tray']['icon'], TrayIconStyle>
] = [true, true, true, true, true, true]
void _checks

export function defaultConfig(): Config {
  return ConfigSchema.parse({})
}

export interface ParsedConfig {
  config: Config
  /** Paths that were invalid and fell back to defaults (or, for presets, were dropped). */
  dropped: string[]
}

type Path = PropertyKey[]

const isRecord = (v: unknown): v is Record<PropertyKey, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function nodeAt(root: unknown, path: Path): unknown {
  let node = root
  for (const key of path) node = isRecord(node) || Array.isArray(node) ? (node as Record<PropertyKey, unknown>)[key as never] : undefined
  return node
}

/** Whether `path` names something present in `root` (an array element or an own key). */
function existsAt(root: unknown, path: Path): boolean {
  const node = nodeAt(root, path.slice(0, -1))
  const last = path[path.length - 1]
  if (Array.isArray(node)) return typeof last === 'number' && last < node.length
  return isRecord(node) && last !== undefined && Object.hasOwn(node, last)
}

function removeAt(root: Record<PropertyKey, unknown>, path: Path): void {
  const node = nodeAt(root, path.slice(0, -1))
  const last = path[path.length - 1]!
  if (Array.isArray(node) && typeof last === 'number') node.splice(last, 1)
  else if (isRecord(node)) delete node[last]
}

/** Keeps the valid presets with unique ids, reporting dropped ones by their position in the file. */
function filterPresets(input: Record<PropertyKey, unknown>, dropped: string[]): void {
  if (!Array.isArray(input.presets)) return
  const seen = new Set<string>()
  input.presets = input.presets.filter((p: unknown, i) => {
    const r = PresetSchema.safeParse(p)
    const ok = r.success && !seen.has(r.data.id)
    if (r.success) seen.add(r.data.id)
    if (!ok) dropped.push(`presets.${i}`)
    return ok
  })
}

/**
 * Version 1 (until 0.4.2) → 2, quietly: the microphone default 'communications' becomes 'meeting' (the meeting
 * app's mic), since nearly everyone had it only because it was the default. A choice made from 0.4.3 on is kept.
 */
function migrate(input: Record<PropertyKey, unknown>): void {
  if (input.version !== undefined && input.version !== 1) return
  input.version = CONFIG_VERSION
  const audio = input.audio
  if (isRecord(audio) && audio.micDeviceId === 'communications') audio.micDeviceId = 'meeting'
}

export function parseConfig(raw: unknown): ParsedConfig {
  const dropped: string[] = []
  let input: Record<PropertyKey, unknown>
  if (isRecord(raw)) input = structuredClone(raw)
  else {
    input = {}
    if (raw !== undefined) dropped.push('(root)')
  }
  migrate(input)
  filterPresets(input, dropped)
  // Each round removes one invalid thing that is present, so the input shrinks until it parses.
  for (;;) {
    const result = ConfigSchema.safeParse(input)
    if (result.success) {
      const config = result.data
      if (!config.presets.some((p) => p.id === config.activePresetId)) config.activePresetId = config.presets[0]!.id
      return { config, dropped }
    }
    const issuePath = (result.error.issues[0]?.path ?? []) as Path
    // Inside an array, drop the whole element. Otherwise drop the key; if it's missing (a required field),
    // drop its parent instead (a broken placement override).
    const lastIndex = issuePath.findLastIndex((k) => typeof k === 'number')
    let target = lastIndex >= 0 ? issuePath.slice(0, lastIndex + 1) : issuePath
    while (target.length > 0 && !existsAt(input, target)) target = target.slice(0, -1)
    if (target.length === 0) return { config: defaultConfig(), dropped: [...dropped, '(root)'] }
    dropped.push(target.map(String).join('.'))
    removeAt(input, target)
  }
}
