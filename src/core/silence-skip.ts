// Skipping voice detection on silent frames (0.3.3). In a meeting one stream or the other is near silent most of
// the time: my mic while others talk, the loopback while I talk or nobody does. The model costs as much on those
// frames as on speech. So a stream's frames skip it once the stream has stayed below a level for a moment and the
// model itself last called it silence; a skipped frame counts as silence (probability 0). The first frame above
// the level goes through the model again, which still has the state it had when the skipping began (a silence).
// From real meeting traces: at −60 dBFS the mic is below the level in over half of the 100 ms trace windows and
// the loopback in about 40%, while under 2% of their speech is.
// Pure: levels and probabilities in, decisions out.

export const DEFAULT_SILENCE_BELOW_DB = -60

export class SilenceSkip {
  private quiet = 0
  /** The model's last probability; until it has run, assume speech. */
  private lastP = 1

  constructor(
    /** dBFS; -100 never skips (levels are floored at -100). */
    public floorDb = DEFAULT_SILENCE_BELOW_DB,
    /** Quiet frames the model still sees after a loud one: the end of a word, which it may still call speech. */
    private readonly holdFrames = 10,
    /** Skip only once the model's probability has fallen below this. */
    private readonly silentP = 0.3
  ) {}

  /** Whether voice detection should run on a frame at this level. */
  run(db: number): boolean {
    this.quiet = db < this.floorDb ? this.quiet + 1 : 0
    return this.quiet <= this.holdFrames || this.lastP >= this.silentP
  }

  /** The model's probability for a frame run() let through. */
  ran(p: number): void {
    this.lastP = p
  }

  /** A new stream: the model sees its first frames. */
  reset(): void {
    this.quiet = 0
    this.lastP = 1
  }
}
