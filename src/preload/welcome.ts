// The welcome window's preload: only its part of window.tt (api.d.ts).
import { contextBridge, ipcRenderer } from 'electron'
import type { TtApi } from './api'

const welcome: TtApi['welcome'] = {
  get: () => ipcRenderer.invoke('welcome:get'),
  ready: (height) => ipcRenderer.send('welcome:ready', height),
  answer: (choices) => ipcRenderer.send('welcome:answer', choices)
}

contextBridge.exposeInMainWorld('tt', { welcome })
