// Loads, repairs, saves and watches %APPDATA%\Turnwise\config.json. No Electron imports (unit-tested).
// - Missing file: defaults, written out.
// - Not JSON at startup: kept as config.broken-<time>.json, defaults used.
// - Invalid fields: those fall back to defaults; the original is kept as config.json.bak.
// - Hand edits while running are picked up. A broken edit is ignored (the file is left alone) with a notice.

import { copyFileSync, mkdirSync, readFileSync, renameSync, watch, writeFileSync, type FSWatcher } from 'node:fs'
import { basename, dirname } from 'node:path'
import { defaultConfig, parseConfig, type Config } from '../core/config-schema'

export type ConfigSource = 'app' | 'file'

export interface ConfigNotice {
  /** One line for the tray menu. */
  short: string
  /** The full explanation for a notification. */
  detail: string
}

const stripBom = (s: string): string => (s.charCodeAt(0) === 0xfeff ? s.slice(1) : s)
const stamp = (): string => new Date().toISOString().replace(/[:.]/g, '-')
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export class ConfigStore {
  private current: Config = defaultConfig()
  /** Text last written by us or last processed from disk, to ignore our own writes and repeated events. */
  private lastText = ''
  private watcher: FSWatcher | null = null
  private timer: NodeJS.Timeout | null = null
  private readonly listeners = new Set<(config: Config, source: ConfigSource) => void>()
  private readonly noticeListeners = new Set<(n: ConfigNotice | null) => void>()

  constructor(readonly file: string) {}

  /** The current configuration. Treat as read-only; change it with update(). */
  get config(): Config {
    return this.current
  }

  onChange(listener: (config: Config, source: ConfigSource) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Problems with the file. null means a later hand edit loaded cleanly, so an earlier problem is resolved. */
  onNotice(listener: (n: ConfigNotice | null) => void): () => void {
    this.noticeListeners.add(listener)
    return () => this.noticeListeners.delete(listener)
  }

  /** Reads the file (see the header for the cases). Returns notices raised while loading. */
  load(): ConfigNotice[] {
    const notices: ConfigNotice[] = []
    mkdirSync(dirname(this.file), { recursive: true })
    let text: string | null = null
    try {
      text = readFileSync(this.file, 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        notices.push({ short: "Couldn't read config.json", detail: `Couldn't read ${this.file} (${message(e)}). Using defaults.` })
      }
    }
    this.current = defaultConfig()
    if (text !== null) {
      let raw: unknown
      try {
        raw = JSON.parse(stripBom(text))
      } catch (e) {
        const backup = this.file.replace(/\.json$/i, '') + `.broken-${stamp()}.json`
        copyFileSync(this.file, backup)
        notices.push({
          short: 'config.json was unreadable; using defaults',
          detail: `config.json isn't valid JSON (${message(e)}). Started with defaults; the old file is ${basename(backup)}.`
        })
        raw = undefined
      }
      if (raw !== undefined) {
        const { config, dropped } = parseConfig(raw)
        this.current = config
        if (dropped.length > 0) {
          copyFileSync(this.file, `${this.file}.bak`)
          notices.push({
            short: 'Some settings were invalid and reset',
            detail: `Invalid settings were reset to defaults: ${dropped.join(', ')}. The old file is config.json.bak.`
          })
        }
        this.lastText = text
      }
    }
    this.write()
    for (const n of notices) this.notify(n)
    return notices
  }

  /** Applies `mutate` to a copy, validates it, saves it and tells listeners. Throws if the result is invalid. */
  update(mutate: (draft: Config) => void): Config {
    const draft = structuredClone(this.current)
    mutate(draft)
    const { config, dropped } = parseConfig(draft)
    if (dropped.length > 0) throw new Error(`Invalid settings: ${dropped.join(', ')}`)
    this.current = config
    this.write()
    this.emit('app')
    return config
  }

  /** Watches the file for hand edits. */
  watch(): void {
    if (this.watcher) return
    const name = basename(this.file).toLowerCase()
    this.watcher = watch(dirname(this.file), (_event, changed) => {
      if (changed && changed.toString().toLowerCase() !== name) return
      if (this.timer) clearTimeout(this.timer)
      this.timer = setTimeout(() => this.reloadFromDisk(), 250)
    })
  }

  close(): void {
    this.watcher?.close()
    this.watcher = null
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private reloadFromDisk(): void {
    let text: string
    try {
      text = readFileSync(this.file, 'utf8')
    } catch {
      return // mid-save or deleted; the next event brings it back
    }
    if (text === this.lastText) return
    this.lastText = text
    let raw: unknown
    try {
      raw = JSON.parse(stripBom(text))
    } catch (e) {
      this.notify({
        short: 'config.json has an error; edit ignored',
        detail: `config.json isn't valid JSON (${message(e)}). Keeping the current settings until it's fixed.`
      })
      return
    }
    const { config, dropped } = parseConfig(raw)
    if (dropped.length === 0) this.notify(null)
    else {
      this.notify({
        short: 'Some edited settings were invalid',
        detail: `These settings in config.json are invalid and were ignored: ${dropped.join(', ')}.`
      })
    }
    if (JSON.stringify(config) === JSON.stringify(this.current)) return
    this.current = config
    this.emit('file')
  }

  private write(): void {
    const text = `${JSON.stringify(this.current, null, 2)}\n`
    if (text === this.lastText) return
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, text)
    renameSync(tmp, this.file)
    this.lastText = text
  }

  private emit(source: ConfigSource): void {
    for (const l of this.listeners) l(this.current, source)
  }

  private notify(n: ConfigNotice | null): void {
    for (const l of this.noticeListeners) l(n)
  }
}
