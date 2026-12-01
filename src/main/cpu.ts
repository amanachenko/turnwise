// Turnwise's processes and their CPU counters, for core/cpu-account.ts.

import { app } from 'electron'
import type { ProcessCpu } from '../core/cpu-account'

export function processCpu(): ProcessCpu[] {
  return app.getAppMetrics().map((m) => ({ pid: m.pid, createdMs: m.creationTime, cpuS: m.cpu.cumulativeCPUUsage ?? 0 }))
}
