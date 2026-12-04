import '@fontsource-variable/instrument-sans'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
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

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
