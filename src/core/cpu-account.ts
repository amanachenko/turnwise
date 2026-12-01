// Turnwise's own CPU time over a stretch of time (a meeting), from per-process counters (Electron's
// app.getAppMetrics: cumulative CPU seconds per process). Pure: snapshots in, seconds out.
// A process that starts during the stretch counts from its start. One that ends counts up to the last sample
// it was in, so sample every few seconds: a listening window closed mid-meeting loses at most that much.

export interface ProcessCpu {
  pid: number
  /** Process creation time, ms since the epoch (tells a reused pid apart). */
  createdMs: number
  /** CPU seconds used since the process started. */
  cpuS: number
}

const key = (p: ProcessCpu): string => `${p.pid}:${p.createdMs}`

export class CpuAccount {
  private last = new Map<string, number>()
  private total = 0

  constructor(
    private readonly startWallMs: number,
    procs: readonly ProcessCpu[]
  ) {
    for (const p of procs) this.last.set(key(p), p.cpuS)
  }

  sample(procs: readonly ProcessCpu[]): void {
    const next = new Map<string, number>()
    for (const p of procs) {
      const k = key(p)
      const before = this.last.get(k)
      if (before !== undefined) this.total += Math.max(0, p.cpuS - before)
      else if (p.createdMs >= this.startWallMs) this.total += p.cpuS
      next.set(k, p.cpuS)
    }
    this.last = next
  }

  /** CPU seconds used since the start, as of the last sample. */
  get cpuS(): number {
    return this.total
  }
}
