import { describe, expect, it } from 'vitest'
import { appsUsingMic } from './meeting-apps'
import { NoMicWatcher } from './mic-watcher'

describe('NoMicWatcher', () => {
  it('never sees an app using the mic, and says why', () => {
    const w = new NoMicWatcher('No watcher here.')
    let changes = 0
    w.onChange = () => changes++
    w.start()
    expect(w.method).toBe('off')
    expect(w.error).toBe('No watcher here.')
    expect(w.keys).toEqual([])
    expect(w.storeKeys).toBeNull()
    expect(w.isSelf('anything')).toBe(false)
    w.stop()
    expect(changes).toBe(0)
  })

  it('plays simulated keys (test runs), sorted, and goes back to none', () => {
    const w = new NoMicWatcher(null)
    let changes = 0
    w.onChange = () => changes++
    w.simulate(['NonPackaged\\C:#Apps#Telegram Desktop#Telegram.exe', 'MSTeams_8wekyb3d8bbwe'])
    expect(w.keys).toEqual(['MSTeams_8wekyb3d8bbwe', 'NonPackaged\\C:#Apps#Telegram Desktop#Telegram.exe'])
    expect(appsUsingMic(w.keys, (k) => w.isSelf(k))).toEqual(['teams', 'telegram'])
    expect(w.storeKeys).toBeNull()
    w.simulate(null)
    expect(w.keys).toEqual([])
    expect(changes).toBe(2)
  })
})
