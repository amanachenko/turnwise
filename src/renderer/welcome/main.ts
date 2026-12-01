// The welcome window's page (core/welcome.ts). Main sends what to show; the page draws it, reports its height (main
// fits the window and shows it), and sends both choices when the button is pressed. Esc closes it without an answer.

import type { WelcomeInfo } from '../../core/welcome'

const api = window.tt.welcome
const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T

function render(info: WelcomeInfo): void {
  $('apps').textContent = info.apps
  $('autostart-label').textContent = info.autostartLabel
  $<HTMLInputElement>('autostart').checked = info.choices.autostart
  $<HTMLInputElement>('speaker-sound').checked = info.choices.speakerSound
  document.body.dataset.loaded = 'yes'
  // Measured once the fonts are in (no animation frame: the window is hidden until then, and hidden windows get
  // none). The body with its padding: the document's own height is never less than the window's.
  void document.fonts.ready.then(() => api.ready(Math.ceil(document.body.getBoundingClientRect().height)))
}

$('done').addEventListener('click', () =>
  api.answer({ autostart: $<HTMLInputElement>('autostart').checked, speakerSound: $<HTMLInputElement>('speaker-sound').checked })
)
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') window.close()
})

void api
  .get()
  .then((info) => info && render(info))
  .catch(() => {})
document.body.dataset.ready = 'yes'
