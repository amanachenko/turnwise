// The tray panel's preload: only its part of window.tt (api.d.ts).
import { contextBridge, ipcRenderer } from 'electron'
import type { PanelState } from '../core/panel'
import type { TtApi } from './api'

const panel: TtApi['panel'] = {
  onState: (cb) => {
    ipcRenderer.on('panel:state', (_e, state: PanelState) => cb(state))
  },
  onOpen: (cb) => {
    ipcRenderer.on('panel:open', (_e, state: PanelState) => cb(state))
  },
  opened: (height) => ipcRenderer.send('panel:opened', height),
  size: (height) => ipcRenderer.send('panel:size', height),
  act: (action) => ipcRenderer.send('panel:act', action)
}

contextBridge.exposeInMainWorld('tt', { panel })
