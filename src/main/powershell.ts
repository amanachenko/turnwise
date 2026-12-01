// Shell helpers for the developer harnesses (smoke, e2e, perf).

import { execFile, spawn } from 'node:child_process'
import { join } from 'node:path'
import { app } from 'electron'

const POWERSHELL = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

/** Runs a PowerShell script file and returns its stdout. */
export function runPowerShellFile(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      POWERSHELL,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file, ...args],
      { windowsHide: true, timeout: 30_000 },
      (err, stdout, stderr) => (err ? reject(new Error(`${err.message}\n${stderr}`)) : resolve(stdout.trim()))
    )
  })
}

/** Runs a short PowerShell command and returns its stdout. */
export function runPowerShell(command: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      POWERSHELL,
      ['-NoProfile', '-NonInteractive', '-Command', command],
      { windowsHide: true, timeout: 30_000 },
      (err, stdout, stderr) => (err ? reject(new Error(`${err.message}\n${stderr}`)) : resolve(stdout.trim()))
    )
  })
}

/**
 * Deletes a throwaway profile folder a few seconds after this process exits. Chromium keeps files in the
 * profile open until the process is gone, and app.exit() skips 'will-quit', so it can't be done in-process.
 * The cleaner must be detached, or Node's job object kills it when this process exits. A detached process has
 * no console, so it must not be a console program, or start one: the old `cmd` + `ping` timer opened a new
 * terminal window that took the keyboard focus. So it is this executable running as plain Node
 * (ELECTRON_RUN_AS_NODE), a GUI program that Windows starts without any window.
 * Developer runs only: the installed app has the RunAsNode fuse off (electron-builder.yml), so there the same
 * command would start a second copy of the app. `npm run dist` deletes the packaged smoke run's profile itself.
 */
export function removeDirAfterExit(dir: string): void {
  if (app.isPackaged) return
  const script =
    "setTimeout(() => require('node:fs').rmSync(process.argv[1], { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }), 3000)"
  spawn(process.execPath, ['-e', script, dir], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  }).unref()
}
