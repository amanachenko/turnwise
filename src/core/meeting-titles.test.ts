import { describe, expect, it } from 'vitest'
import { MeetingTitles, meetingNames, parseWindowReport, titleExes, TITLES_DECIDE_S, type AppWindow } from './meeting-titles'

// Titles shaped like the ones the meeting apps show, with made-up names.
const teams = (title: string): AppWindow => ({ exe: 'ms-teams.exe', title })
const chrome = (title: string): AppWindow => ({ exe: 'chrome.exe', title })
const edge = (title: string): AppWindow => ({ exe: 'msedge.exe', title })

describe('titleExes', () => {
  it("asks only for the apps whose titles name meetings, and only their exes", () => {
    expect(titleExes('teams')).toEqual(['ms-teams.exe'])
    expect(titleExes('chrome')).toEqual(['chrome.exe'])
    expect(titleExes('edge')).toEqual(['msedge.exe'])
    for (const app of ['zoom', 'slack', 'telegram', 'teamviewer', null] as const) expect(titleExes(app)).toEqual([])
  })
})

describe('parseWindowReport', () => {
  it("reads the helper's JSON, leaving out malformed entries", () => {
    expect(parseWindowReport('[{"exe":"MS-Teams.exe","title":"Weekly planning | Microsoft Teams"},{"exe":3},{"title":"x"}]')).toEqual([
      teams('Weekly planning | Microsoft Teams')
    ])
    expect(parseWindowReport('[]')).toEqual([])
    expect(parseWindowReport('{"exe":"a"}')).toBeNull()
    expect(parseWindowReport('nope')).toBeNull()
  })
})

describe('meetingNames: Teams', () => {
  it("a meeting window's name, before joining and after", () => {
    expect(meetingNames('teams', [teams('Meeting join | Weekly planning | Microsoft Teams')])).toEqual(['Weekly planning'])
    expect(meetingNames('teams', [teams('Weekly planning | Microsoft Teams')])).toEqual(['Weekly planning'])
    // A call with one person is named after them.
    expect(meetingNames('teams', [teams('Alex Kim | Microsoft Teams')])).toEqual(['Alex Kim'])
  })

  it("not the main window, the pre-join placeholder or the sharing bar", () => {
    const others = [
      teams('Chat | Weekly planning | Microsoft Teams'),
      teams('Activity | Microsoft Teams'),
      teams('Activity | Design | General Channel | Microsoft Teams'),
      teams('Chat | Microsoft Teams'),
      teams('Calendar | Microsoft Teams'),
      teams('Microsoft Teams'),
      teams('Meeting join | Microsoft Teams meeting | Microsoft Teams'),
      teams('Sharing control bar | Microsoft Teams')
    ]
    expect(meetingNames('teams', others)).toEqual([])
    expect(meetingNames('teams', [...others, teams('Weekly planning | Microsoft Teams')])).toEqual(['Weekly planning'])
  })

  it("only Teams' own windows, each name once", () => {
    expect(meetingNames('teams', [chrome('Weekly planning | Microsoft Teams'), teams('A | Microsoft Teams'), teams('A | Microsoft Teams')])).toEqual(['A'])
    expect(meetingNames('chrome', [teams('Weekly planning | Microsoft Teams')])).toEqual([])
  })
})

describe('meetingNames: Meet', () => {
  it("the tab's meeting name or code, in Chrome and in its picture-in-picture window", () => {
    expect(meetingNames('chrome', [chrome('Meet - Design review - Google Chrome')])).toEqual(['Design review'])
    expect(meetingNames('chrome', [chrome('Meet - abc-defg-hij - Google Chrome')])).toEqual(['abc-defg-hij'])
    expect(meetingNames('chrome', [chrome('Meet - Design review - Google Chrome'), chrome('Meet - Design review')])).toEqual(['Design review'])
    expect(meetingNames('chrome', [chrome('(2) Meet – Design review - Google Chrome')])).toEqual(['Design review'])
  })

  it("not Meet's own pages, other tabs or other browsers' windows", () => {
    expect(meetingNames('chrome', [chrome('Meet - Google Chrome'), chrome('Google Meet - Google Chrome'), chrome('Inbox - Mail - Google Chrome')])).toEqual([])
    expect(meetingNames('chrome', [edge('Meet - Design review - Work - Microsoft​ Edge')])).toEqual([])
  })

  it("Edge: without the profile's name and the other tabs' count", () => {
    expect(meetingNames('edge', [edge('Meet - Design review - Work - Microsoft​ Edge')])).toEqual(['Design review'])
    expect(meetingNames('edge', [edge('Meet - Design review and 3 more pages - Work - Microsoft​ Edge')])).toEqual(['Design review'])
    expect(meetingNames('edge', [edge('Meet - Work - Microsoft​ Edge'), edge('Google Meet - Work - Microsoft Edge')])).toEqual([])
  })

  it("other apps' titles name nothing", () => {
    expect(meetingNames('zoom', [{ exe: 'zoom.exe', title: 'Zoom Meeting' }])).toEqual([])
    expect(meetingNames(null, [teams('Weekly planning | Microsoft Teams')])).toEqual([])
  })
})

