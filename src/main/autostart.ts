// Start with Windows, via the per-user Run key (app.setLoginItemSettings). Only the installed app registers
// itself: a dev or e2e run would point Windows at electron.exe. It registers only once the user has said so (the
// welcome window or Settings; core/welcome.ts). The entry is written only when the setting
// differs from what Windows has, so turning the app off in Task Manager → Startup apps is respected.
// The uninstaller removes the entry (build/installer.nsh).

import { app } from 'electron'

export interface AutostartStatus {
  /** False outside the installed app. */
  supported: boolean
  /** Registered, but turned off in Task Manager → Startup apps. */
  blockedByWindows: boolean
}

export class Autostart {
  constructor(readonly supported: boolean) {}

  /** null: nothing chosen yet (core/welcome.ts: autostartEntry), so Windows' entry is left as it is. */
  apply(on: boolean | null): void {
    if (!this.supported || on === null) return
    if (app.getLoginItemSettings().openAtLogin !== on) app.setLoginItemSettings({ openAtLogin: on })
  }

  status(): AutostartStatus {
    if (!this.supported) return { supported: false, blockedByWindows: false }
    const s = app.getLoginItemSettings()
    return { supported: true, blockedByWindows: s.openAtLogin && s.executableWillLaunchAtLogin === false }
  }
}
