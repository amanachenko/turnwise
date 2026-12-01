import { describe, expect, it } from 'vitest'
import { micChoice, platformWords } from './platform-words'

describe('platformWords', () => {
  it('Windows: the words the app has always shown', () => {
    expect(platformWords('win32')).toEqual({
      micDefaults: [
        { id: 'meeting', label: 'Same as the meeting app' },
        { id: 'communications', label: 'Windows communications device' },
        { id: 'default', label: 'Windows default device' }
      ],
      autostart: 'Start with Windows',
      autostartBlocked: 'Turned off in Task Manager → Startup apps. Turn it on there to start with Windows.',
      micBlocked: 'Windows is blocking microphone access for desktop apps (Settings → Privacy & security → Microphone).'
    })
  })

  it('macOS: no communications device, Open at login, System Settings for the microphone', () => {
    const w = platformWords('darwin')
    expect(w.micDefaults).toEqual([{ id: 'default', label: 'System default device' }])
    expect(w.autostart).toBe('Open at login')
    expect(w.autostartBlocked).toBeNull()
    expect(w.micBlocked).toContain('System Settings → Privacy & Security → Microphone')
  })

  it('Linux, and anything else: no communications device, Start at login', () => {
    for (const p of ['linux', 'freebsd']) {
      const w = platformWords(p)
      expect(w.micDefaults.map((d) => d.id)).toEqual(['default'])
      expect(w.autostart).toBe('Start at login')
      expect(w.autostartBlocked).toBeNull()
      expect(w.micBlocked).not.toContain('Windows')
    }
  })

  it('only Windows mentions Windows', () => {
    for (const p of ['darwin', 'linux']) expect(JSON.stringify(platformWords(p))).not.toContain('Windows')
  })
})

describe('micChoice', () => {
  it('keeps the saved microphone on Windows', () => {
    expect(micChoice('win32', 'meeting')).toBe('meeting')
    expect(micChoice('win32', 'communications')).toBe('communications')
    expect(micChoice('win32', 'default')).toBe('default')
    expect(micChoice('win32', 'abc123')).toBe('abc123')
  })

  it("elsewhere the default 'meeting' (and the old 'communications') stands for the default device; other choices stay", () => {
    for (const p of ['darwin', 'linux']) {
      expect(micChoice(p, 'meeting')).toBe('default')
      expect(micChoice(p, 'communications')).toBe('default')
      expect(micChoice(p, 'default')).toBe('default')
      expect(micChoice(p, 'abc123')).toBe('abc123')
    }
  })
})
