// Lets the audio page capture system output ("what the speakers play") via getDisplayMedia.
// The video track is required by the API; the page stops it immediately. Only the main frame of a page allowed the
// microphone (guard.ts: the audio page) gets an answer; any other request gets nothing.

import { desktopCapturer, session } from 'electron'
import { frameMayUseMedia } from './guard'

let requests = 0

/** Loopback requests so far, answered or not (e2e: none while the speaker sound is off). */
export const loopbackRequests = (): number => requests

export function enableLoopbackCapture(): void {
  session.defaultSession.setDisplayMediaRequestHandler(
    (request, callback) => {
      requests++
      if (!frameMayUseMedia(request.frame) || !request.audioRequested) {
        callback({})
        return
      }
      desktopCapturer
        .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
        .then((sources) => {
          const screen = sources[0]
          if (screen) callback({ video: screen, audio: 'loopback' })
          else callback({})
        })
        .catch(() => callback({}))
    },
    { useSystemPicker: false }
  )
}
