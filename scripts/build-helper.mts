// Compiles src/helper/mic-watch.cs into out/helper/mic-watch.exe with the C# compiler of the .NET Framework,
// which every Windows 10/11 has (no SDK needed). Skips the work when the exe is newer than the source.
// Run by `npm run dev`, `build`, `smoke`, `e2e`, `dist`; electron-builder ships the exe as an extra resource.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const source = join('src', 'helper', 'mic-watch.cs')
const output = join('out', 'helper', 'mic-watch.exe')

if (process.platform !== 'win32') {
  console.log('mic-watch: Windows only, skipped')
  process.exit(0)
}
if (existsSync(output) && statSync(output).mtimeMs >= statSync(source).mtimeMs) process.exit(0)

const windir = process.env.SystemRoot ?? 'C:\\Windows'
const csc = ['Framework64', 'Framework']
  .map((dir) => join(windir, 'Microsoft.NET', dir, 'v4.0.30319', 'csc.exe'))
  .find((path) => existsSync(path))
if (!csc) throw new Error('mic-watch: no .NET Framework 4 C# compiler (csc.exe) found')

mkdirSync(join('out', 'helper'), { recursive: true })
execFileSync(csc, ['/nologo', '/target:exe', '/optimize+', '/platform:anycpu', `/out:${output}`, source], { stdio: 'inherit' })
console.log(`mic-watch: built ${output}`)
