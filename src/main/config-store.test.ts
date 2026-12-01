import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defaultConfig, type Config } from '../core/config-schema'
import { ConfigStore, type ConfigNotice, type ConfigSource } from './config-store'

let dir: string
let file: string
let store: ConfigStore | null = null

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tt-config-'))
  file = join(dir, 'config.json')
})

afterEach(() => {
  store?.close()
  store = null
  rmSync(dir, { recursive: true, force: true })
})

const open = (): ConfigStore => {
  store = new ConfigStore(file)
  return store
}
const onDisk = (): Config => JSON.parse(readFileSync(file, 'utf8')) as Config
const waitFor = async (cond: () => boolean, ms = 3000): Promise<void> => {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 25))
  }
}

describe('ConfigStore.load', () => {
  it('writes defaults when there is no file', () => {
    expect(open().load()).toEqual([])
    expect(onDisk()).toEqual(defaultConfig())
  })

  it('keeps a valid file and fills in missing fields', () => {
    writeFileSync(file, JSON.stringify({ autostart: false, activePresetId: 'lean' }))
    const s = open()
    expect(s.load()).toEqual([])
    expect(s.config).toMatchObject({ autostart: false, activePresetId: 'lean' })
    expect(onDisk().stripe.thicknessPx).toBe(6)
  })

  it('reads a file saved with a BOM', () => {
    writeFileSync(file, `﻿${JSON.stringify({ activePresetId: 'lean' })}`)
    const s = open()
    s.load()
    expect(s.config.activePresetId).toBe('lean')
  })

  it('drops the mode (before 0.3.2) and the shortcut (before 0.3.4) without a notice or a backup', () => {
    writeFileSync(file, JSON.stringify({ mode: 'manual', hotkey: 'Ctrl+Alt+Shift+T', activePresetId: 'lean' }))
    const s = open()
    expect(s.load()).toEqual([])
    expect(onDisk()).not.toHaveProperty('mode')
    expect(onDisk()).not.toHaveProperty('hotkey')
    expect(onDisk().activePresetId).toBe('lean')
    expect(readdirSync(dir)).toEqual(['config.json'])
  })

  it('backs up an unreadable file and starts with defaults', () => {
    writeFileSync(file, '{ "activePresetId": "lean", ')
    const notices = open().load()
    expect(notices).toHaveLength(1)
    expect(onDisk()).toEqual(defaultConfig())
    const backups = readdirSync(dir).filter((f) => f.startsWith('config.broken-'))
    expect(backups).toHaveLength(1)
    expect(readFileSync(join(dir, backups[0]!), 'utf8')).toBe('{ "activePresetId": "lean", ')
  })

  it('resets invalid fields, keeps the rest and saves a .bak', () => {
    const original = JSON.stringify({ activePresetId: 'lean', stripe: { thicknessPx: 99 } })
    writeFileSync(file, original)
    const s = open()
    const notices = s.load()
    expect(notices[0]!.detail).toContain('stripe.thicknessPx')
    expect(s.config.activePresetId).toBe('lean')
    expect(onDisk().stripe.thicknessPx).toBe(6)
    expect(readFileSync(`${file}.bak`, 'utf8')).toBe(original)
  })
})

describe('ConfigStore.update', () => {
  it('saves and notifies', () => {
    const s = open()
    s.load()
    const seen: ConfigSource[] = []
    s.onChange((_c, source) => seen.push(source))
    s.update((c) => {
      c.activePresetId = 'presenting'
    })
    expect(onDisk().activePresetId).toBe('presenting')
    expect(seen).toEqual(['app'])
    expect(readdirSync(dir)).toEqual(['config.json'])
  })

  it('rejects an invalid change and leaves everything as it was', () => {
    const s = open()
    s.load()
    expect(() =>
      s.update((c) => {
        c.stripe.thicknessPx = 0
      })
    ).toThrow(/stripe.thicknessPx/)
    expect(s.config.stripe.thicknessPx).toBe(6)
    expect(onDisk().stripe.thicknessPx).toBe(6)
  })
})

describe('ConfigStore.watch', () => {
  it('picks up a hand edit, but not its own writes', async () => {
    const s = open()
    s.load()
    s.watch()
    const seen: ConfigSource[] = []
    s.onChange((_c, source) => seen.push(source))
    s.update((c) => {
      c.autostart = false
    })
    await new Promise((r) => setTimeout(r, 400))
    expect(seen).toEqual(['app'])
    writeFileSync(file, JSON.stringify({ ...onDisk(), activePresetId: 'lean' }, null, 2))
    await waitFor(() => seen.length === 2)
    expect(seen).toEqual(['app', 'file'])
    expect(s.config.activePresetId).toBe('lean')
  })

  it('ignores a broken edit, says so, and leaves the file alone', async () => {
    const s = open()
    s.load()
    s.watch()
    const notices: (ConfigNotice | null)[] = []
    s.onNotice((n) => notices.push(n))
    writeFileSync(file, '{ broken')
    await waitFor(() => notices.length === 1)
    expect(s.config).toEqual(defaultConfig())
    expect(readFileSync(file, 'utf8')).toBe('{ broken')
    writeFileSync(file, JSON.stringify({ activePresetId: 'lean' }))
    await waitFor(() => notices.length === 2)
    expect(notices[1]).toBeNull()
    expect(s.config.activePresetId).toBe('lean')
  })
})
