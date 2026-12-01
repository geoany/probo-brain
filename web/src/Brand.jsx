import { useEffect, useState } from 'react'

/*
 * The brand: a baby elephant sitting, drawn in one line, and the name with
 * "Brain" in blue. The elephant is the memory; the drawing is the same at
 * every size, only the stroke gets thicker on the favicon (web/public).
 */

/** The elephant, in `currentColor`. `anime` adds the classes the launch
    animation draws with (body, tail, ear, eye). */
export function Elephant ({ size = 24, anime = false, className = '' }) {
  const k = n => (anime ? n : undefined)
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} fill="none" aria-hidden="true" className={`elephant ${className}`}>
      <path className={k('t')} pathLength="1" d="M11 36 C8 36 6.5 38.5 7.5 41" stroke="currentColor" strokeWidth="3.6" strokeLinecap="round" />
      <path className={k('b')} pathLength="1" stroke="currentColor" strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round" d="M59.5 43.5 C60.5 47.5 58 50 55.5 48.5 C52 46 54 37 52 30 C50 21 43.5 15 34 15 C23.5 15 16.5 22 14.5 32 C10.5 38 10 47 16 51 C19 53 24 53 30 53 H32 V47 C35 48 38 48 40 47 V53 H47 V39 C48.5 38 50 37 51.5 36" />
      <path className={k('e')} pathLength="1" d="M37 21 C30 23 30 33 37.5 35" stroke="currentColor" strokeWidth="3.6" strokeLinecap="round" opacity=".7" />
      <circle className={k('eye')} cx="45.5" cy="24" r="2.1" fill="currentColor" />
    </svg>
  )
}

/** "Probo Brain", the second word in the accent colour. */
export function Nom ({ className = '' }) {
  return <span className={`nom-pb ${className}`}>Probo <b>Brain</b></span>
}

/*
 * The launch: the elephant traces itself (body, tail, ear), the eye appears,
 * the name unrolls, the ear flaps once. About two seconds, once per app start.
 * A tap or a key skips it; reduced motion skips it entirely. It never waits
 * for data: the app loads underneath.
 */
const DEJA = '__pbLancement'

export function Lancement () {
  const [etat, setEtat] = useState(() => {
    if (typeof window === 'undefined' || window[DEJA]) return 'fini'
    window[DEJA] = true
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return 'fini'
    return 'joue'
  })

  useEffect(() => {
    if (etat !== 'joue') return
    const partir = () => setEtat(e => (e === 'joue' ? 'sort' : e))
    const t = setTimeout(partir, 2100)
    addEventListener('pointerdown', partir, { once: true })
    addEventListener('keydown', partir, { once: true })
    return () => { clearTimeout(t); removeEventListener('pointerdown', partir); removeEventListener('keydown', partir) }
  }, [etat])

  useEffect(() => {
    if (etat !== 'sort') return
    const t = setTimeout(() => setEtat('fini'), 320)
    return () => clearTimeout(t)
  }, [etat])

  if (etat === 'fini') return null
  return (
    <div className={`lancement${etat === 'sort' ? ' sort' : ''}`} aria-hidden="true">
      <Elephant size={88} anime />
      <span className="lnom"><Nom /></span>
    </div>
  )
}
