// Settings → Preview: a simulated turn on the real stripe, at 1× or 4×. It runs through the whole budget
// and PREVIEW_OVERTIME_S past it (so the escalation and the pill show), holds, then drains. Pure.
// `npm run perf` also uses it for a turn on the stripe (with a longer overtime), since turns come only from voice.

import type { TurnView } from './turn-machine'
import { totalBudget, type ZoneDurations } from './zones'

/** Bar seconds the preview runs past the budget. */
export const PREVIEW_OVERTIME_S = 20
/** Real seconds it holds at the end, and drains over. */
export const PREVIEW_HOLD_S = 2
export const PREVIEW_DRAIN_S = 1

/** What the stripe shows `elapsedS` real seconds into a preview, or null once it's over. */
export function previewView(
  zones: ZoneDurations,
  speed: number,
  elapsedS: number,
  listening: boolean,
  overtimeS = PREVIEW_OVERTIME_S
): TurnView | null {
  const endBar = totalBudget(zones) + overtimeS
  const runS = endBar / speed
  const base = { listening, pending: false }
  if (elapsedS < 0) return null
  if (elapsedS < runS) return { ...base, phase: 'talking', barS: elapsedS * speed }
  if (elapsedS < runS + PREVIEW_HOLD_S) return { ...base, phase: 'holding', barS: endBar }
  if (elapsedS < runS + PREVIEW_HOLD_S + PREVIEW_DRAIN_S) {
    const left = 1 - (elapsedS - runS - PREVIEW_HOLD_S) / PREVIEW_DRAIN_S
    return { ...base, phase: 'draining', barS: endBar * left }
  }
  return null
}
