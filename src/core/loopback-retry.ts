// When the loopback (what the speakers play) ends, the audio page reopens its streams. Usually that follows an
// output device change after a long run, and one reopen after 2 s fixes it. But a loopback that keeps ending
// right after it opens would reopen forever and reset the running turn each time: macOS ends the track silently
// when system-audio permission is missing, and a broken Windows output device could do the same. So quick ends
// back off (2 s, 5 s, 15 s), and once those tries are spent the page gives up on the loopback and keeps the mic.
// Pure: how long each loopback ran in, decisions out.

/** Waits (ms) before reopening after the first, second and third quick end in a row. */
export const LOOPBACK_RETRY_MS: readonly number[] = [2000, 5000, 15_000]

/** A loopback that ends sooner than this (ms) after it opened ended quickly. */
export const QUICK_END_MS = 5000

export class LoopbackRetry {
  /** Quick ends in a row. */
  private quick = 0

  constructor(
    private readonly retryMs: readonly number[] = LOOPBACK_RETRY_MS,
    private readonly quickEndMs = QUICK_END_MS
  ) {}

  /**
   * The loopback ended `ranMs` after it opened: how long to wait before reopening, or null to give up on it.
   * A loopback that ran a while starts the count over.
   */
  ended(ranMs: number): number | null {
    if (ranMs >= this.quickEndMs) this.quick = 0
    const wait = this.retryMs[this.quick] ?? null
    if (ranMs < this.quickEndMs) this.quick = Math.min(this.quick + 1, this.retryMs.length)
    return wait
  }

  /** Something changed (a fresh start, another output device): the loopback gets all its tries again. */
  reset(): void {
    this.quick = 0
  }
}
