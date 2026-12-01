// The stripe's preload: only the stripe's part of window.tt (api.d.ts).
import { contextBridge, ipcRenderer } from 'electron'
import type { StripeState } from '../core/stripe-state'
import type { TtApi } from './api'

const overlay: TtApi['overlay'] = {
  onState: (cb) => {
    ipcRenderer.on('overlay:state', (_e, state: StripeState) => cb(state))
  }
}

contextBridge.exposeInMainWorld('tt', { overlay })
