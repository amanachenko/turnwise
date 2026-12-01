import { describe, expect, it } from 'vitest'
import { CpuAccount } from './cpu-account'

describe('CpuAccount', () => {
  it('adds up each process’s CPU since the start, counting new processes from their start', () => {
    const a = new CpuAccount(1000, [
      { pid: 1, createdMs: 0, cpuS: 50 },
      { pid: 2, createdMs: 0, cpuS: 10 }
    ])
    a.sample([
      { pid: 1, createdMs: 0, cpuS: 52 },
      { pid: 2, createdMs: 0, cpuS: 10.5 },
      // The audio window opened during the meeting.
      { pid: 3, createdMs: 1500, cpuS: 1 }
    ])
    expect(a.cpuS).toBeCloseTo(3.5)
    // pid 3 closed; pid 2 was replaced by a new process with the same pid.
    a.sample([
      { pid: 1, createdMs: 0, cpuS: 53 },
      { pid: 2, createdMs: 2000, cpuS: 0.25 }
    ])
    expect(a.cpuS).toBeCloseTo(4.75)
  })

  it('ignores a process it missed at the start that predates it', () => {
    const a = new CpuAccount(1000, [])
    a.sample([{ pid: 9, createdMs: 500, cpuS: 40 }])
    expect(a.cpuS).toBe(0)
    a.sample([{ pid: 9, createdMs: 500, cpuS: 41 }])
    expect(a.cpuS).toBe(1)
  })
})
