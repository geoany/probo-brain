import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import { Lancement } from './Brand.jsx'
import './styles.css'
import './motion.css'

createRoot(document.getElementById('root')).render(<StrictMode><Lancement /><App /></StrictMode>)

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}))
}