/** The titles as reports at these times (s), each holding until the next. */
const played = (...reports: [number, string[]][]): MeetingTitles => {
  const t = new MeetingTitles()
  for (const [at, names] of reports) t.see(at, names)
  return t
}

describe('MeetingTitles.verdict', () => {
  // As a short Teams call ended and the next meeting was joined 5 s later: the call's window closed as Teams let
  // go of the mic, and the next meeting's window opened as it took the mic back.
  it('Teams: the next meeting', () => {
    const titles = played([1800, ['Alex Kim']], [1874, []], [1879, ['Weekly planning']])
    expect(titles.verdict(1874.1, 1879.1, 1879.5)).toBe('wait')
    expect(titles.verdict(1874.1, 1879.1, 1879.1 + TITLES_DECIDE_S)).toBe('next')
  })

  // Meet: the tab's title went to Meet's own pages between the two meetings.
  it('Meet: the next meeting in the same tab', () => {
    const titles = played([0, ['Design review']], [1839, []], [1843, ['Planning sync']])
    expect(titles.verdict(1837, 1842.9, 1848)).toBe('next')
  })

  it('a rejoin or a device switch: a name from before comes back, the same meeting at once', () => {
    expect(played([0, ['Weekly planning']], [100, []], [104, ['Weekly planning']]).verdict(100.1, 103.9, 104.2)).toBe('same')
    // A device switch: the meeting window stays.
    expect(played([0, ['Weekly planning']]).verdict(100, 101, 101.2)).toBe('same')
    // A window from before that stays (a name that isn't a meeting, say a non-English Teams section) keeps one
    // meeting, even if another name shows.
    expect(played([0, ['Chat', 'Alex Kim']], [100, ['Chat']], [104, ['Chat', 'Weekly planning']]).verdict(100, 104, 110)).toBe('same')
  })

  it("titles that can't tell keep one meeting", () => {
    // No name before the gap (Zoom, or the Meet tab wasn't in front).
    expect(played([0, []], [104, ['Planning sync']]).verdict(100, 104, 110)).toBe('same')
    expect(new MeetingTitles().verdict(100, 104, 110)).toBe('same')
    // No name after it (Teams' placeholder before joining).
    expect(played([0, ['Weekly planning']], [100, []]).verdict(100, 104, 104 + TITLES_DECIDE_S)).toBe('same')
    expect(played([0, ['Weekly planning']], [100, []]).verdict(100, 104, 105)).toBe('wait')
  })

  it('the next meeting named in the gap counts once it shows after the app took the mic back', () => {
    const titles = played([0, ['Alex Kim']], [100.5, ['Weekly planning']])
    expect(titles.verdict(100.2, 104, 104 + TITLES_DECIDE_S)).toBe('next')
    // Already on screen before the app let go, it was part of that meeting's windows: one meeting.
    expect(played([0, ['Alex Kim']], [99, ['Alex Kim', 'Weekly planning']], [100.5, ['Weekly planning']]).verdict(100.2, 104, 110)).toBe('same')
  })

  it('names shown up to TITLES_BEFORE_S before the app let go count as the meeting\'s', () => {
    // Teams closed the window a moment before letting go.
    expect(played([0, ['Alex Kim']], [99.8, []], [104, ['Weekly planning']]).verdict(100, 104, 110)).toBe('next')
    // A name gone long before the gap isn't the meeting's.
    expect(played([0, ['Alex Kim']], [60, []], [104, ['Weekly planning']]).verdict(100, 104, 110)).toBe('same')
  })

  it('keeps about a minute of reports, and none after reset()', () => {
    const titles = played([0, ['Old']], [10, ['Weekly planning']])
    for (let t = 20; t <= 200; t += 10) titles.see(t, ['Weekly planning'])
    titles.see(201, [])
    titles.see(205, ['Planning sync'])
    expect(titles.verdict(201, 205, 211)).toBe('next')
    titles.reset()
    expect(titles.verdict(201, 205, 211)).toBe('same')
  })
})
