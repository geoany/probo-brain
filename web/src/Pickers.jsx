import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { IconLeft, IconRight, IconClose } from './Icons.jsx'

/**
 * The application's date and time choices, drawn here and nowhere
 * else.
 *
 * No native browser field (`prompt`, `<input type="time">`): they
 * come with each system's font, size and logic, and the `prompt`
 * window blocks the whole page. One single mechanism for everything:
 *
 *  - `Pop` is the shell. On a large screen it anchors under the element that
 *    opened it (above it if there is no room); on the phone it becomes
 *    a sheet laid at the bottom of the screen, where the thumb reaches. Escape or a
 *    click beside closes it.
 *  - `Calendrier` is a month's grid. It serves the top bar (going
 *    to a day) AND choosing a line's day: a single calendar in
 *    the application.
 *  - `ChoixJour` and `ChoixHeure` are the two contents put in it.
 */

const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre']
const DAYS = ['lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim']
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d) }
const plus = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d) }
const isPhone = () => window.matchMedia('(max-width: 860px)').matches

/* ------------------------------------------------------------------ */
/* The shell                                                           */
/* ------------------------------------------------------------------ */

export function Pop ({ ancre, titre, onClose, children, largeur = 280 }) {
  const ref = useRef(null)
  const [pos, setPos] = useState(null)
  const sheet = isPhone() || !ancre

  useLayoutEffect(() => {
    if (sheet || !ref.current) return
    const r = ancre
    const h = ref.current.offsetHeight
    const margin = 8
    const posLeft = Math.min(Math.max(margin, r.right - largeur), window.innerWidth - largeur - margin)
    const below = r.bottom + 6
    const top = below + h > window.innerHeight - margin ? Math.max(margin, r.top - h - 6) : below
    setPos({ left: posLeft, top })
  }, [ancre, sheet, largeur])

  useEffect(() => {
    const esc = e => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    const outside = e => { if (ref.current && !ref.current.contains(e.target)) onClose() }
    window.addEventListener('keydown', esc, true)
    // On the next tick: the click that opened the pop-up must not close it.
    const t = setTimeout(() => document.addEventListener('pointerdown', outside), 0)
    return () => {
      window.removeEventListener('keydown', esc, true)
      clearTimeout(t)
      document.removeEventListener('pointerdown', outside)
    }
  }, [onClose])

  const body = (
    <div
      ref={ref}
      className={`pop${sheet ? ' feuille' : ''}`}
      style={sheet ? undefined : { width: largeur, ...(pos || { visibility: 'hidden', left: 0, top: 0 }) }}
      role="dialog"
    >
      {titre
        ? (
          <div className="pop-tete">
            <span>{titre}</span>
            <button className="btn ico sm nu" onClick={onClose} title="Fermer (Échap)"><IconClose size={14} /></button>
          </div>
          )
        : null}
      {children}
    </div>
  )
  return sheet ? <div className="voile">{body}</div> : body
}

/* ------------------------------------------------------------------ */
/* The calendar                                                        */
/* ------------------------------------------------------------------ */

