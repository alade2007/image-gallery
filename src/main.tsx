import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import Gallery from './Gallery.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Gallery />
  </StrictMode>,
)

requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    const loader = document.getElementById('app-loader')
    if (!loader) return
    loader.classList.add('is-hidden')
    window.setTimeout(() => loader.remove(), 300)
  })
})
