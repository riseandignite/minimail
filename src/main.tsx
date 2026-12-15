import '@fontsource-variable/instrument-sans'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { unlock } from './api'
import { App } from './App'
import { applyContrast, moreContrastOn } from './contrast'
import './styles.css'

applyContrast(moreContrastOn())

const root = document.getElementById('root')
if (!root) throw new Error('Missing #root element')

if (window.top !== window.self) {
  root.textContent = 'Minimail does not open inside another page. Open it in its own tab.'
  throw new Error('Minimail was opened inside a frame.')
}

window.addEventListener('hashchange', () => {
  void unlock().then((fresh) => {
    if (fresh) location.reload()
  })
})

void unlock().finally(() => {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
})
