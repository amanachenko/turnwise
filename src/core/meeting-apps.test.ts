import { describe, expect, it } from 'vitest'
import { identifyApp, keyForExe, parseConsentStore } from './meeting-apps'

const ROOT =
  'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone'
const SAMPLE = [
  ROOT,
  '    Value    REG_SZ    Allow',
  '',
  `${ROOT}\\MSTeams_8wekyb3d8bbwe`,
  '    Value    REG_SZ    Allow',
  '    LastUsedTimeStart    REG_QWORD    0x1dd75e7c6a3e9ce',
  '    LastUsedTimeStop    REG_QWORD    0x0',
  '',
  `${ROOT}\\Microsoft.ScreenSketch_8wekyb3d8bbwe`,
  '    Value    REG_SZ    Prompt',
  '',
  `${ROOT}\\NonPackaged`,
  '    Value    REG_SZ    Allow',
  '',
  `${ROOT}\\NonPackaged\\C:#Program Files#Google#Chrome#Application#chrome.exe`,
  '    LastUsedTimeStart    REG_QWORD    0x1dd7387a0cb19ac',
  '    LastUsedTimeStop    REG_QWORD    0x1dd738ae002a6f5',
  ''
].join('\r\n')

describe('parseConsentStore', () => {
  const list = parseConsentStore(SAMPLE)

  it('lists app subkeys only (not the root or the NonPackaged container)', () => {
    expect(list.map((c) => c.key)).toEqual([
      'MSTeams_8wekyb3d8bbwe',
      'Microsoft.ScreenSketch_8wekyb3d8bbwe',
      'NonPackaged\\C:#Program Files#Google#Chrome#Application#chrome.exe'
    ])
  })

  it('active = started and stop time is zero', () => {
    expect(list.map((c) => c.active)).toEqual([true, false, false])
  })

  it('marks packaged vs desktop apps', () => {
    expect(list.map((c) => c.packaged)).toEqual([true, true, false])
  })

  it('reads FILETIME values', () => {
    expect(list[2]!.lastStop).toBe(0x1dd738ae002a6f5n)
  })
})

describe('keyForExe / identifyApp', () => {
  it('builds the NonPackaged key name for an exe', () => {
    expect(keyForExe('C:\\Apps\\Turnwise.exe')).toBe('NonPackaged\\C:#Apps#Turnwise.exe')
  })

  it.each([
    ['MSTeams_8wekyb3d8bbwe', 'teams'],
    ['NonPackaged\\C:#Program Files#Google#Chrome#Application#chrome.exe', 'chrome'],
    ['com.tinyspeck.slackdesktop_8yrtsj140pw4g', 'slack'],
    ['NonPackaged\\C:#Users#u#AppData#Roaming#Zoom#bin#Zoom.exe', 'zoom'],
    ['NonPackaged\\C:#Program Files (x86)#TeamViewer#TeamViewer.exe', 'teamviewer'],
    ['Microsoft.WindowsCamera_8wekyb3d8bbwe', null]
  ])('%s → %s', (key, app) => {
    expect(identifyApp(key)).toBe(app)
  })
})
