// The hidden audio page's preload: only its part of window.tt (api.d.ts).
import { contextBridge, ipcRenderer } from 'electron'
import type { AudioStart, TtApi } from './api'

const audio: TtApi['audio'] = {
  onStart: (cb) => {
    ipcRenderer.on('audio:start', (_e, opts: AudioStart) => cb(opts))
  },
  onStop: (cb) => {
    ipcRenderer.on('audio:stop', () => cb())
  },
  ready: () => ipcRenderer.send('audio:ready'),
  vad: (frames) => ipcRenderer.send('audio:vad', frames),
  status: (status) => ipcRenderer.send('audio:status', status),
  devices: (list) => ipcRenderer.send('audio:devices', list)
}

contextBridge.exposeInMainWorld('tt', { audio })
