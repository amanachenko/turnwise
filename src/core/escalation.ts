// What the stripe does once a turn runs over budget. Pure: overtime in, look out.
//   strong (default): pulses from 1 Hz, grows 4 px per extra 10 s up to 24 px, and the pulse speeds up to 2 Hz
//                     by the time it's fully grown (50 s over).
//   gentle:           pulses at 1 Hz, shallower, no growth.
//   off:              no pulse, no growth. The overtime pill still shows.

export type EscalationIntensity = 'off' | 'gentle' | 'strong'

export const ESCALATION_STEP_S = 10
export const ESCALATION_GROW_PX = 4
export const ESCALATION_MAX_PX = 24
/** Steps (of ESCALATION_STEP_S) over which the pulse speeds up from 1 Hz to 2 Hz. */
export const ESCALATION_RAMP_STEPS = 5

const DEPTH: Record<EscalationIntensity, number> = { off: 0, gentle: 0.35, strong: 0.6 }

export interface EscalationLook {
  thicknessPx: number
  /** Pulses per second (0 = steady). */
  pulseHz: number
  /** How far the pulse dims the stripe at its lowest point (0..1). */
  pulseDepth: number
  /** Pulse cycles since the turn went over budget. Continuous, so the pulse doesn't jump when it speeds up. */
  pulsePhase: number
}

function strongHz(step: number): number {
  return 1 + Math.min(step, ESCALATION_RAMP_STEPS) / ESCALATION_RAMP_STEPS
}

/** ∫ pulse frequency over the overtime, for the strong ramp (stepwise 1 → 2 Hz). */
function strongPhase(overtimeS: number): number {
  const step = Math.floor(overtimeS / ESCALATION_STEP_S)
  let phase = 0
  for (let k = 0; k < Math.min(step, ESCALATION_RAMP_STEPS); k++) phase += ESCALATION_STEP_S * strongHz(k)
  if (step > ESCALATION_RAMP_STEPS) phase += (step - ESCALATION_RAMP_STEPS) * ESCALATION_STEP_S * strongHz(ESCALATION_RAMP_STEPS)
  return phase + (overtimeS - step * ESCALATION_STEP_S) * strongHz(step)
}

export function escalation(overtimeS: number, intensity: EscalationIntensity, basePx: number): EscalationLook {
  const steady = { thicknessPx: basePx, pulseHz: 0, pulseDepth: 0, pulsePhase: 0 }
  if (!(overtimeS > 0) || intensity === 'off') return steady
  if (intensity === 'gentle') return { thicknessPx: basePx, pulseHz: 1, pulseDepth: DEPTH.gentle, pulsePhase: overtimeS }
  const step = Math.floor(overtimeS / ESCALATION_STEP_S)
  const grown = Math.min(ESCALATION_MAX_PX, basePx + ESCALATION_GROW_PX * step)
  return {
    thicknessPx: Math.max(basePx, grown),
    pulseHz: strongHz(step),
    pulseDepth: DEPTH.strong,
    pulsePhase: strongPhase(overtimeS)
  }
}

/** Opacity multiplier for the current pulse: 1 at the start of a cycle, 1 − depth halfway through. */
export function pulseOpacity(look: EscalationLook): number {
  if (look.pulseDepth === 0) return 1
  return 1 - look.pulseDepth * (0.5 - 0.5 * Math.cos(2 * Math.PI * look.pulsePhase))
}

/** Overtime pill text: 25 → "+0:25", 65.9 → "+1:05". */
export function formatOvertime(overtimeS: number): string {
  const s = Math.max(0, Math.floor(overtimeS))
  return `+${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
