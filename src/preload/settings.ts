// The settings window's preload: only its part of window.tt (api.d.ts).
import { contextBridge, ipcRenderer } from 'electron'
import type { VoiceLevel } from '../core/voice-mixer'
import type { SettingsSnapshot, TtApi } from './api'

const settings: TtApi['settings'] = {
  get: () => ipcRenderer.invoke('settings:get'),
  change: (change) => ipcRenderer.invoke('settings:change', change),
  preview: (speed) => ipcRenderer.invoke('settings:preview', speed),
  open: (what) => ipcRenderer.invoke('settings:open', what),
  listen: (on) => ipcRenderer.invoke('settings:listen', on),
  onSnapshot: (cb) => {
    ipcRenderer.on('settings:snapshot', (_e, snapshot: SettingsSnapshot) => cb(snapshot))
  },
  onLevel: (cb) => {
    ipcRenderer.on('settings:level', (_e, level: VoiceLevel) => cb(level))
  },
  onSection: (cb) => {
    ipcRenderer.on('settings:section', (_e, id: string) => cb(id))
  }
}

contextBridge.exposeInMainWorld('tt', { settings })
