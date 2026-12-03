import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, bootToken, setToken, ouvrirEvenements, gesteNeuf, ecrituresFinies } from './api.js'
import Outliner from './Outliner.jsx'
import Chat from './Chat.jsx'
import ChatWidget from './ChatWidget.jsx'
import Kb from './Kb.jsx'
import Coffre from './Vault.jsx'
import Settings from './Settings.jsx'
import { CoffreProvider } from './vault-state.jsx'
import { Pop, Calendrier, ChoixJour, ChoixHeure } from './Pickers.jsx'
import { useTaskDrag } from './dragdrop.js'
import { patchLocal, supprimerLocal, deplacerLocal, insererLocal, recablerEnfants, opsUtiles, opsDecalage, opsIndentation } from './local.js'
import {
  IconWeek, IconToday, IconChat, IconCalendar, IconLeft, IconRight,
  IconPanelLeft, IconUndo, IconRedo, IconSun, IconMoon, IconReport, IconCadenas, IconReglages,
  IconOutdent, IconIndent, IconUp, IconDown, IconCheckbox, IconOptionnelle, IconNote,
  IconClock, IconTrash, IconGraph, IconClose
} from './Icons.jsx'
import { Elephant, Nom } from './Brand.jsx'
import * as fx from './fx.js'

/** The pages that animate between each other, in navigation order. */
const PAGES = ['day', 'week', 'inbox']

/** A line that counts in the day's progress: it has a box, it is not optional
    ("si j'ai le temps"), and it is not a calendar appointment. */
const isEssential = t => t.checkbox !== false && !t.optional && t.source !== 'gcal'

const DAY_LABEL = ['lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim']
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre']
const FULL = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche']


