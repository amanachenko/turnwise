// The edits the settings window can make, applied to a draft config. Pure; main runs it inside
// ConfigStore.update, which validates the result, so anything out of range is rejected there.

import type { Config } from './config-schema'
import type { PlacementOverride } from './display-rule'
import type { EscalationIntensity } from './escalation'
import { MEETING_APPS, type MeetingApp } from './meeting-apps'
import { activePreset, addPreset, removePreset, updatePreset, type Preset } from './presets'
import type { EchoGuard } from './voice-mixer'
import type { ZoneDurations } from './zones'

export type SettingsChange =
  | { kind: 'activePreset'; id: string }
  | { kind: 'preset'; id: string; name?: string; zones?: ZoneDurations }
  /** A copy of the active preset's zones under a new name; it becomes the active one. */
  | { kind: 'addPreset' }
  | { kind: 'removePreset'; id: string }
  | { kind: 'stripe'; thicknessPx?: number; escalation?: EscalationIntensity; excludeFromCapture?: boolean }
  /** Pin the stripe for the current display setup, or null to go back to the automatic choice. */
  | { kind: 'placement'; pin: PlacementOverride | null }
  | { kind: 'autostart'; on: boolean }
  | { kind: 'audio'; micDeviceId?: string; vadThreshold?: number; echoGuard?: EchoGuard }
  /** Use what the speakers play to tell when others talk (audio.speakerSound). */
  | { kind: 'speakerSound'; on: boolean }
  /** Whether this app's use of the microphone arms Turnwise. */
  | { kind: 'meetingApp'; app: MeetingApp; on: boolean }
  | { kind: 'trace'; on: boolean }
  /** The summary notification after each meeting. */
  | { kind: 'meetingSummary'; on: boolean }

const NEW_PRESET_NAME = 'My budget'

function freshName(presets: readonly Preset[]): string {
  const names = new Set(presets.map((p) => p.name.toLowerCase()))
  if (!names.has(NEW_PRESET_NAME.toLowerCase())) return NEW_PRESET_NAME
  for (let n = 2; ; n++) if (!names.has(`${NEW_PRESET_NAME} ${n}`.toLowerCase())) return `${NEW_PRESET_NAME} ${n}`
}

function requirePreset(draft: Config, id: string): void {
  if (!draft.presets.some((p) => p.id === id)) throw new Error(`No preset "${id}"`)
}

/** Applies `change` to `draft` in place. `setupKey` identifies the current display setup (see setupKey()). */
export function applySettingsChange(draft: Config, change: SettingsChange, setupKey: string): void {
  switch (change.kind) {
    case 'activePreset':
      requirePreset(draft, change.id)
      draft.activePresetId = change.id
      return
    case 'preset':
      requirePreset(draft, change.id)
      draft.presets = updatePreset(draft.presets, change.id, { name: change.name, zones: change.zones })
      return
    case 'addPreset': {
      const from = activePreset(draft.presets, draft.activePresetId)
      const added = addPreset(draft.presets, freshName(draft.presets), from.zones)
      draft.presets = added.presets
      draft.activePresetId = added.id
      return
    }
    case 'removePreset':
      requirePreset(draft, change.id)
      draft.presets = removePreset(draft.presets, change.id)
      if (draft.activePresetId === change.id) draft.activePresetId = draft.presets[0]!.id
      return
    case 'stripe':
      if (change.thicknessPx !== undefined) draft.stripe.thicknessPx = change.thicknessPx
      if (change.escalation !== undefined) draft.stripe.escalation = change.escalation
      if (change.excludeFromCapture !== undefined) draft.stripe.excludeFromCapture = change.excludeFromCapture
      return
    case 'placement':
      if (change.pin) draft.placement.overrides[setupKey] = { index: change.pin.index, edge: change.pin.edge }
      else delete draft.placement.overrides[setupKey]
      return
    case 'autostart':
      draft.autostart = change.on
      return
    case 'audio':
      if (change.micDeviceId !== undefined) draft.audio.micDeviceId = change.micDeviceId
      if (change.vadThreshold !== undefined) draft.audio.vadThreshold = change.vadThreshold
      if (change.echoGuard !== undefined) draft.audio.echoGuard = change.echoGuard
      return
    case 'speakerSound':
      draft.audio.speakerSound = change.on
      return
    case 'meetingApp':
      if (!MEETING_APPS.includes(change.app)) throw new Error(`Unknown app "${String(change.app)}"`)
      draft.audio.listenToApps[change.app] = change.on
      return
    case 'trace':
      draft.logging.trace = change.on
      return
    case 'meetingSummary':
      draft.notify.meetingSummary = change.on
      return
    default:
      throw new Error(`Unknown settings change ${JSON.stringify(change)}`)
  }
}
