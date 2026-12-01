// `npm run dist`: builds the Windows installer into release/.
// 1. Builds the app with TT_DIST=1, which leaves out the developer harnesses (electron.vite.config.ts), and checks
//    that none of them is left in out/.
// 2. electron-builder works in a staging folder outside the project (%TEMP%\turnwise-build): an Electron-based
//    editor watching the project opens any .asar file it sees and keeps it locked, which breaks electron-builder's
//    unpack step (EBUSY on resources\default_app.asar). Only the finished installer is copied back.
// 3. Runs the packaged app's smoke test (TT_SMOKE=1, hidden windows) and deletes its throwaway profile: the packaged
//    app can't do that itself (the RunAsNode fuse is off, see src/main/powershell.ts).
// The unpacked app stays in the staging folder (win-unpacked\Turnwise.exe) for a quick check.

import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

const node = (script: string, args: string[], env: NodeJS.ProcessEnv = process.env): void => {
  execFileSync(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', script, ...args], { stdio: 'inherit', env })
}

// 1. Build without the harnesses.
node(join('scripts', 'build-helper.mts'), [])
node(join('node_modules', 'electron-vite', 'bin', 'electron-vite.js'), ['build'], { ...process.env, TT_DIST: '1' })

/** Strings only the harnesses contain. */
const HARNESS_MARKERS = ['runE2E', 'runPerf', 'use-fake-device-for-media-stream', 'E2E OK']
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? files(path) : [path]
  })
const leftovers = files('out')
  .filter((f) => /\.(js|mjs|html)$/.test(f))
  .flatMap((f) => {
    const text = readFileSync(f, 'utf8')
    return HARNESS_MARKERS.filter((m) => text.includes(m)).map((m) => `${f}: ${m}`)
  })
if (leftovers.length > 0) throw new Error(`Developer harness code in the build:\n${leftovers.join('\n')}`)
console.log('out/: no developer harness code')

// 2. Package.
const staging = join(tmpdir(), 'turnwise-build')
rmSync(staging, { recursive: true, force: true, maxRetries: 3 })
node(join('node_modules', 'electron-builder', 'cli.js'), ['--win', `-c.directories.output=${staging}`])
mkdirSync('release', { recursive: true })
const setups = readdirSync(staging).filter((f) => /^Turnwise-Setup-.*\.exe$/.test(f))
if (setups.length === 0) throw new Error(`No installer in ${staging}`)
for (const f of setups) copyFileSync(join(staging, f), join('release', f))

// 3. Smoke-test the packaged app.
const exe = join(staging, 'win-unpacked', 'Turnwise.exe')
let smoke = ''
try {
  smoke = execFileSync(exe, [], { env: { ...process.env, TT_SMOKE: '1' }, encoding: 'utf8', timeout: 60_000, windowsHide: true })
} catch (e) {
  smoke = String((e as { stdout?: string }).stdout ?? e)
}
const profile = /^SMOKE PROFILE (.+)$/m.exec(smoke)?.[1]?.trim()
// The smoke run's own throwaway profile (index.ts: %TEMP%\tt-smoke-…), and nothing else.
if (profile && resolve(dirname(profile)) === resolve(tmpdir()) && basename(profile).startsWith('tt-smoke-')) {
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
}
const result = /^SMOKE .*$/m.exec(smoke)?.[0] ?? smoke.trim()
console.log(`packaged ${result}`)
if (!result.startsWith('SMOKE OK')) throw new Error('The packaged app failed its smoke test')

console.log(`installer: ${setups.map((f) => join('release', f)).join(', ')}`)
console.log(`unpacked app: ${exe}`)