const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d) }
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d) }
const weekStart = s => addDays(s, -((parse(s).getDay() + 6) % 7))
const longDate = s => { const d = parse(s); return `${FULL[(d.getDay() + 6) % 7]} ${d.getDate()} ${MONTHS[d.getMonth()]}` }
const dayNum = s => parse(s).getDate()
const shortText = t => String(t?.content || '').replace(/[*_`#~]/g, '').trim().slice(0, 32) || 'ligne vide'

/**
 * The seven days offered to drop a line on, in Monday -> Sunday order.
 * A day's POSITION never moves, its number follows: a day already past
 * points to its next occurrence. The anchor is the week of the day being
 * viewed, not the current week's.
 */
const rollingDays = (shownDay, aujourdhui) => {
  const base = weekStart(shownDay || aujourdhui)
  return Array.from({ length: 7 }, (_, i) => {
    const d = addDays(base, i)
    return d < aujourdhui ? addDays(d, 7) : d
  })
}

/** Is text selected with the keyboard? A Ctrl+C must then copy that text. */
const hasSelection = () => {
  const s = window.getSelection?.()
  return !!s && String(s.toString()).trim() !== ''
}

/** A form field (the chat, the search) keeps its own Ctrl+Z. */
const isFormField = el => !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')

const store = {
  get: (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v) } catch { return d } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch {} }
}

/**
 * Reload when the server serves a newer version than the one running in this
 * tab. Never while typing, and only once.
 */
let reloadDone = false
async function freshVersion () {
  if (reloadDone) return
  if (document.activeElement?.isContentEditable) return
  try {
    const r = await fetch('/health', { cache: 'no-store' })
    const { build } = await r.json()
    if (!build) return
    const script = document.querySelector('script[src*="/assets/"]')?.getAttribute('src') || ''
    if (script && !script.includes(build.replace(/^assets\//, ''))) {
      reloadDone = true
      location.reload()
    }
  } catch {}
}

/** ?coffre=... in the address (the link sent on Telegram), read once then removed. */
let vaultParam = null
function vaultRequested () {
  if (vaultParam !== null) return vaultParam
  const u = new URL(location.href)
  vaultParam = u.searchParams.get('coffre') || ''
  if (vaultParam) {
    u.searchParams.delete('coffre')
    history.replaceState(null, '', u.pathname + (u.search || '') + u.hash)
  }
  return vaultParam
}

export default function App () {
  const [token, setTok] = useState(() => bootToken())
  // The opening screen is today's day.
  const [view, setViewRaw] = useState(() => vaultRequested() ? 'coffre' : 'day')   // week | day | inbox | chat | kb | coffre
  const [state, setState] = useState(null)
  /**
   * THE day being viewed, the only source of truth for navigation. The displayed
   * week follows from it (`weekStart(cursor)`); it is no longer a second state
   * that had to be kept in sync with the first: that mismatch is what showed an
   * empty day after a week change.
   */
  const [cursor, setCursorRaw] = useState(null)
  const [sideOpen, setSideOpen] = useState(() => store.get('agenda.side', true))
  const [chatOpen, setChatOpen] = useState(() => store.get('agenda.chat', window.innerWidth >= 1280))
  const [chatDock, setChatDock] = useState(() => store.get('agenda.chatDock', 'right'))
  const [chatWindow, setChatWindow] = useState(() => store.get('agenda.chatFenetre', null))
  const [theme, setTheme] = useState(() => store.get('agenda.theme', 'dark'))
  // The settings window, over whatever view is open, and its section kept from
  // one opening to the next. `direct`: opened on a given section (from the
  // vault), so a phone skips the column of sections.
  const [reglages, setReglages] = useState(() => ({ open: false, section: store.get('agenda.reglages', 'apparence'), direct: false }))
  const ouvrirReglages = section => setReglages(r => ({ open: true, section: section || r.section, direct: !!section }))
  const fermerReglages = useCallback(() => setReglages(r => ({ ...r, open: false })), [])
  const choisirReglage = section => { store.set('agenda.reglages', section); setReglages(r => ({ ...r, section })) }
  const [selection, setSelection] = useState(() => new Set())
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [toast, setToast] = useState('')
  // The open choice pop-up: { type: 'jour' | 'heure' | 'aller', task, ancre }.
  const [picker, setPicker] = useState(null)
  // A line is being edited: on the phone, the action bar is shown.
  const [editingLine, setEditingLine] = useState(false)
  const boardRef = useRef(null)
  const tmpId = useRef(0)
  const realIds = useRef(new Map())
  const file = useRef(Promise.resolve())
  const lastSel = useRef(null)
  const headSel = useRef(null)
  const actions = useRef({})
  const clip = useRef(null)

  /* Changing day or view animates the page (fx.js). The old page has to be
     captured just BEFORE the state changes, so every navigation goes through
     these two setters. A reload from the server uses the raw setter: it never
     changes the page. */
  const pageRef = useRef(null)
  const viewRef = useRef(view)
  viewRef.current = view
  const setCursor = useCallback(v => {
    if (PAGES.includes(viewRef.current)) fx.capturer(pageRef.current)
    setCursorRaw(v)
  }, [])
  const setView = useCallback(v => {
    if (PAGES.includes(viewRef.current)) fx.capturer(pageRef.current)
    setViewRaw(v)
    // Going somewhere closes the settings window.
    setReglages(r => r.open ? { ...r, open: false } : r)
  }, [])
  // A server refresh is under way: the lines it brings may unroll into place.
  const fromServer = useRef(false)
  const knownIds = useRef(null)
  // The line whose sub-lines are being opened.
  const opening = useRef(null)

  useEffect(() => store.set('agenda.side', sideOpen), [sideOpen])
  useEffect(() => store.set('agenda.chat', chatOpen), [chatOpen])
  useEffect(() => store.set('agenda.chatDock', chatDock), [chatDock])
  useEffect(() => store.set('agenda.chatFenetre', chatWindow), [chatWindow])
  useEffect(() => {
    store.set('agenda.theme', theme)
    document.documentElement.dataset.theme = theme
  }, [theme])

  const reload = useCallback(async (day) => {
    try {
      const s = await api.bootstrap(day)
      setState(s)
      setCursorRaw(c => c || s.today)
      setErr('')
    } catch (e) {
      setErr(e.message === 'unauthorized' ? 'unauthorized' : e.message)
    }
  }, [])

  useEffect(() => { reload() }, [token, reload])

  const evRef = useRef(null)
  const cursorRef = useRef(null)
  useEffect(() => { cursorRef.current = cursor }, [cursor])

  // Coming back to the foreground reloads: the assistant or another device may
  // have written in the meantime.
  useEffect(() => {
    const onReturn = () => {
      if (document.visibilityState !== 'visible') return
      evRef.current?.reveiller()
      if (!document.activeElement?.isContentEditable) {
        // What another device wrote meanwhile unrolls into place too.
        fromServer.current = true
        reload(cursorRef.current)
      }
      freshVersion()
    }
    document.addEventListener('visibilitychange', onReturn)
    window.addEventListener('focus', onReturn)
    return () => {
      document.removeEventListener('visibilitychange', onReturn)
      window.removeEventListener('focus', onReturn)
    }
  }, [reload])

  // The event stream: `refresh` when the database changed without the screen
  // knowing (agent, Google mirror, night job, Ctrl+Z done on another device).
  const ready = !!state
  useEffect(() => {
    if (!ready || evRef.current) return
    const ev = ouvrirEvenements((type) => {
      if (type === 'refresh' && !document.activeElement?.isContentEditable) {
        fromServer.current = true
        reload(cursorRef.current)
      }
    })
    evRef.current = ev
    return () => { ev.fermer(); evRef.current = null }
  }, [ready, reload])

  /* The week being viewed follows from the cursor. As soon as it differs from
     the one the screen has in memory, it is loaded; a response that arrives
     after another week change is discarded, otherwise two quick clicks would
     display the wrong week. The server always sends the current week AS WELL:
     today stays right, whatever week is displayed. */
  const semaine = cursor ? weekStart(cursor) : null
  useEffect(() => {
    if (!state || !semaine || semaine === state.weekStart) return
    let alive = true
    api.week(semaine)
      .then(w => { if (alive) setState(s => ({ ...s, week: w.week, weekStart: w.weekStart, today: w.today || s.today })) })
      .catch(e => { if (alive) setToast(`Semaine non chargée : ${e.message}`) })
    return () => { alive = false }
  }, [semaine, state?.weekStart])

  const goToday = useCallback(() => {
    setCursor(state.today)
    setView('day')
  }, [state?.today])

  // The week opens on today, never on an empty Monday.
  useEffect(() => {
    if (view !== 'week' || !boardRef.current) return
    const el = boardRef.current.querySelector('.col.today')
    if (el) el.scrollIntoView({ inline: 'center', block: 'nearest' })
  }, [view, state?.today, semaine])

  // The line being edited, for the phone's action bar. The DOM is read
  // directly: a new line changes id while it is being typed into.
  useEffect(() => {
    const sync = () => {
      const el = document.activeElement
      setEditingLine(!!el?.isContentEditable && !!el.closest?.('.orow[data-id]'))
    }
    const afterBlur = () => setTimeout(sync, 0)
    document.addEventListener('focusin', sync)
    document.addEventListener('focusout', afterBlur)
    return () => { document.removeEventListener('focusin', sync); document.removeEventListener('focusout', afterBlur) }
  }, [])

  /* ------------------------------------------------------------------ */
  /* Undo, redo                                                          */
  /* ------------------------------------------------------------------ */
  /* Ctrl+Z and Ctrl+Y no longer replay hand-written inverses in the page:   */
  /* each gesture goes to the server with its id, the database records what  */
  /* it changed, and the history (server/history.js) undoes or redoes it     */
  /* in one block. Hand gestures and agent turns alike.                      */
  const undoRedo = useCallback(async direction => {
    // The current typing goes first: it is the most recent gesture.
    if (document.activeElement?.isContentEditable) document.activeElement.blur()
    setBusy(true)
    try {
      await new Promise(r => setTimeout(r, 0))
      await file.current
      await ecrituresFinies()
      const r = direction === 'annuler' ? await api.annuler() : await api.refaire()
      if (!r.ok) { setToast(r.raison || 'Rien à faire'); return }
      setToast(`${direction === 'annuler' ? 'Annulé' : 'Rétabli'} : ${r.geste.label || 'le dernier geste'}`)
      await reload(cursorRef.current)
    } catch (e) {
      setToast(`${direction === 'annuler' ? 'Annulation' : 'Rétablissement'} impossible : ${e.message}`)
    } finally {
      setBusy(false)
    }
  }, [reload])

  useEffect(() => {
    const onKey = e => {
      // An open pop-up keeps the keyboard to itself (Enter, Escape).
      if (document.querySelector('.pop')) return
      const mod = e.ctrlKey || e.metaKey
      const k = e.key.toLowerCase()
      if (mod && !e.shiftKey && k === 'z' && !isFormField(e.target)) {
        e.preventDefault()
        undoRedo('annuler')
        return
      }
      if (mod && (k === 'y' || (e.shiftKey && k === 'z')) && !isFormField(e.target)) {
        e.preventDefault()
        undoRedo('refaire')
        return
      }
      if (mod && e.shiftKey && k === 'x') {
        e.preventDefault()
        actions.current.number?.()
      }
      if (e.key === 'Escape') actions.current.clearSelection?.()
      // Alt+O on a selection taken with the handle (no active field). From a
      // field, the outliner handles it.
      if (e.altKey && !mod && !e.shiftKey && (k === 'o' || e.code === 'KeyO') && selection.size &&
          !e.target?.isContentEditable && !isFormField(e.target)) {
        e.preventDefault()
        actions.current.basculerOptionnelle?.(null)
      }
      if (mod && !e.shiftKey && !e.altKey && (k === 'c' || k === 'x') && selection.size && !hasSelection()) {
        e.preventDefault()
        if (k === 'c') actions.current.copier?.()
        else actions.current.couper?.()
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && !e.target?.isContentEditable && !isFormField(e.target)) {
        if (actions.current.deleteSelection?.()) e.preventDefault()
      }
      // A selection taken with the handle leaves no active field: these gestures
      // then reached nobody. From a field, the outliner handles them.
      if (selection.size && !e.target?.isContentEditable && !isFormField(e.target)) {
        if (e.ctrlKey && !e.shiftKey && !e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          e.preventDefault()
          actions.current.decalerSelection?.(e.key === 'ArrowUp' ? -1 : 1)
        }
        if (e.key === 'Tab' && !mod && !e.altKey) {
          e.preventDefault()
          actions.current.indenterSelection?.(e.shiftKey ? -1 : 1)
        }
      }
      // j / k: next day, previous day (outside typing).
      if ((k === 'j' || k === 'k') && !mod && !e.altKey &&
          !e.target?.isContentEditable && !isFormField(e.target) && (view === 'day' || view === 'week')) {
        e.preventDefault()
        setCursor(c => addDays(c || state.today, k === 'j' ? 1 : -1))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [undoRedo, view, state?.today, selection])

  /* Pasting a batch goes through the `paste` event: it is the only moment when
     the system clipboard can be read. */
  useEffect(() => {
    const onPaste = e => {
      const p = clip.current
      if (!p) return
      const pasted = String(e.clipboardData?.getData('text/plain') || '').replace(/\r\n?/g, '\n').trim()
      if (pasted && pasted !== p.texte.trim()) return
      e.preventDefault()
      actions.current.coller?.()
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  }, [])

  useEffect(() => {
    if (!toast) return
    const id = setTimeout(() => setToast(''), 2600)
    return () => clearTimeout(id)
  }, [toast])

  /* The page transition: the captured old page leaves, the new one comes in.
     Going back in time, or to a view further left, mirrors it. */
  const lastNav = useRef(null)
  useLayoutEffect(() => {
    const prev = lastNav.current
    lastNav.current = { view, cursor }
    if (!prev || !prev.cursor || !cursor || (prev.view === view && prev.cursor === cursor) || !PAGES.includes(view)) {
      fx.oublierCapture()
      return
    }
    // In the week view, a day change inside the same week changes nothing on screen.
    if (view === 'week' && prev.view === 'week' && weekStart(prev.cursor) === weekStart(cursor)) {
      fx.oublierCapture()
      return
    }
    const sens = prev.view !== view
      ? (PAGES.indexOf(view) >= PAGES.indexOf(prev.view) ? 1 : -1)
      : (cursor >= prev.cursor ? 1 : -1)
    fx.jouer(pageRef.current, sens, view === 'week' ? '.col' : '.zh h2, .zh .meta, .zh .prog, .zsec, .orow, .oadd')
    if (view === 'day') fx.repere(pageRef.current?.querySelector('.repere'), sens)
  }, [view, cursor])

  /* Lines that appear from elsewhere (the assistant, an MCP client, another
     device) unroll into place: only after a refresh pushed by the server, only
     on a day that was already loaded, never for a line created here. */
  useLayoutEffect(() => {
    if (!state) return
    const now = new Map()
    for (const [d, list] of Object.entries(state.week || {})) now.set(d, new Set(list.map(t => t.id)))
    now.set('inbox', new Set((state.inbox || []).map(t => t.id)))
    const before = knownIds.current
    knownIds.current = now
    if (!fromServer.current || !before) return
    fromServer.current = false
    const local = new Set(realIds.current.values())
    for (const [d, ids] of now) {
      const old = before.get(d)
      if (!old) continue
      for (const id of ids) {
        if (id < 0 || old.has(id) || local.has(id)) continue
        fx.arrivee(document.querySelector(`.orow[data-id="${id}"]`))
      }
    }
  }, [state])

  /* Sub-lines opened under their parent slide down into place. */
  useLayoutEffect(() => {
    const id = opening.current
    if (id == null) return
    opening.current = null
    const row = document.querySelector(`.orow[data-id="${id}"]`)
    if (!row) return
    const depth = Number(row.style.getPropertyValue('--prof') || 0)
    const kids = []
    for (let n = row.nextElementSibling; n && n.classList.contains('orow'); n = n.nextElementSibling) {
      if (Number(n.style.getPropertyValue('--prof') || 0) <= depth) break
      kids.push(n)
    }
    fx.deplier(kids)
  }, [state])

  const { drag, grab } = useTaskDrag({
    onTap: useCallback((id, mods) => actions.current.select?.(id, mods), []),
    onDrop: useCallback((id, cible, extra) => actions.current.dropTask?.(id, cible, extra), []),
    onPaint: useCallback((ids) => actions.current.paint?.(ids), [])
  })

  if (err === 'unauthorized') return <TokenGate onSet={t => { setToken(t); setTok(t); setErr('') }} />
  if (!state && err) {
    return (
      <div className="boot err">
        <p>Impossible de charger l'agenda.</p>
        <p className="boot-detail">{err}</p>
        <button className="btn" onClick={() => { setErr(''); reload(cursor) }}>Réessayer</button>
      </div>
    )
  }
  if (!state || !cursor) return <div className="boot">chargement…</div>

  const days = Array.from({ length: 7 }, (_, i) => addDays(semaine, i))
  const daysRail = rollingDays(cursor, state.today)
  const dayTasks = d => state.week[d] || []
  const allTasks = () => [...Object.values(state.week).flat(), ...state.inbox]
  const find = id => allTasks().find(t => t.id === id)
  const listOf = t => (t.day ? dayTasks(t.day) : state.inbox)

  /* ------------------------------------------------------------------ */
  /* The screen never shows a wait                                       */
  /* ------------------------------------------------------------------ */
  /* The gesture is applied to the local copy, the server call goes behind it */
  /* and nothing is reloaded on success. Reloading only happens when the      */
  /* write failed (the screen lies) or when coming back to the foreground.    */
  const applyNow = (mutation, appel, quoi = 'Action') => {
    setState(mutation)
    ;(async () => {
      try {
        await appel()
      } catch (e) {
        setToast(`${quoi} non enregistrée : ${e.message}`)
        await reload(cursor)
      }
    })()
  }

  const run = async fn => { setBusy(true); try { await fn() } finally { setBusy(false); await reload(cursor) } }

  /** The real id of a line just created (temporary negative number). */
  const realId = async id => {
    if (id == null) return null
    if (id >= 0) return id
    await file.current
    return realIds.current.get(id) ?? null
  }

  /**
   * Change fields of a line. Each call is a history gesture, unless the
   * caller provides one (a batch = a gesture) or passes `null` (collapsing,
   * a mere display comfort, is not undoable).
   */
  /* Checking a line: a square wave leaves its box; an optional line gives a
     bonus; the last line to check of a day wins the day. */
  const celebrate = t => {
    const box = document.querySelector(`.orow[data-id="${t.id}"] .cb`)
    fx.onde(box)
    if (!t.day || t.source === 'gcal') return
    const after = dayTasks(t.day).map(x => (x.id === t.id ? { ...x, checked: true } : x))
    requestAnimationFrame(() => {
      if (t.optional) {
        const lit = document.querySelectorAll(`[data-day="${t.day}"] .prog i.bonus.on`)
        fx.bonus(box, lit[lit.length - 1])
        return
      }
      const ess = after.filter(isEssential)
      if (ess.length && ess.every(x => x.checked)) {
        fx.journeeReussie(document.querySelector('.main'), document.querySelector(`[data-day="${t.day}"] .prog`))
      }
    })
  }

  const patch = (id, p, g) => {
    const before = find(id)
    if (p.checked === true && before && !before.checked) celebrate(before)
    const quoi = 'checked' in p ? (p.checked ? 'coché' : 'décoché')
      : 'optional' in p ? (p.optional ? 'optionnelle' : 'plus optionnelle')
        : 'note' in p ? 'note'
        : 'checkbox' in p ? 'case à cocher'
          : 'startAt' in p ? 'heure'
            : 'texte'
    const geste = g === undefined ? gesteNeuf(`${quoi} « ${shortText(before)} »`) : g
    return applyNow(
      s => patchLocal(s, id, p),
      async () => {
        const r = await realId(id)
        if (!r) return
        await api.update(r, p, geste || undefined)
      },
      'Modification'
    )
  }

  /**
   * Alt+O, the "optionnelle" button of the selection bar and of the phone bar.
   * The selection takes precedence over the current line, as for the other batch
   * gestures. If all picked lines are already optional, the gesture turns them
   * back into normal lines; otherwise they all become optional. One batch = one
   * gesture. A calendar appointment is never optional: its date is not there.
   */
  const basculerOptionnelle = id => {
    const ids = selection.size ? [...selection] : [id]
    const lines = ids.map(find).filter(t => t && t.source !== 'gcal')
    if (!lines.length) return
    const valeur = !lines.every(t => t.optional)
    const g = gesteNeuf(lines.length > 1
      ? `${valeur ? 'optionnelles' : 'plus optionnelles'} : ${lines.length} lignes`
      : `${valeur ? 'optionnelle' : 'plus optionnelle'} « ${shortText(lines[0])} »`)
    for (const t of lines) patch(t.id, { optional: valeur }, g)
  }
  actions.current.basculerOptionnelle = basculerOptionnelle

  /** Deletes the line and its descendants (the server moves it to the trash). */
  const del = (task, g) => {
    const t = typeof task === 'object' ? task : find(task)
    if (!t) return
    const geste = g || gesteNeuf(`suppression de « ${shortText(t)} »`)
    return applyNow(
      s => supprimerLocal(s, t.id),
      async () => { const r = await realId(t.id); if (r) await api.remove(r, geste) },
      'Suppression'
    )
  }

  /** Deletes the roots of the selection, not each child separately. */
  const deleteSelection = () => {
    if (!selection.size) return false
    if (document.activeElement?.isContentEditable) return false
    const ids = batchRoots([...selection])
    if (!ids.length) return false
    const g = gesteNeuf(`suppression de ${ids.length} ligne(s)`)
    for (const id of ids) {
      const t = find(id)
      if (t) del(t, g)
    }
    setSelection(new Set())
    return true
  }
  actions.current.deleteSelection = deleteSelection

  const lastSibling = (day, parentId, except) => {
    const list = day ? dayTasks(day) : state.inbox
    const siblings = list.filter(x => (x.parentId ?? null) === (parentId ?? null) && x.id !== except)
    return siblings.length ? siblings[siblings.length - 1].id : null
  }

  const move = (id, day, parentId, g) => {
    const before = find(id)
    const geste = g || gesteNeuf(`déplacement de « ${shortText(before)} »`)
    const cible = { day, parentId: parentId ?? null, afterId: lastSibling(day, parentId, id) }
    return applyNow(
      // Dropping a line without a date clears its rollover history, like the server.
      s => patchLocal(deplacerLocal(s, id, cible), id, day == null ? { movedFrom: null, moveCount: 0 } : { movedFrom: null }),
      async () => {
        const [i, pa] = await Promise.all([realId(id), realId(parentId)])
        if (!i) return
        // The server may file the line into the same-named box on the arrival
        // day, or merge a group: the screen then realigns on it.
        const r = await api.move(i, day, pa, geste)
        if (r && (r.id !== i || (parentId === undefined && (r.parentId ?? null) !== null))) await reload(cursor)
      },
      'Déplacement'
    )
  }

  /** New line: it exists and takes the cursor before any server call. */
  const create = ({ afterId, day, parentId, optional = false }) => {
    const uid = --tmpId.current
    const dayValue = day === undefined ? cursor : day
    setState(s => insererLocal(s, { uid, day: dayValue, afterId, parentId, optional }))
    window.__agendaFocus = uid
    const geste = gesteNeuf('ajout d\'une ligne')
    file.current = file.current.then(async () => {
      const toReal = x => (x == null ? null : x < 0 ? realIds.current.get(x) ?? null : x)
      const t = await api.create({ afterId: toReal(afterId), day: dayValue, parentId: toReal(parentId), ...(optional ? { optional: true } : {}) }, geste)
      realIds.current.set(uid, t.id)
      setState(s => patchLocal(s, uid, { id: t.id }))
    }).catch(async e => {
      setToast(`Ligne non enregistrée : ${e.message}`)
      await reload(cursor)
    })
  }

  /**
   * At the keyboard, the selection wins: as long as lines are picked, those are
   * the ones that move, wherever the cursor sits.
   */
  const keyboardBatch = id => batchRoots(selection.size ? [...selection] : [id])

  /** With the handle, the selection is only carried by grabbing one of its lines. */
  const carriedBatch = id => (selection.has(id) && selection.size > 1 ? batchRoots([...selection]) : [id])

  /** The cursor stays on its line: moving the node in the DOM makes it jump. */
  const keepCursor = id => {
    if (document.activeElement?.isContentEditable) window.__agendaFocus = id
  }

  /** Tab / Shift+Tab, on the line or on the batch. */
  const indent = (t, dir, { seule = false } = {}) => {
    const lot = seule ? batchRoots([t.id]) : keyboardBatch(t.id)
    if (!lot.length) return
    keepCursor(t.id)
    const verb = dir > 0 ? 'indentation' : 'désindentation'
    dropBatch(opsIndentation(state, lot, dir), lot.length > 1 ? `${verb} de ${lot.length} lignes` : `${verb} de « ${shortText(find(lot[0]))} »`)
  }

  /** Ctrl+Up / Ctrl+Down, on the line or on the batch. */
  const stepMove = (id, dir) => {
    keepCursor(id)
    dropBatch(opsDecalage(state, keyboardBatch(id), dir))
  }

  /** The same gestures without a line being edited: global keyboard, selection bar. */
  const decalerSelection = dir => {
    const [id] = batchRoots([...selection])
    if (id != null) stepMove(id, dir)
  }
  const indenterSelection = dir => {
    const [id] = batchRoots([...selection])
    if (id != null) indent(find(id), dir)
  }
  actions.current.decalerSelection = decalerSelection
  actions.current.indenterSelection = indenterSelection

  /* ------------------------------------------------------------------ */
  /* Multi-selection and numbering                                       */
  /* ------------------------------------------------------------------ */
  actions.current.clearSelection = () => setSelection(new Set())

  const select = (id, { range, toggle } = {}) => {
    const t = find(id)
    if (!t) return
    const anchor = lastSel.current
    setSelection(prev => {
      const next = new Set(prev)
      if (range && anchor != null) {
        const list = listOf(t)
        const a = list.findIndex(x => x.id === anchor)
        const b = list.findIndex(x => x.id === id)
        if (a >= 0 && b >= 0) {
          for (let i = Math.min(a, b); i <= Math.max(a, b); i++) next.add(list[i].id)
          return next
        }
      }
      if (toggle) { next.has(id) ? next.delete(id) : next.add(id) } else if (next.has(id) && next.size === 1) next.clear()
      else { if (!toggle) next.clear(); next.add(id) }
      return next
    })
    lastSel.current = id
    headSel.current = null
  }
  actions.current.select = select

  /**
   * Shift+Up / Shift+Down: the anchor stays, the head moves one line per press
   * and comes back if you go the other way. `order` is the displayed list,
   * without what a collapsed branch hides.
   */
  const extend = (id, dir, order) => {
    const continuing = selection.size > 0 && order.includes(lastSel.current)
    const ancre = continuing ? lastSel.current : id
    const head = continuing && order.includes(headSel.current) ? headSel.current : ancre
    const i = Math.min(order.length - 1, Math.max(0, order.indexOf(head) + dir))
    const a = order.indexOf(ancre)
    lastSel.current = ancre
    headSel.current = order[i]
    setSelection(new Set(order.slice(Math.min(a, i), Math.max(a, i) + 1)))
  }

  const paint = ids => {
    const next = new Set(ids.filter(id => find(id)))
    if (!next.size) return
    setSelection(next)
    lastSel.current = ids[ids.length - 1]
    headSel.current = null
  }
  actions.current.paint = paint

  /** Formats all selected lines at once: a single gesture. */
  const wrapSelection = marker => {
    const lines = [...selection].map(find).filter(t => t && t.content != null)
    if (!lines.length) return
    const g = gesteNeuf(`${marker === '**' ? 'gras' : 'italique'} sur ${lines.length} ligne(s)`)
    for (const t of lines) {
      const bare = t.content.replace(/^\s*\d+[.)]\s+/, '')
      const prefix = t.content.slice(0, t.content.length - bare.length)
      // The same marker is first removed inside, otherwise a word already in
      // bold would stay thin inside a sentence switched to bold.
      const cleaned = marker === '**' ? bare.replace(/\*\*/g, '') : bare.replace(/(?<!\*)\*(?!\*)/g, '')
      const already = bare.startsWith(marker) && bare.endsWith(marker)
      patch(t.id, { content: prefix + (already ? cleaned : `${marker}${cleaned}${marker}`) }, g)
    }
    setToast(`${lines.length} ligne(s) mise(s) en forme`)
  }

  const numberSelection = async () => {
    if (!selection.size) { setToast('Sélectionne des lignes avec un appui sur leur poignée'); return }
    const first = find([...selection][0])
    const list = first ? listOf(first) : []
    const ids = list.filter(t => selection.has(t.id)).map(t => t.id)
    await run(() => api.number(ids, 1, gesteNeuf(`numérotation de ${ids.length} ligne(s)`)))
    setToast(`${ids.length} ligne(s) numérotée(s)`)
  }
  actions.current.number = numberSelection

  const reorder = (id, opts, g) => {
    const before = find(id)
    const geste = g || gesteNeuf(`déplacement de « ${shortText(before)} »`)
    return applyNow(
      s => opts.day === null
        ? patchLocal(deplacerLocal(s, id, opts), id, { movedFrom: null, moveCount: 0 })
        : deplacerLocal(s, id, opts),
      async () => {
        const [i, pa, af] = await Promise.all([realId(id), realId(opts.parentId), realId(opts.afterId)])
        if (i) await api.reorder(i, { ...opts, parentId: pa, afterId: af }, geste)
      },
      'Déplacement'
    )
  }

  /** The roots of a batch; Google appointments are excluded. */
  const batchRoots = ids => {
    const set = new Set(ids)
    const out = []
    for (const t of allTasks()) {
      if (!set.has(t.id) || t.source === 'gcal') continue
      let p = t.parentId
      let sous = false
      while (p) {
        if (set.has(p)) { sous = true; break }
        p = find(p)?.parentId
      }
      if (!sous) out.push(t.id)
    }
    return out
  }

  /** A batch of moves: one screen mutation, one gesture, the calls queued. */
  const dropBatch = (ops, titre) => {
    // A line dropped where it already is does not move, and leaves nothing in
    // the history: a Ctrl+Z that changes nothing would be a lost gesture.
    const useful = opsUtiles(state, ops)
    if (!useful.length) return
    const g = gesteNeuf(titre || (useful.length > 1 ? `déplacement de ${useful.length} lignes` : `déplacement de « ${shortText(find(useful[0].id))} »`))
    setState(s => {
      let n = s
      for (const op of useful) {
        n = op.day === null
          ? patchLocal(deplacerLocal(n, op.id, op), op.id, { movedFrom: null, moveCount: 0 })
          : deplacerLocal(n, op.id, op)
      }
      return n
    })
    ;(async () => {
      try {
        for (const op of useful) {
          const [i, pa, af] = await Promise.all([realId(op.id), realId(op.parentId), realId(op.afterId)])
          if (i) await api.reorder(i, { ...op, parentId: pa, afterId: af }, g)
        }
      } catch (e) {
        setToast(`Déplacement non enregistré : ${e.message}`)
        await reload(cursor)
      }
    })()
  }

  /** Applies the drop of a line carried by the handle. */
  const dropTask = (id, cible, extra) => {
    if (!cible || cible.type === 'self') return
    const raw = extra?.aussi?.length
      ? extra.aussi
      : carriedBatch(id)
    const lot = batchRoots(raw.includes(id) ? raw : [id, ...raw])
    if (!lot.length) lot.push(id)

    if (cible.type === 'day') {
      const dayValue = cible.day === 'rien' ? null : cible.day
      const items = dayValue ? dayTasks(dayValue) : state.inbox
      const roots = items.filter(t => (t.parentId ?? null) === null && !lot.includes(t.id))
      let after = roots.length ? roots[roots.length - 1].id : null
      const ops = []
      for (const i of lot) {
        ops.push({ id: i, parentId: null, afterId: after === i ? null : after, day: dayValue })
        after = i
      }
      return dropBatch(ops)
    }
    const t = find(cible.id)
    if (!t || lot.includes(t.id) || lot.some(i => isDescendantOf(t.id, i))) return
    const list = listOf(t)
    let parentId
    let after
    if (cible.mode === 'child') {
      const kids = list.filter(x => x.parentId === t.id && !lot.includes(x.id))
      parentId = t.id
      after = kids.length ? kids[kids.length - 1].id : null
    } else if (cible.mode === 'after' && !t.collapsed && list.some(x => x.parentId === t.id)) {
      // The line is drawn between the parent and its first child: so it is the
      // head of the group, not the end of the branch. Without that, no drop on
      // the parent could put a line as the first sub-task.
      parentId = t.id
      after = null
    } else if (cible.mode === 'after') {
      parentId = t.parentId ?? null
      after = t.id
    } else {
      parentId = t.parentId ?? null
      const idx = list.findIndex(x => x.id === t.id)
      after = null
      for (let i = idx - 1; i >= 0; i--) {
        if ((list[i].parentId ?? null) === parentId && !lot.includes(list[i].id)) { after = list[i].id; break }
      }
    }
    const ops = []
    for (const i of lot) {
      ops.push({ id: i, parentId, afterId: after, day: t.day })
      after = i
    }
    return dropBatch(ops)
  }
  actions.current.dropTask = dropTask

  /* ------------------------------------------------------------------ */
  /* Copy, cut, paste a batch of lines                                   */
  /* ------------------------------------------------------------------ */
  /* The batch keeps its SHAPE in an internal clipboard, and its TEXT also
     goes to the system clipboard, one task per line. */

  const subtreeOf = t => {
    const list = t.day ? dayTasks(t.day) : state.inbox
    const enfants = list.filter(x => x.parentId === t.id).map(subtreeOf)
    return {
      content: t.content || '',
      note: t.note || '',
      checkbox: !!t.checkbox,
      optional: !!t.optional,
      checked: !!t.checked,
      startAt: t.startAt || null,
      durationMin: t.durationMin || null,
      enfants
    }
  }

  const textOfBatch = lot => {
    const lines = []
    const descend = (n, indentLevel) => {
      const bare = String(n.content || '')
        .replace(/^\s*#{1,6}\s+/, '')
        .replace(/\*\*|__|`|~~/g, '')
        .replace(/(?<!\*)\*(?!\*)/g, '')
        .trim()
      lines.push('  '.repeat(indentLevel) + bare)
      for (const c of n.enfants) descend(c, indentLevel + 1)
    }
    for (const n of lot) descend(n, 0)
    return lines.join('\n')
  }

  const copySelection = () => {
    if (!selection.size) return { n: 0, ecriture: Promise.resolve(false) }
    const lot = batchRoots([...selection]).map(find).filter(Boolean).map(subtreeOf)
    if (!lot.length) return { n: 0, ecriture: Promise.resolve(false) }
    const texte = textOfBatch(lot)
    clip.current = { lot, texte, n: lot.length }
    const ecriture = navigator.clipboard?.writeText
      ? navigator.clipboard.writeText(texte).then(() => true, () => false)
      : Promise.resolve(false)
    return { n: lot.length, ecriture }
  }

  const clipboardWord = pose => pose ? ', texte dans le presse-papiers' : ' (presse-papiers du système indisponible ici)'

  const copier = async () => {
    const { n, ecriture } = copySelection()
    if (!n) { setToast('Rien à copier : rien de sélectionné, ou que des rendez-vous du calendrier'); return }
    setToast(`${n} ligne(s) copiée(s)${clipboardWord(await ecriture)}`)
  }

  const couper = async () => {
    const { n, ecriture } = copySelection()
    if (!n) { setToast('Rien à couper : rien de sélectionné, ou que des rendez-vous du calendrier'); return }
    deleteSelection()
    setToast(`${n} ligne(s) coupée(s)${clipboardWord(await ecriture)}`)
  }

  /** Where a paste lands: under the picked line if it is in view, otherwise
      in the displayed day. */
  const pasteSpot = () => {
    const ids = batchRoots([...selection])
    const sous = ids.length ? find(ids[ids.length - 1]) : null
    const shownDay = view === 'inbox' ? null : cursor
    const inView = !!sous && (view === 'week' || sous.day === shownDay)
    if (inView) return { day: sous.day, parentId: sous.id, afterId: null, sous }
    return { day: shownDay, parentId: null, afterId: null, sous: null }
  }

  /** Pastes the batch: a single gesture, all creations in the queue. */
  const coller = () => {
    const p = clip.current
    if (!p || !p.lot.length) { setToast('Rien à coller'); return false }
    const cible = pasteSpot()
    const expand = !!cible.sous?.collapsed && cible.parentId
    const g = gesteNeuf(`collage de ${p.lot.length} ligne(s)`)

    const plan = []
    const walk = (nodes, parent) => {
      let prec = null
      for (const n of nodes) {
        const uid = --tmpId.current
        plan.push({ n, uid, parent, prec })
        walk(n.enfants, uid)
        prec = uid
      }
    }
    walk(p.lot, null)

    setState(s => {
      let out = expand ? patchLocal(s, cible.parentId, { collapsed: false }) : s
      for (const e of plan) {
        out = insererLocal(out, {
          uid: e.uid,
          day: cible.day,
          parentId: e.parent == null ? cible.parentId : e.parent,
          afterId: e.prec == null ? (e.parent == null ? cible.afterId : null) : e.prec
        })
        out = patchLocal(out, e.uid, {
          content: e.n.content,
          note: e.n.note,
          checkbox: e.n.checkbox,
          optional: !!e.n.optional,
          checked: e.n.checked,
          ...(e.n.startAt ? { startAt: e.n.startAt, durationMin: e.n.durationMin || 30 } : {})
        })
      }
      return out
    })

    file.current = file.current.then(async () => {
      const toReal = x => (x == null ? null : x < 0 ? realIds.current.get(x) ?? null : x)
      if (expand) await api.update(cible.parentId, { collapsed: false })
      for (const e of plan) {
        const t = await api.create({
          afterId: e.prec == null ? toReal(cible.afterId) : toReal(e.prec),
          day: cible.day,
          parentId: e.parent == null ? cible.parentId : toReal(e.parent)
        }, g)
        realIds.current.set(e.uid, t.id)
        const fields = {}
        if (e.n.content) fields.content = e.n.content
        if (e.n.note) fields.note = e.n.note
        if (e.n.startAt) { fields.startAt = e.n.startAt; fields.durationMin = e.n.durationMin || 30 }
        if (e.n.checked) fields.checked = true
        if (!e.n.checkbox) fields.checkbox = false
        if (e.n.optional) fields.optional = true
        if (Object.keys(fields).length) await api.update(t.id, fields, g)
        setState(s => recablerEnfants(patchLocal(s, e.uid, { id: t.id }), e.uid, t.id))
      }
    }).catch(async e => {
      setToast(`Collage non enregistré : ${e.message}`)
      await reload(cursor)
    })
    setToast(`${plan.length} ligne(s) collée(s)`)
    return true
  }
  actions.current.copier = copier
  actions.current.couper = couper
  actions.current.coller = coller

  /** A line cannot land inside its own descendants. */
  const isDescendantOf = (id, ancestor) => {
    let node = find(id)
    let guard = 0
    while (node?.parentId && guard++ < 50) {
      if (node.parentId === ancestor) return true
      node = find(node.parentId)
    }
    return false
  }

  // A carried line, or its descendants, is not a target: dropping there would
  // do nothing, so the line must not promise it.
  const carried = drag ? carriedBatch(drag.id) : []
  const dropHint = drag?.cible?.type === 'row' &&
    !carried.some(i => i === drag.cible.id || isDescendantOf(drag.cible.id, i)) ? drag.cible : null
  const dropDay = drag?.cible?.type === 'day' ? drag.cible.day : null

  /* ------------------------------------------------------------------ */
  /* The day and time of a line: the home-made pop-ups                   */
  /* ------------------------------------------------------------------ */

  /** Ctrl+K, a line's calendar button, the phone bar. */
  const pickDay = (t, ancre) => setPicker({ type: 'jour', task: t, ancre: ancre || null })
  /** Ctrl+Shift+K, the clock button, the time pill. */
  const pickTime = (t, ancre) => setPicker({ type: 'heure', task: t, ancre: ancre || null })

  /** A line sent to "À définir" from a day folds and flies to its entry. */
  const flyToInbox = id => {
    const row = document.querySelector(`.orow[data-id="${id}"]`)
    if (!row) return
    const target = [...document.querySelectorAll('[data-nav="inbox"]')].find(el => el.offsetParent !== null)
    fx.versADefinir(row.cloneNode(true), row.getBoundingClientRect(), target)
  }

  const setDay = d => {
    const t = picker?.task
    setPicker(null)
    if (!t || (t.day ?? null) === (d ?? null)) return
    if (d == null && view !== 'inbox') flyToInbox(t.id)
    move(t.id, d, undefined, gesteNeuf(`« ${shortText(t)} » ${d ? `vers le ${dayNum(d)} ${MONTHS[parse(d).getMonth()]}` : 'vers à définir'}`))
    setToast(d ? `Envoyée au ${longDate(d).toLowerCase()}` : 'Rangée dans « À définir »')
  }

  const setTime = (debut, duree) => {
    const t = picker?.task
    setPicker(null)
    if (!t) return
    patch(t.id, { startAt: debut, durationMin: duree })
  }
  const clearTime = () => {
    const t = picker?.task
    setPicker(null)
    if (t?.startAt) patch(t.id, { startAt: null, durationMin: null })
  }

  /** Collapsing is not a history gesture: it is a display comfort. */
  const toggleCollapse = t => {
    if (t.collapsed) opening.current = t.id
    patch(t.id, { collapsed: !t.collapsed }, null)
  }

  const outlinerProps = {
    onPatch: patch, onDelete: del, onIndent: indent, onMoveDay: pickDay,
    onDecale: stepMove, onSetHeure: pickTime, onToggleOptional: basculerOptionnelle,
    selection, onSelect: select, onExtend: extend, onToggleCollapse: toggleCollapse,
    onGrab: grab, dropHint
  }

  // An optional one ("si j'ai le temps") counts neither among the done ones nor in the total.
  const doneCount = items => {
    const dues = items.filter(t => !t.optional)
    return `${dues.filter(t => t.checked).length} faites sur ${dues.length}`
  }

  // In "À définir", optional lines without a day get their own section first. A
  // tree belongs to its root's section: its sub-lines follow it.
  const optionalInbox = []
  const inboxRest = []
  let rootOptional = false
  for (const t of state.inbox) {
    if (t.depth === 0) rootOptional = !!t.optional
    ;(rootOptional ? optionalInbox : inboxRest).push(t)
  }

  return (
    <div className={`app view-${view}${sideOpen ? '' : ' side-collapsed'}${chatOpen ? '' : ' chat-closed'}${editingLine ? ' edite' : ''}`}>
      <Sidebar
        view={view} setView={setView} state={state} open={sideOpen}
        onToday={goToday}
        onAssistant={() => { if (view !== 'chat') setChatOpen(o => !o) }}
        chatOpen={chatOpen}
      />

      <div className="main">
        <TopBar
          view={view} cursor={cursor} semaine={semaine}
          state={state} busy={busy}
          sideOpen={sideOpen} onToggleSide={() => setSideOpen(o => !o)}
          theme={theme} onToggleTheme={() => setTheme(t => t === 'dark' ? 'light' : 'dark')}
          reglagesOpen={reglages.open} onReglages={() => reglages.open ? fermerReglages() : ouvrirReglages()}
          onPrev={() => setCursor(c => addDays(c, view === 'week' ? -7 : -1))}
          onNext={() => setCursor(c => addDays(c, view === 'week' ? 7 : 1))}
          onAller={ancre => setPicker({ type: 'aller', ancre })}
          onUndo={() => undoRedo('annuler')}
          onRedo={() => undoRedo('refaire')}
        />

        {view === 'week' && (
          <div className="board" ref={el => { boardRef.current = el; pageRef.current = el }}>
            {days.map(d => (
              <div
                key={d}
                data-day={d}
                className={`col${d === state.today ? ' today' : ''}${dropDay === d ? ' dragover' : ''}`}
              >
                <div className="colh" onClick={() => { setCursor(d); setView('day') }}>
                  <span className="d">{DAY_LABEL[(parse(d).getDay() + 6) % 7]}</span>
                  <span className="n">{dayNum(d)}</span>
                  <span className="c">{dayTasks(d).filter(t => !t.checked && !t.optional).length || ''}</span>
                </div>
                <div className="colbody">
                  <Outliner tasks={dayTasks(d)} dense onCreate={o => create({ ...o, day: d })} {...outlinerProps} />
                </div>
              </div>
            ))}
          </div>
        )}

        {view === 'day' && (
          <div className={`zoom${dropDay === cursor ? ' dragover' : ''}`} data-day={cursor} ref={pageRef}>
            <div className="zh">
              <h2>{longDate(cursor)}</h2>
              <i className="repere" />
              <Progress items={dayTasks(cursor)} carried={dayTasks(cursor).some(t => t.movedFrom)} />
            </div>
            <Outliner tasks={dayTasks(cursor)} onCreate={o => create({ ...o, day: cursor })} {...outlinerProps} />
          </div>
        )}

        {view === 'inbox' && (
          <div className={`zoom${dropDay === 'rien' ? ' dragover' : ''}`} data-day="rien" ref={pageRef}>
            <div className="zh">
              <h2>À définir</h2>
              <span className="meta">{doneCount(state.inbox)}</span>
            </div>
            {optionalInbox.length > 0
              ? (
                <>
                  <h3 className="zsec">Si j'ai le temps</h3>
                  <Outliner tasks={optionalInbox} onCreate={o => create({ ...o, day: null, optional: true })} {...outlinerProps} />
                  <h3 className="zsec">Le reste</h3>
                </>
                )
              : null}
            <Outliner tasks={inboxRest} onCreate={o => create({ ...o, day: null })} {...outlinerProps} />
          </div>
        )}

        {view === 'chat' && <Chat state={state} reload={() => reload(cursor)} full />}

        {/* The knowledge base stays mounted at all times, hidden elsewhere. */}
        <Kb visible={view === 'kb'} onToast={setToast} />
        {/* The vault too: its key stays in memory from one screen to the next,
            shared with the settings, until it is closed. */}
        <CoffreProvider onToast={setToast}>
          <Coffre visible={view === 'coffre'} onToast={setToast} onReglages={() => ouvrirReglages('coffre')} />
          <Settings
            open={reglages.open} section={reglages.section} direct={reglages.direct} onSection={choisirReglage}
            onClose={fermerReglages} onCoffre={() => setView('coffre')} theme={theme} onTheme={setTheme}
          />
        </CoffreProvider>

        {selection.size > 0 && view !== 'chat'
          ? (
            <div className="selbar">
              <span className="selnb">{selection.size} sélectionnée{selection.size > 1 ? 's' : ''}</span>
              <button className="btn sm nu" onClick={() => wrapSelection('**')}>gras</button>
              <button className="btn sm nu" onClick={() => wrapSelection('*')}>italique</button>
              <button className="btn sm nu" onClick={numberSelection}>numéroter</button>
              <span className="sep" />
              <button className="btn ico nu" onClick={() => decalerSelection(-1)} title="Monter le lot (ctrl + haut)"><IconUp size={16} /></button>
              <button className="btn ico nu" onClick={() => decalerSelection(1)} title="Descendre le lot (ctrl + bas)"><IconDown size={16} /></button>
              <button className="btn ico nu" onClick={() => indenterSelection(-1)} title="Désindenter le lot (maj + tab)"><IconOutdent size={16} /></button>
              <button className="btn ico nu" onClick={() => indenterSelection(1)} title="Indenter le lot (tab)"><IconIndent size={16} /></button>
              <span className="sep" />
              <button className="btn sm nu" onClick={() => basculerOptionnelle(null)} title="Mettre ou enlever « optionnelle », si j'ai le temps (alt+O)">optionnelle</button>
              <button className="btn sm nu" onClick={copier} title="Copier les lignes prises (ctrl+C)">copier</button>
              <button className="btn sm nu" onClick={couper} title="Copier et retirer les lignes prises (ctrl+X)">couper</button>
              <button className="btn sm nu" onClick={coller} title="Coller sous la dernière ligne prise, ou dans le jour affiché (ctrl+V)">coller</button>
              <span className="sep" />
              <button className="btn sm nu" onClick={deleteSelection} title="Supprimer les lignes sélectionnées">supprimer</button>
              <button className="btn sm nu" onClick={() => setSelection(new Set())}>annuler</button>
            </div>
            )
          : null}
      </div>

      {chatOpen && view !== 'chat'
        ? (
          <ChatWidget
            state={state} reload={() => reload(cursor)}
            onClose={() => setChatOpen(false)}
            dock={chatDock} setDock={setChatDock}
            fenetre={chatWindow} setFenetre={setChatWindow}
          />
          )
        : null}

      {/* While carrying a line: the ghost, and the day rail in day view or
          "à définir" (the only single-day screens). */}
      {drag
        ? (
          <>
            <div className="ghost" style={{ '--gx': `${drag.x}px`, '--gy': `${drag.y}px` }}>
              {(drag.n > 1 || carried.length > 1)
                ? `${Math.max(drag.n, carried.length)} lignes`
                : ((drag.texte || 'ligne').replace(/[*`#]/g, '').slice(0, 44) || 'ligne')}
            </div>
            {view === 'day' || view === 'inbox'
              ? (
                <div className="dayrail">
                  {daysRail.map(d => (
                    <div key={d} data-day={d}
                      className={`drday${d === state.today ? ' today' : ''}${dropDay === d ? ' on' : ''}`}>
                      <span className="dl">{DAY_LABEL[(parse(d).getDay() + 6) % 7]}</span>
                      <span className="dn">{dayNum(d)}</span>
                    </div>
                  ))}
                  <div data-day="rien" className={`drday hors${dropDay === 'rien' ? ' on' : ''}`}>
                    <span className="dl">à</span>
                    <span className="dn">définir</span>
                  </div>
                </div>
                )
              : null}
          </>
          )
        : null}

      {picker?.type === 'jour'
        ? (
          <Pop ancre={picker.ancre} titre={`Jour de « ${shortText(picker.task)} »`} onClose={() => setPicker(null)}>
            <ChoixJour valeur={picker.task.day ?? null} aujourdhui={state.today} onPick={setDay} />
          </Pop>
          )
        : null}
      {picker?.type === 'heure'
        ? (
          <Pop ancre={picker.ancre} titre={`Heure de « ${shortText(picker.task)} »`} onClose={() => setPicker(null)} largeur={300}>
            <ChoixHeure debut={picker.task.startAt} duree={picker.task.durationMin}
              onValider={setTime} onRetirer={clearTime} />
          </Pop>
          )
        : null}
      {picker?.type === 'aller'
        ? (
          <Pop ancre={picker.ancre} titre="Aller à un jour" onClose={() => setPicker(null)}>
            <Calendrier valeur={cursor} aujourdhui={state.today}
              onPick={d => { setCursor(d); if (view !== 'week') setView('day'); setPicker(null) }} />
            <div className="choix-bas">
              <span />
              <button className="btn" onClick={() => { goToday(); setPicker(null) }}>Aujourd'hui</button>
            </div>
          </Pop>
          )
        : null}

      {/* The action bar for a line, on the phone: the PC shortcuts as buttons.
          Each button SENDS the key to the line being edited: one single code
          path for the keyboard and for the finger. */}
      {editingLine && view !== 'chat' ? <BarreLigne onUndo={() => undoRedo('annuler')} onRedo={() => undoRedo('refaire')} /> : null}

      {toast ? <div className="toast">{toast}</div> : null}

      {state && err && err !== 'unauthorized'
        ? <div className="horsligne" onClick={() => { setErr(''); reload(cursor) }}>{err} · appuyer pour réessayer</div>
        : null}

      <nav className="bottomnav">
        <button className={view === 'day' ? 'on' : ''} onClick={goToday}><IconToday />Jour</button>
        <button className={view === 'week' ? 'on' : ''} onClick={() => setView('week')}><IconWeek />Semaine</button>
        <button className={view === 'inbox' ? 'on' : ''} data-nav="inbox" onClick={() => setView('inbox')}><IconReport />À définir</button>
        <span className="navsep" />
        <button className={view === 'kb' ? 'on' : ''} onClick={() => setView('kb')}><IconGraph />KB</button>
        <button className={view === 'coffre' ? 'on' : ''} onClick={() => setView('coffre')}><IconCadenas size={18} />Coffre</button>
        <span className="navsep" />
        <button className={view === 'chat' ? 'on' : ''} onClick={() => setView('chat')}><IconChat />Chat</button>
      </nav>
    </div>
  )
}

/* ------------------------------------------------------------------ */

/**
 * The phone bar, modelled on Dynalist: while typing in a line, the gestures the
 * PC makes with the keyboard become buttons above the virtual keyboard.
 *
 * It has no logic of its own: each button builds the shortcut key (Tab,
 * Ctrl+Up, Ctrl+K...) and sends it to the focused line, which handles it
 * exactly as if it came from the keyboard. `pointerdown` is cancelled so the
 * field keeps focus (otherwise the keyboard would close on every press). The
 * bottom of the bar follows the virtual keyboard through `visualViewport`.
 */
function BarreLigne ({ onUndo, onRedo }) {
  const [kbInset, setKbInset] = useState(0)
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const sync = () => setKbInset(Math.max(0, window.innerHeight - vv.height - vv.offsetTop))
    sync()
    vv.addEventListener('resize', sync)
    vv.addEventListener('scroll', sync)
    return () => { vv.removeEventListener('resize', sync); vv.removeEventListener('scroll', sync) }
  }, [])

  const sendKey = (key, mods = {}) => {
    const el = document.activeElement
    if (!el?.isContentEditable) return
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods }))
  }
  const B = ({ titre, children, onClick }) => (
    <button className="btn ico nu" title={titre} onPointerDown={e => e.preventDefault()} onClick={onClick}>{children}</button>
  )
  return (
    <div className="barreligne" style={{ bottom: kbInset }}>
      <B titre="Désindenter (maj + tab)" onClick={() => sendKey('Tab', { shiftKey: true })}><IconOutdent size={18} /></B>
      <B titre="Indenter (tab)" onClick={() => sendKey('Tab')}><IconIndent size={18} /></B>
      <B titre="Monter (ctrl + haut)" onClick={() => sendKey('ArrowUp', { ctrlKey: true })}><IconUp size={18} /></B>
      <B titre="Descendre (ctrl + bas)" onClick={() => sendKey('ArrowDown', { ctrlKey: true })}><IconDown size={18} /></B>
      <B titre="Cocher (ctrl + entrée)" onClick={() => sendKey('Enter', { ctrlKey: true })}><IconCheckbox size={18} /></B>
      <B titre="Note (maj + entrée)" onClick={() => sendKey('Enter', { shiftKey: true })}><IconNote size={18} /></B>
      <B titre="Heure (ctrl + maj + K)" onClick={() => sendKey('k', { ctrlKey: true, shiftKey: true })}><IconClock size={18} /></B>
      <B titre="Jour (ctrl + K)" onClick={() => sendKey('k', { ctrlKey: true })}><IconCalendar size={18} /></B>
      <B titre="Optionnelle, si j'ai le temps (alt + O)" onClick={() => sendKey('o', { altKey: true })}><IconOptionnelle size={18} /></B>
      <B titre="Supprimer (ctrl + maj + retour)" onClick={() => sendKey('Backspace', { ctrlKey: true, shiftKey: true })}><IconTrash size={18} /></B>
      <span className="sep" />
      <B titre="Annuler (ctrl + Z)" onClick={onUndo}><IconUndo size={18} /></B>
      <B titre="Rétablir (ctrl + Y)" onClick={onRedo}><IconRedo size={18} /></B>
    </div>
  )
}

function Sidebar ({ view, setView, state, onToday, open, onAssistant, chatOpen }) {
  // Both counters cover the REAL week, the current one, whatever week is
  // displayed: the server always sends it.
  const monday = weekStart(state.today)
  const currentWeek = Array.from({ length: 7 }, (_, i) => state.week[addDays(monday, i)] || []).flat()
  const total = currentWeek.filter(t => !t.checked && !t.optional).length
  const todayCount = (state.week[state.today] || []).filter(t => !t.checked && !t.optional).length
  return (
    <aside className="side">
      <div className="brand" onClick={onToday} title="Revenir à aujourd'hui"><Elephant size={28} />{open ? <Nom /> : null}</div>
      <nav className="snav">
        <button className={`sitem${view === 'day' ? ' on' : ''}`} onClick={onToday} title="La journée d'aujourd'hui">
          <span className="i"><IconToday size={16} /></span><span className="lb">Aujourd'hui</span><span className="cnt">{todayCount || ''}</span>
        </button>
        <button className={`sitem${view === 'week' ? ' on' : ''}`} onClick={() => setView('week')} title="La semaine en colonnes">
          <span className="i"><IconWeek size={16} /></span><span className="lb">Semaine</span><span className="cnt">{total || ''}</span>
        </button>
        <button className={`sitem${view === 'inbox' ? ' on' : ''}`} data-nav="inbox" onClick={() => setView('inbox')} title="Ce qui n'a pas encore de date">
          <span className="i"><IconReport size={16} /></span><span className="lb">À définir</span>
          <span className="cnt">{(state.inbox || []).filter(t => !t.checked && !t.optional).length || ''}</span>
        </button>
        <span className="navsep" />
        <button className={`sitem${view === 'kb' ? ' on' : ''}`} onClick={() => setView('kb')} title="La base de connaissance">
          <span className="i"><IconGraph size={16} /></span><span className="lb">Knowledge</span>
        </button>
        <button className={`sitem${view === 'coffre' ? ' on' : ''}`} onClick={() => setView('coffre')} title="Les mots de passe">
          <span className="i"><IconCadenas size={16} /></span><span className="lb">Coffre</span>
        </button>
        <span className="navsep" />
        <button className={`sitem${view === 'chat' || chatOpen ? ' on' : ''}`} onClick={onAssistant} title="Afficher ou masquer l'assistant">
          <span className="i"><IconChat size={16} /></span><span className="lb">Assistant</span>
        </button>
      </nav>
    </aside>
  )
}

function TopBar ({
  view, cursor, semaine, state, onPrev, onNext, onAller, onUndo, onRedo, busy,
  sideOpen, onToggleSide, theme, onToggleTheme, onReglages, reglagesOpen
}) {
  const label = view === 'week'
    ? `${dayNum(semaine)} ${MONTHS[parse(semaine).getMonth()]} · ${dayNum(addDays(semaine, 6))} ${MONTHS[parse(addDays(semaine, 6)).getMonth()]}`
    : view === 'day' ? longDate(cursor || state.today) : view === 'inbox' ? 'À définir' : view === 'kb' ? 'Knowledge' : view === 'coffre' ? 'Coffre' : ''
  // The short form, for the phone: "dim. 11 oct.".
  const jc = parse(cursor || state.today)
  const shortText = view === 'week'
    ? `${dayNum(semaine)}–${dayNum(addDays(semaine, 6))} ${MONTHS[parse(addDays(semaine, 6)).getMonth()].slice(0, 4)}.`
    : view === 'day' ? `${DAY_LABEL[(jc.getDay() + 6) % 7]}. ${jc.getDate()} ${MONTHS[jc.getMonth()].slice(0, 4)}.` : label

  return (
    <div className="top">
      <button className="btn ico nu only-wide" onClick={onToggleSide} title={sideOpen ? 'Replier le panneau' : 'Déplier le panneau'}>
        <IconPanelLeft size={16} />
      </button>
      {view === 'day' || view === 'week'
        ? (
          <div className="nav">
            <button className="btn ico" onClick={onPrev} title={view === 'week' ? 'Semaine précédente' : 'Jour précédent (k)'}><IconLeft size={16} /></button>
            <button className="btn ico" onClick={onNext} title={view === 'week' ? 'Semaine suivante' : 'Jour suivant (j)'}><IconRight size={16} /></button>
          </div>
          )
        : null}
      <div className="wk"><span className="wk-long">{label}</span><span className="wk-court">{shortText}</span></div>
      {busy ? <span className="busy" /> : null}
      {state.pannes && state.pannes.length
        ? <span className="tag warn" title={state.pannes.map(p => `${p.kind} : ${p.summary}`).join('\n')}>agent en panne</span>
        : null}
      <div className="sp" />
      <button className={`btn ico${reglagesOpen ? ' on' : ''}`} onClick={onReglages} title="Réglages"><IconReglages size={16} /></button>
      <button className="btn ico only-wide" onClick={onToggleTheme} title={theme === 'dark' ? 'Passer en clair' : 'Passer en sombre'}>
        {theme === 'dark' ? <IconSun size={16} /> : <IconMoon size={16} />}
      </button>
      {view !== 'chat'
        ? (
          <>
            <button className="btn ico" onClick={onUndo} title="Annuler (ctrl + Z)"><IconUndo size={16} /></button>
            <button className="btn ico only-wide" onClick={onRedo} title="Rétablir (ctrl + Y)"><IconRedo size={16} /></button>
          </>
          )
        : null}
      {view === 'day' || view === 'week'
        ? <button className="btn ico" onClick={e => onAller(e.currentTarget.getBoundingClientRect())} title="Aller à un jour"><IconCalendar size={16} /></button>
        : null}
    </div>
  )
}

/**
 * The day's progress: one 5 px segment per line to check (see `isEssential`),
 * then one dashed segment per optional line, the bonus. When every line to
 * check is done, the day is won.
 */
function Progress ({ items, carried }) {
  const ess = items.filter(isEssential)
  const opt = items.filter(t => t.optional && t.checkbox !== false && t.source !== 'gcal')
  const done = ess.filter(t => t.checked).length
  const bonus = opt.filter(t => t.checked).length
  const won = ess.length > 0 && done === ess.length
  const text = !ess.length
    ? (opt.length ? 'rien d\'obligatoire aujourd\'hui' : 'rien à cocher')
    : won
      ? `${done} sur ${ess.length} · journée réussie`
      : `${done} ${done > 1 ? 'faites' : 'faite'} sur ${ess.length}`
  return (
    <>
      <span className={`meta${won ? ' gagne' : ''}`}>
        {text}
        {bonus ? ` · ${bonus} bonus` : ''}
        {carried ? <em> · reportées d'un jour précédent</em> : null}
      </span>
      {ess.length || opt.length
        ? (
          <div className="prog" aria-hidden="true">
            {ess.map((t, i) => <i key={`e${i}`} className={i < done ? 'on' : ''} />)}
            {opt.map((t, i) => <i key={`o${i}`} className={`bonus${i < bonus ? ' on' : ''}`} />)}
          </div>
          )
        : null}
    </>
  )
}

function TokenGate ({ onSet }) {
  const [v, setV] = useState('')
  return (
    <div className="gate">
      <Elephant size={56} />
      <h1><Nom /></h1>
      <p>Colle ton jeton d'accès pour ouvrir l'application sur cet appareil. Il n'est demandé qu'une fois.</p>
      <input className="champ" type="password" value={v} onChange={e => setV(e.target.value)} placeholder="jeton"
        onKeyDown={e => e.key === 'Enter' && v && onSet(v.trim())} />
      <button className="btn prim" onClick={() => v && onSet(v.trim())}>Entrer</button>
    </div>
  )
}
