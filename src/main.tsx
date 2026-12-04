import '@fontsource-variable/instrument-sans'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { unlock } from './api'
import { App } from './App'
import './styles.css'

const root = document.getElementById('root')
if (!root) throw new Error('Missing #root element')

// Minimail never runs inside another page. A page that embedded it could lay
// its own picture over the buttons and trick you into pressing Send or Spam.
if (window.top !== window.self) {
  root.textContent = 'Minimail does not open inside another page. Open it in its own tab.'
  throw new Error('Minimail was opened inside a frame.')
}

// The link may also be opened in a tab that already shows Minimail, locked.
// Then only the part after # changes and the page does not load again, so it
// is loaded again here, now with the key. This listener is added before the
// interface's own, which therefore never sees a ticket in the address.
window.addEventListener('hashchange', () => {
  void unlock().then((fresh) => {
    if (fresh) location.reload()
  })
})

// The link that opened this page may carry a ticket for the key; the first
// request the interface makes already needs the key.
void unlock().finally(() => {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
})
