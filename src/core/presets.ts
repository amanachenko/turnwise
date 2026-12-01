// Turn budgets (called presets in the code and in config.json, and in the UI until 0.3.6). Built-ins can be edited
// or removed like the user's own; at least one always remains.

import { formatClock } from './stripe-state'
import type { ZoneDurations } from './zones'

export interface Preset {
  id: string
  name: string
  zones: ZoneDurations
}

export const BUILTIN_PRESETS: readonly Preset[] = [
  { id: 'coach', name: 'Coach', zones: { green: 20, amber: 20, red: 20 } },
  { id: 'lean', name: 'Lean', zones: { green: 30, amber: 10, red: 10 } },
  { id: 'presenting', name: 'Presenting', zones: { green: 60, amber: 30, red: 30 } }
]

export const DEFAULT_PRESET_ID = 'coach'
export const MAX_PRESETS = 20

export function clonePreset(p: Preset): Preset {
  return { id: p.id, name: p.name, zones: { ...p.zones } }
}

export function builtinPresets(): Preset[] {
  return BUILTIN_PRESETS.map(clonePreset)
}

/** Whole seconds as m:ss (a hand-edited 0.5 s zone rounds). */
const clock = (s: number): string => formatClock(Math.round(s))

/** The whole budget: "1:00". */
export function budgetTotal(p: Preset): string {
  const { green, amber, red } = p.zones
  return clock(green + amber + red)
}

/** "Coach · 1:00": the name and the whole budget. */
export function budgetShort(p: Preset): string {
  return `${p.name} · ${budgetTotal(p)}`
}

/** "Coach · 1:00 · amber 0:20 · red 0:40": also when the stripe turns amber and red (a zone of 0 s is left out). */
export function budgetLabel(p: Preset): string {
  const { green, amber, red } = p.zones
  const parts = [budgetShort(p)]
  if (amber > 0) parts.push(`amber ${clock(green)}`)
  if (red > 0) parts.push(`red ${clock(green + amber)}`)
  return parts.join(' · ')
}

/** The preset with `id`, else the first one, else the default built-in. */
export function activePreset(presets: readonly Preset[], id: string): Preset {
  return presets.find((p) => p.id === id) ?? presets[0] ?? BUILTIN_PRESETS[0]!
}

function slug(name: string): string {
  const s = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  return s || 'preset'
}

/** Adds a preset with an id derived from its name ("Lean" → "lean-2" if "lean" is taken). */
export function addPreset(presets: readonly Preset[], name: string, zones: ZoneDurations): { presets: Preset[]; id: string } {
  if (presets.length >= MAX_PRESETS) throw new Error(`At most ${MAX_PRESETS} turn budgets`)
  const base = slug(name)
  const taken = new Set(presets.map((p) => p.id))
  let id = base
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`
  return { presets: [...presets.map(clonePreset), { id, name: name.trim(), zones: { ...zones } }], id }
}

export function updatePreset(
  presets: readonly Preset[],
  id: string,
  patch: { name?: string; zones?: ZoneDurations }
): Preset[] {
  return presets.map((p) =>
    p.id === id
      ? { id, name: patch.name?.trim() ?? p.name, zones: { ...(patch.zones ?? p.zones) } }
      : clonePreset(p)
  )
}

/** Removes a preset. The last remaining preset can't be removed. */
export function removePreset(presets: readonly Preset[], id: string): Preset[] {
  const rest = presets.filter((p) => p.id !== id).map(clonePreset)
  if (rest.length === 0) throw new Error('Keep at least one turn budget')
  return rest
}
