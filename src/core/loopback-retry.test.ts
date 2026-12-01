import { describe, expect, it } from 'vitest'
import { LoopbackRetry } from './loopback-retry'

describe('LoopbackRetry', () => {
  it('backs off on quick ends (2 s, 5 s, 15 s), then gives up', () => {
    const r = new LoopbackRetry()
    expect([200, 200, 200, 200].map((ms) => r.ended(ms))).toEqual([2000, 5000, 15_000, null])
  })

  it('stays given up while the loopback keeps ending quickly', () => {
    const r = new LoopbackRetry()
    for (let i = 0; i < 4; i++) r.ended(100)
    expect(r.ended(100)).toBeNull()
    expect(r.ended(4999)).toBeNull()
  })

  it('a loopback that ran a while reopens after 2 s and starts the count over', () => {
    const r = new LoopbackRetry()
    expect(r.ended(300)).toBe(2000)
    expect(r.ended(300)).toBe(5000)
    expect(r.ended(60_000)).toBe(2000) // an output device change after a long run, as before
    expect(r.ended(300)).toBe(2000)
    expect(r.ended(300)).toBe(5000)
  })

  it('a long run after giving up tries again', () => {
    const r = new LoopbackRetry()
    for (let i = 0; i < 4; i++) r.ended(100)
    expect(r.ended(5000)).toBe(2000)
  })

  it('reset gives the loopback all its tries again', () => {
    const r = new LoopbackRetry()
    for (let i = 0; i < 4; i++) r.ended(100)
    r.reset()
    expect([200, 200, 200, 200].map((ms) => r.ended(ms))).toEqual([2000, 5000, 15_000, null])
  })

  it('takes its own waits and quick-end limit', () => {
    const r = new LoopbackRetry([10], 1000)
    expect(r.ended(999)).toBe(10)
    expect(r.ended(999)).toBeNull()
    expect(r.ended(1000)).toBe(10)
  })
})
