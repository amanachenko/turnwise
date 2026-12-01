export type ZoneName = 'green' | 'amber' | 'red'

/** Durations of the three zones, in seconds. */
export interface ZoneDurations {
  green: number
  amber: number
  red: number
}

export interface ZoneLayout {
  name: ZoneName
  /** Start of the zone as a fraction (0..1) of the whole stripe. */
  start: number
  /** Width of the zone as a fraction (0..1) of the whole stripe. */
  width: number
}

const ORDER: readonly ZoneName[] = ['green', 'amber', 'red']

export function totalBudget(d: ZoneDurations): number {
  return d.green + d.amber + d.red
}

/** Splits the stripe into zones proportional to their durations (20/20/20 → thirds, 30/10/10 → 60/20/20). */
export function layoutZones(d: ZoneDurations): ZoneLayout[] {
  const total = totalBudget(d)
  if (!(total > 0)) throw new Error('Zone durations must add up to more than 0 seconds')
  let start = 0
  return ORDER.map((name) => {
    const width = d[name] / total
    const zone = { name, start, width }
    start += width
    return zone
  })
}

/** The zone the fill is in after `elapsed` seconds, or null when nothing has elapsed yet. */
export function zoneAt(d: ZoneDurations, elapsed: number): ZoneName | null {
  if (elapsed <= 0) return null
  if (elapsed <= d.green) return 'green'
  if (elapsed <= d.green + d.amber) return 'amber'
  return 'red'
}

/** How full each zone is (0..1) after `elapsed` seconds. A zero-length zone is full once the fill passes it. */
export function fillFractions(d: ZoneDurations, elapsed: number): Record<ZoneName, number> {
  const out = { green: 0, amber: 0, red: 0 }
  let start = 0
  for (const name of ORDER) {
    const length = d[name]
    out[name] = length > 0 ? Math.min(1, Math.max(0, (elapsed - start) / length)) : elapsed > start ? 1 : 0
    start += length
  }
  return out
}

/** Seconds past the whole budget (0 while within it). */
export function overtimeS(d: ZoneDurations, elapsed: number): number {
  return Math.max(0, elapsed - totalBudget(d))
}