export function Calendrier ({ valeur, aujourdhui, onPick }) {
  const [month, setMonth] = useState(() => { const d = parse(valeur || aujourdhui); return new Date(d.getFullYear(), d.getMonth(), 1) })
  const offset = (new Date(month.getFullYear(), month.getMonth(), 1).getDay() + 6) % 7
  const dayCount = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()
  const cells = [
    ...Array.from({ length: offset }, () => null),
    ...Array.from({ length: dayCount }, (_, i) => iso(new Date(month.getFullYear(), month.getMonth(), i + 1)))
  ]
  return (
    <div className="cal">
      <div className="cal-tete">
        <button className="btn ico sm nu" onClick={() => setMonth(m => new Date(m.getFullYear(), m.getMonth() - 1, 1))} title="Mois précédent"><IconLeft size={14} /></button>
        <span>{MONTHS[month.getMonth()]} {month.getFullYear()}</span>
        <button className="btn ico sm nu" onClick={() => setMonth(m => new Date(m.getFullYear(), m.getMonth() + 1, 1))} title="Mois suivant"><IconRight size={14} /></button>
      </div>
      <div className="cal-grille">
        {DAYS.map(j => <span key={j} className="cal-dow">{j[0]}</span>)}
        {cells.map((d, i) => d
          ? (
            <button key={d} onClick={() => onPick(d)}
              className={`cal-j${d === aujourdhui ? ' auj' : ''}${d === valeur ? ' on' : ''}${d < aujourdhui ? ' passe' : ''}`}>
              {parse(d).getDate()}
            </button>
            )
          : <span key={`x${i}`} />)}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Choosing a line's day                                               */
/* ------------------------------------------------------------------ */

/**
 * Shortcuts first (today, tomorrow, Saturday, Monday, to be defined), the
 * month afterwards: nine times out of ten the line goes to one of the first
 * four. "À définir" takes the line out of the calendar, it is the same gesture
 * as the eighth cell of the day rail.
 */
export function ChoixJour ({ valeur, aujourdhui, onPick }) {
  const dow = (parse(aujourdhui).getDay() + 6) % 7
  const saturday = plus(aujourdhui, dow < 5 ? 5 - dow : 7 + 5 - dow)
  const monday = plus(aujourdhui, 7 - dow)
  const quick = [
    ['Aujourd\'hui', aujourdhui],
    ['Demain', plus(aujourdhui, 1)],
    ['Samedi', saturday],
    ['Lundi', monday]
  ]
  return (
    <div className="choix">
      <div className="puces">
        {quick.map(([label, d]) => (
          <button key={label} className={`btn sm${d === valeur ? ' on' : ''}`} onClick={() => onPick(d)}>{label}</button>
        ))}
        <button className={`btn sm${valeur === null ? ' on' : ''}`} onClick={() => onPick(null)}>À définir</button>
      </div>
      <Calendrier valeur={valeur} aujourdhui={aujourdhui} onPick={onPick} />
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Choosing a line's time                                              */
/* ------------------------------------------------------------------ */

const HOURS = Array.from({ length: 18 }, (_, i) => i + 6)   // 6h -> 23h
const MINUTES = [0, 15, 30, 45]
const DURATIONS = [[15, '15 min'], [30, '30 min'], [45, '45 min'], [60, '1 h'], [90, '1 h 30'], [120, '2 h']]
const timeText = (h, m) => (m ? `${h}h${String(m).padStart(2, '0')}` : `${h}h`)

/**
 * Three rows you touch, not a field you type into: the hour, the minutes,
 * the duration. Nothing leaves before "Valider": you can change your mind on
 * the time after choosing the duration. "Retirer" removes the slot, the line
 * stays where it is.
 */
export function ChoixHeure ({ debut, duree, onValider, onRetirer }) {
  const parsed = /^(\d{1,2}):(\d{2})$/.exec(debut || '')
  const [h, setH] = useState(parsed ? Number(parsed[1]) : null)
  const [m, setM] = useState(parsed ? Number(parsed[2]) : 0)
  const [d, setD] = useState(duree || 30)
  const submit = () => { if (h != null) onValider(`${h}:${String(m).padStart(2, '0')}`, d) }

  useEffect(() => {
    const k = e => { if (e.key === 'Enter') { e.preventDefault(); submit() } }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  })

  return (
    <div className="choix">
      <div className="choix-lib">Heure</div>
      <div className="grille6">
        {HOURS.map(x => (
          <button key={x} className={`btn sm${x === h ? ' on' : ''}`} onClick={() => setH(x)}>{x}h</button>
        ))}
      </div>
      <div className="choix-lib">Minutes</div>
      <div className="grille4">
        {MINUTES.map(x => (
          <button key={x} className={`btn sm${x === m ? ' on' : ''}`} onClick={() => setM(x)}>{String(x).padStart(2, '0')}</button>
        ))}
      </div>
      <div className="choix-lib">Durée</div>
      <div className="grille3">
        {DURATIONS.map(([x, label]) => (
          <button key={x} className={`btn sm${x === d ? ' on' : ''}`} onClick={() => setD(x)}>{label}</button>
        ))}
      </div>
      <div className="choix-bas">
        {debut ? <button className="btn" onClick={onRetirer}>Retirer l'heure</button> : <span />}
        <button className="btn prim" onClick={submit} disabled={h == null}>
          {h == null ? 'Choisis une heure' : `Valider ${timeText(h, m)}`}
        </button>
      </div>
    </div>
  )
}
