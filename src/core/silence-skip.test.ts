import { describe, expect, it } from 'vitest'
import { SilenceSkip } from './silence-skip'

/** Runs levels through a skip whose model answers `p(i)`; returns which frames ran. */
function play(skip: SilenceSkip, levels: number[], p: (i: number) => number): boolean[] {
  return levels.map((db, i) => {
    const run = skip.run(db)
    if (run) skip.ran(p(i))
    return run
  })
}

const quiet = (n: number): number[] => Array<number>(n).fill(-75)
const loud = (n: number): number[] => Array<number>(n).fill(-25)

describe('SilenceSkip', () => {
  it('runs the model on loud frames and on the first quiet ones, then skips', () => {
    const ran = play(new SilenceSkip(-60, 10), [...loud(5), ...quiet(30)], () => 0.05)
    expect(ran.slice(0, 15).every(Boolean)).toBe(true) // 5 loud + 10 quiet
    expect(ran.slice(15).some(Boolean)).toBe(false)
  })

  it('goes back to the model on the first loud frame', () => {
    const ran = play(new SilenceSkip(-60, 10), [...quiet(30), -30, ...quiet(3)], () => 0.05)
    expect(ran[30]).toBe(true)
    expect(ran.slice(31).every(Boolean)).toBe(true) // the hold starts over
  })

  it('keeps running while the model still hears speech in quiet frames', () => {
    // A soft voice below the level: the model says speech, so nothing is skipped.
    const ran = play(new SilenceSkip(-60, 10), quiet(40), (i) => (i < 30 ? 0.9 : 0.1))
    expect(ran.slice(0, 31).every(Boolean)).toBe(true)
    expect(ran.slice(31).some(Boolean)).toBe(false)
  })

  it('a new stream starts with the model; -100 never skips', () => {
    const s = new SilenceSkip(-60, 2)
    play(s, quiet(10), () => 0)
    expect(s.run(-75)).toBe(false)
    s.reset()
    expect(s.run(-75)).toBe(true)
    const off = new SilenceSkip(-100, 2)
    expect(play(off, Array<number>(50).fill(-100), () => 0).every(Boolean)).toBe(true)
  })
})
