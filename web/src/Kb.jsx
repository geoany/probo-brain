import { useEffect, useMemo, useRef, useState } from 'react'
import { api, sAbonner, ECRAN } from './api.js'
import { renderNote, texteMd } from './note-md.js'
import { IconClose, IconPlus, IconMicro, IconTrash, IconCheck2, IconClock } from './Icons.jsx'
import { dicter, dicteePossible } from './dictee.js'
import { deplier } from './fx.js'
import { monterEditeur, genre, GENRES, TRACES, peindre } from './carnet.js'
// The component carries its stylesheet: that way the screen cannot
// arrive in the application without its rules, and main.jsx has nothing to know.
import './kb.css'

/**
 * The knowledge base screen, in two tabs.
 *
 * **Carnet**: the notes the user writes by hand, like a phone's notes app:
 * text, checklists, drawings, mind maps (carnet/ of the base, one markdown
 * file each, see server/kb/carnet.js). Nothing moves on its own: pinned first,
 * then by birth; editing a note never brings it up. The editor itself is plain
 * DOM (carnet.js), the only way to keep the caret while typing.
 *
 * **Savoir**: the rest of the base, to READ. A note opens on its TLDR (under a
 * minute, written by the card job, see card.js), then its "see also" with the
 * reason of each link, then the whole note folded in one block. The card
 * fields (these, contre, sert_a, exception) stay in the file for the models:
 * the user asked not to see them (5 December 2026).
 *
 * One search for both tabs. Writing knowledge notes still goes through the
 * agent's tools; the notebook is the one place one writes by hand.
 */

/* Local icons: the shared set has no folder, and putting them here
   avoids touching a shared file for three paths. */
const S = ({ children, size = 16, ...rest }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none"
    stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"
    aria-hidden="true" {...rest}>{children}</svg>
)
const IconDossier = p => (<S {...p}><path d="M3 7.5a2 2 0 0 1 2-2h3.6l1.8 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" /></S>)
/* The same folder, flap lifted: it is the one replacing the chevron when the
   branch is open. Two drawings rather than a rotation, because a folder
   does not open by turning and the gesture must read at once. */
const IconDossierOuvert = p => (<S {...p}><path d="M3 9.2 4.6 7.6h4.2l1.6 1.9H21l-2 9.9H5Z" /><path d="M3 9.2 4.2 20.5H19" /></S>)
const IconNote = p => (<S {...p}><path d="M6 3.5h8l4.5 4.5v12.5H6Z" /><path d="M14 3.5V8h4.5M9 12.5h6M9 16h4" /></S>)
const IconRecherche = p => (<S {...p}><circle cx="11" cy="11" r="6.5" /><path d="m20 20-3.6-3.6" /></S>)
const IconRetour = p => (<S {...p}><path d="M19 12H5m0 0 6-6m-6 6 6 6" /></S>)
const IconPin = p => (<S {...p}><path d="M9 4.5h6M10 4.5v5.2L7 14h10l-3-4.3V4.5M12 14v6" /></S>)
const IconCode = p => (<S {...p}><path d="m8.5 8-4 4 4 4M15.5 8l4 4-4 4" /></S>)
const IconChev = p => (<S {...p}><path d="m9.5 5 7 7-7 7" /></S>)
/* The notebook kinds: the drawings live in carnet.js, shared with the editor. */
const IconGenre = ({ g, size = 16 }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" dangerouslySetInnerHTML={{ __html: TRACES[g] || '' }} />
)

/**
 * One colour family per top-level folder, one shade per level.
 *
 * **The hue is ASSIGNED**, never hashed: a hash changed colour as soon
 * as something was renamed, and stuck two neighbouring families on oranges too
 * close. The hues are plain primaries, far enough apart to be
 * read at a glance in the tree.
 *
 * **The shade comes from the depth.** The root folder is vivid (saturated,
 * mid lightness). Its files and sub-folders keep ITS hue and
 * get lighter at each level. One reads membership without reading the path.
 */
const FOLDER_HUE = {
  savoir: 28,
  plateformes: 145,
  memory: 0,
  archives: 220,
  carnet: 168,
  '(racine)': 210
}
const FALLBACK_HUES = [48, 190, 288, 330, 12, 260]
function hue (nom) {
  const lower = String(nom || '').toLowerCase()
  if (lower in FOLDER_HUE) return FOLDER_HUE[lower]
  let h = 0
  for (let i = 0; i < lower.length; i++) h = (h * 31 + lower.charCodeAt(i)) >>> 0
  return FALLBACK_HUES[h % FALLBACK_HUES.length]
}
function folderColor (nom, depth = 0) {
  const p = Math.min(Math.max(depth, 0), 4)
  return `hsl(${hue(nom)} ${92 - p * 8}% ${48 + p * 8}%)`
}

/* The top-level folder of a path: it carries the hue of
   the whole family, including for a note placed ten levels below. */
const rootOf = chemin => String(chemin || '').split('/')[0] || '(racine)'
/* The depth of a folder path: "savoir" is 0, "savoir/sources"
   is 1. A note path counts its folders, not the file. */
const depthOf = chemin => Math.max(0, String(chemin || '').split('/').length - 1)
/* The colour of a NOTE: the one of the folder containing it, hence one level
   less than its own path, otherwise a note would look deeper than
   the folder where it is filed. */
const noteColor = chemin => folderColor(rootOf(chemin), depthOf(chemin) - 1)

const readableName = s => String(s || '').replace(/-/g, ' ')
const estCarnet = p => String(p || '').startsWith('carnet/')

/* The same little localStorage reader as in App.jsx: a screen state that
   does not survive the tab closing is not a preference. */
const store = {
  get: (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v) } catch { return d } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch {} }
}

/* Reading time, at 230 words a minute. */
const mots = s => String(s || '').replace(/[|#>*_`-]/g, ' ').split(/\s+/).filter(Boolean).length
const lecture = s => {
  const sec = Math.round(mots(s) / 230 * 60)
  return sec < 60 ? `${Math.max(10, Math.round(sec / 5) * 5)} s` : `${Math.round(sec / 60)} min`
}

/**
 * The TLDR's HTML: plain markdown in the file, the screen gives the shape.
 * A list whose lines open on « **Name** : » becomes cards (the name on top);
 * a long table stacks into cards on a narrow screen (`.long`, see kb.css).
 */
function htmlTldr (md) {
  const box = document.createElement('div')
  box.innerHTML = renderNote(md)
  box.querySelectorAll('li > strong:first-child').forEach(s => {
    const t = s.nextSibling
    if (t && t.nodeType === 3) {
      const v = t.textContent.replace(/^\s*:\s*/, '')
      t.textContent = v.charAt(0).toUpperCase() + v.slice(1)
    }
  })
  box.querySelectorAll('.mdtable').forEach(tb => {
    if ((tb.querySelector('tbody')?.textContent || '').length > 150) tb.classList.add('long')
  })
  return box.innerHTML
}

/* The birth stamp, written the way the server writes it (store.js), so that a
   note made here and one made by an agent sort on the same clock. */
const maintenant = () => new Date().toISOString().slice(0, 19).replace('T', ' ')
/* A deep copy: the editor owns its note object, the list keeps its own. */
const copie = n => JSON.parse(JSON.stringify(n))
/* What leaves for the server: the structure, without the screen's keys. */
const aEnvoyer = n => { const { _cle, brut, liens, ...rest } = n; return rest }
const ordreCarnet = l => [...l].sort((a, b) => (b.epingle - a.epingle) || String(b.creeAt || '').localeCompare(String(a.creeAt || '')))

/* ------------------------------------------------------------------ */
/* The tree                                                            */
/* ------------------------------------------------------------------ */

function Branche ({ noeud, ouverts, basculer, courant, ouvrir, niveau = 0 }) {
  const total = count(noeud)
  const isOpen = ouverts.has(noeud.chemin)
  // The family hue, the level shade. The node's notes take it
  // again: they belong to the same folder, they have the same colour.
  const tint = folderColor(rootOf(noeud.chemin), depthOf(noeud.chemin))
  return (
    <div className="kbbr">
      {noeud.chemin !== '' && (
        <button className={`kbdos${isOpen ? ' on' : ''}`} style={{ paddingLeft: 6 + niveau * 11 }}
          onClick={() => basculer(noeud.chemin)}>
          <span className="kbico" style={{ color: tint }}>
            {isOpen ? <IconDossierOuvert size={15} /> : <IconDossier size={15} />}
          </span>
          <span className="kbnom">{readableName(noeud.nom)}</span>
          <span className="kbn">{total}</span>
        </button>
      )}
      {(isOpen || noeud.chemin === '') && (
        <>
          {noeud.dossiers.map(d => (
            <Branche key={d.chemin} noeud={d} ouverts={ouverts} basculer={basculer}
              courant={courant} ouvrir={ouvrir} niveau={noeud.chemin === '' ? niveau : niveau + 1} />
          ))}
          {noeud.notes.map(n => (
            <button key={n.path} className={`kbfic${courant === n.path ? ' on' : ''}`}
              style={{ paddingLeft: 20 + (noeud.chemin === '' ? niveau : niveau + 1) * 11 }}
              onClick={() => ouvrir(n.path)} title={n.path}>
              <span className="kbico note" style={{ color: tint }}><IconNote size={12} /></span>
              <span className="kbnom">{n.title || readableName(n.path.split('/').pop().replace(/\.md$/, ''))}</span>
            </button>
          ))}
        </>
      )}
    </div>
  )
}

const count = n => n.notes.length + n.dossiers.reduce((s, d) => s + count(d), 0)

/* ------------------------------------------------------------------ */
/* The notebook list                                                   */
/* ------------------------------------------------------------------ */

/* A drawing's thumbnail: the same painter as the editor, on a tiny canvas. */
function Vignette ({ traits }) {
  const ref = useRef(null)
  /* Painted again whenever it gets a size: a list hidden behind the open note
     (on a phone) has none, and a thumbnail painted then stays blank. */
  useEffect(() => {
    const cv = ref.current
    if (!cv) return
    peindre(cv, traits)
    const ro = new ResizeObserver(() => peindre(cv, traits))
    ro.observe(cv)
    return () => ro.disconnect()
  }, [traits])
  return <canvas className="vign" ref={ref} aria-hidden="true" />
}

function CarteCarnet ({ n, on, ouvrir }) {
  const g = genre(n)
  let apercu = null
  let compte = null
  if (g === 'liste') {
    const cases = n.lignes.filter(l => l.t === 'c')
    apercu = cases.slice(0, 2).map((l, i) => (
      <div key={i} className={`l${l.ok ? ' ok' : ''}`}><i className="mini" /><span>{texteMd(l.x) || ' '}</span></div>
    ))
    compte = <span className="cn-n">{cases.filter(l => l.ok).length}/{cases.length}</span>
  } else if (g === 'texte') {
    apercu = <div className="tx">{n.lignes.map(l => texteMd(l.x)).filter(Boolean).join(' · ') || ' '}</div>
  } else if (g === 'carte') {
    const r = n.noeuds.find(x => !x.p)
    apercu = <div className="tx">{n.noeuds.filter(x => r && x.p === r.id).map(x => x.t).join(' · ') || r?.t}</div>
  } else if (g === 'dessin') {
    apercu = <Vignette traits={n.traits} />
  } else {
    apercu = <div className="tx">Pas encore commencée</div>
  }
  return (
    <button className={`cn${on ? ' on' : ''}`} onClick={() => ouvrir(n._cle)}>
      <span className="cn-ico" style={{ '--h': GENRES[g].h }}><IconGenre g={g} size={16} /></span>
      <span className="cn-corps">
        <span className="cn-t">
          {n.epingle ? <IconPin size={12} /> : null}
          <span className={n.titre ? '' : 'vide'}>{n.titre || 'Sans titre'}</span>
          {compte}
        </span>
        <span className="cn-p">{apercu}</span>
      </span>
    </button>
  )
}

/* ------------------------------------------------------------------ */
/* Reading a knowledge note                                            */
/* ------------------------------------------------------------------ */

function Lecture ({ note, ouvrir }) {
  const [entiere, setEntiere] = useState(false)
  const corpsRef = useRef(null)
  const tldrRef = useRef(null)
  useEffect(() => { setEntiere(false) }, [note.path])

  const tldr = useMemo(() => note.tldr ? htmlTldr(note.tldr) : '', [note.tldr])
  const corps = note.corps ?? note.body
  const html = useMemo(() => (entiere || !note.tldr) ? renderNote(corps, note.title) : '', [entiere, corps, note.title, note.tldr])

  useEffect(() => { if (tldrRef.current) deplier([...tldrRef.current.children]) }, [note.path])
  useEffect(() => { if (entiere && corpsRef.current) deplier([...corpsRef.current.children].slice(0, 14)) }, [entiere])

  // The wiki-links [[chemin|Titre]] of the text stay clickable.
  const surLien = e => {
    const a = e.target.closest && e.target.closest('a.kbwiki')
    if (!a) return
    const p = a.dataset.note
    ouvrir(p.endsWith('.md') ? p : `${p}.md`)
  }

  return (
    <article className="kbnote">
      <header className="kbn-tete">
        <h1>{note.title}</h1>
        <div className="kbmeta">
          <span className="kbpast" style={{ background: noteColor(note.path) }} />
          <span>{note.path.split('/').slice(0, -1).map(readableName).join(' / ') || 'racine'}</span>
          {note.updated ? <span>· {note.updated.slice(0, 10)}</span> : null}
        </div>
      </header>

      {note.tldr
        ? (
          <section className="tldr">
            <span className="lab">TLDR<span className="temps"><IconClock size={12} />{lecture(note.tldr)} de lecture</span></span>
            <div className="kbmd" ref={tldrRef} dangerouslySetInnerHTML={{ __html: tldr }} />
          </section>
          )
        : note.these ? <p className="kbtldr"><span>TL;DR</span>{note.these}</p> : null}

      {note.voir?.length
        ? (
          <div>
            <p className="kbpl">Voir aussi<small>· et pourquoi</small></p>
            <div className="voir">
              {note.voir.map((v, i) => (
                <button key={i} className={`voir-l${v.path ? ' lien' : ''}`} title={v.path || ''}
                  onClick={() => { if (v.path) ouvrir(v.path) }}>
                  <span className="kbpast" style={{ background: v.path ? noteColor(v.path) : 'var(--line2)' }} />
                  <span className="voir-t">{v.titre}</span>
                  {v.pourquoi ? <span className="voir-p">{v.pourquoi}</span> : null}
                </button>
              ))}
            </div>
          </div>
          )
        : null}

      {note.tldr
        ? (
          <div className={`entiere${entiere ? ' ouvert' : ''}`}>
            <button className="entiere-t" onClick={() => setEntiere(x => !x)}>
              <span className="chev"><IconChev size={14} /></span>
              <span>La note entière</span>
              <span className="lg">{lecture(corps)} de lecture</span>
            </button>
            {entiere ? <div className="entiere-c kbmd" ref={corpsRef} onClick={surLien} dangerouslySetInnerHTML={{ __html: html }} /> : null}
          </div>
          )
        : <div className="kbmd" onClick={surLien} dangerouslySetInnerHTML={{ __html: html }} />}
    </article>
  )
}

/* ------------------------------------------------------------------ */
/* The screen                                                          */
/* ------------------------------------------------------------------ */

export default function Kb ({ visible = true }) {
  const [mode, setMode] = useState(() => store.get('kb-mode', 'carnet'))
  const [arbre, setArbre] = useState(null)
  // Folders are CLOSED by default and the open state survives the
  // session: a column filed yesterday must reopen as it was.
  const [ouverts, setOuverts] = useState(() => new Set(store.get('kb-ouverts', [])))
  const [courant, setCourant] = useState(() => store.get('kb-courant', null))
  const [note, setNote] = useState(null)
  const [carnet, setCarnet] = useState(null)
  // The open notebook note, by its screen key (`_cle`: its path when it came
  // from the server, a temporary key for a note not saved yet).
  const [ouvert, setOuvert] = useState(null)
  const [q, setQ] = useState('')
  const [found, setFound] = useState(null)
  // On a phone, the centre stays hidden until a note has been opened.
  const [compact, setCompact] = useState(false)
  const [brut, setBrut] = useState(false)
  const [enregistre, setEnregistre] = useState(false)
  const [message, setMessage] = useState(null)
  const [dictee, setDictee] = useState(null)
  const [transcrit, setTranscrit] = useState(false)
  const bodyRef = useRef(null)
  const edHost = useRef(null)
  const ed = useRef(null)
  const onde = useRef(null)
  // Saves waiting (debounced) and in flight, by screen key.
  const attente = useRef(new Map())
  const enVol = useRef(new Set())
  const carnetRef = useRef(null)
  carnetRef.current = carnet

  // NO call is made until the screen has been visible once. The
  // component is mounted permanently (hiding it by unmounting would lose the expanded
  // tree and the open note), so its effects used to fire at the opening of
  // the application, for a screen one does not open. We note the visit, a
  // single time.
  const [seen, setSeen] = useState(visible)
  useEffect(() => { if (visible) setSeen(true) }, [visible])

  const dire = (texte, annuler = null) => {
    setMessage({ texte, annuler, id: Date.now() })
  }
  useEffect(() => {
    if (!message) return
    const t = setTimeout(() => setMessage(null), message.annuler ? 5000 : 2600)
    return () => clearTimeout(t)
  }, [message])

  /* ---------- loading ---------- */

  /**
   * The notebook as the server has it, merged with what this screen holds:
   * a note being saved or with a save waiting keeps its local version, and the
   * open note is handed to the editor only when the user is not typing in it.
   */
  const chargerCarnet = () => api.kbCarnet().then(({ notes }) => {
    setCarnet(avant => {
      const parPath = new Map((avant || []).filter(x => x.path).map(x => [x.path, x]))
      const locales = (avant || []).filter(x => attente.current.has(x._cle) || enVol.current.has(x._cle) || !x.path)
      const out = notes.map(s => {
        const local = parPath.get(s.path)
        const cle = local?._cle || s.path
        if (local && locales.includes(local)) return local
        return { ...s, _cle: cle }
      })
      for (const l of locales) if (!l.path) out.push(l)
      const open = out.find(x => x._cle === ouvertRef.current)
      if (open && ed.current && !locales.includes(open)) {
        const mien = ed.current.note()
        if (mien.brut !== open.brut) ed.current.remplacer(copie(open))
      }
      return ordreCarnet(out)
    })
  }).catch(() => {})
  const ouvertRef = useRef(ouvert)
  ouvertRef.current = ouvert

  const refresh = useRef(() => {})
  refresh.current = () => {
    api.kbTree().then(setArbre).catch(() => {})
    chargerCarnet()
    if (courant && mode === 'savoir') api.kbNote(courant).then(setNote).catch(() => {})
  }

  /**
   * The base refreshes itself, like the agenda: on arriving on the screen, on
   * coming back to the foreground, and when the server says the notebook moved
   * (a line added by Grok Bot, the assistant, another device). Never while one
   * types: the merge above keeps what is being written.
   */
  useEffect(() => {
    if (!visible) return
    refresh.current()
    const onReturn = () => { if (document.visibilityState === 'visible') refresh.current() }
    document.addEventListener('visibilitychange', onReturn)
    const off = sAbonner((type, data) => {
      if (type === 'kb' && data?.de !== ECRAN) chargerCarnet()
    })
    return () => { document.removeEventListener('visibilitychange', onReturn); off() }
  }, [visible])

  // Landing: the last note read, if it still exists.
  useEffect(() => {
    if (!seen) return
    const chemin = store.get('kb-courant', null)
    if (chemin) api.kbNote(chemin).then(setNote).catch(() => {})
    const c = store.get('kb-carnet-courant', null)
    if (c) setOuvert(c)
  }, [seen])

  /* ---------- saving the notebook ---------- */

  const sauver = cle => {
    const n = ed.current && ed.current.note()._cle === cle ? ed.current.note() : (carnetRef.current || []).find(x => x._cle === cle)
    if (!n) return
    // A blank new note is not a note yet: it is born with a title or a kind.
    if (!n.type && !String(n.titre || '').trim()) return
    if (enVol.current.has(cle)) { programmer(cle, 300); return }
    enVol.current.add(cle)
    api.kbSaveCarnet(aEnvoyer(n)).then(r => {
      // The file may have been renamed after the title: the editor's note takes
      // the new path, the screen key stays.
      n.path = r.path
      n.brut = r.brut
      n.maj = r.maj
      n.liens = r.liens
      if (!n.creeAt) n.creeAt = r.creeAt
      if (ouvertRef.current === cle) store.set('kb-carnet-courant', r.path)
      setCarnet(l => (l || []).map(x => x._cle === cle ? { ...copie(n), _cle: cle } : x))
      setEnregistre(true)
      setTimeout(() => setEnregistre(false), 1800)
    }).catch(e => dire(`Note non enregistrée : ${e.message}`))
      .finally(() => enVol.current.delete(cle))
  }
  const programmer = (cle, ms = 650) => {
    clearTimeout(attente.current.get(cle))
    attente.current.set(cle, setTimeout(() => { attente.current.delete(cle); sauver(cle) }, ms))
  }
  /* Before leaving a note (another note, the other tab, a hidden page): the
     waiting save leaves now, nothing typed is lost. */
  const vider = () => {
    for (const [cle, t] of attente.current) { clearTimeout(t); attente.current.delete(cle); sauver(cle) }
  }
  useEffect(() => {
    const f = () => { if (document.visibilityState === 'hidden') vider() }
    document.addEventListener('visibilitychange', f)
    window.addEventListener('pagehide', vider)
    return () => { document.removeEventListener('visibilitychange', f); window.removeEventListener('pagehide', vider) }
  }, [])

  /* ---------- the editor, mounted on the open note ---------- */

  const noteOuverte = mode === 'carnet' && carnet ? carnet.find(x => x._cle === ouvert) : null
  const cleOuverte = noteOuverte?._cle || null
  const nouvelleRef = useRef(null)
  const lienCarnet = useRef(() => {})

  useEffect(() => {
    if (!cleOuverte || brut || !edHost.current) return
    const n = copie(noteOuverte)
    ed.current = monterEditeur(edHost.current, n, {
      changer: m => {
        setCarnet(l => (l || []).map(x => x._cle === m._cle ? { ...copie(m), _cle: m._cle } : x))
        programmer(m._cle)
      },
      toast: dire,
      ouvrirLien: cible => lienCarnet.current(cible)
    })
    if (nouvelleRef.current === cleOuverte) { ed.current.focusTitre(); nouvelleRef.current = null }
    return () => { vider(); ed.current?.detruire(); ed.current = null }
  }, [cleOuverte, brut])

  /* ---------- gestures ---------- */

  const ouvrirSavoir = chemin => {
    vider()
    setMode('savoir')
    store.set('kb-mode', 'savoir')
    setCourant(chemin)
    store.set('kb-courant', chemin)
    setCompact(true)
    api.kbNote(chemin).then(setNote).catch(() => setNote(null))
    // Open the folders on the way, so the tree shows where the note lives.
    setOuverts(o => {
      const n = new Set(o)
      const parts = chemin.split('/').slice(0, -1)
      parts.forEach((_, i) => n.add(parts.slice(0, i + 1).join('/')))
      store.set('kb-ouverts', [...n])
      return n
    })
    if (bodyRef.current) bodyRef.current.scrollTop = 0
  }
  const ouvrirCarnet = cle => {
    if (cle !== ouvert) vider()
    setMode('carnet')
    store.set('kb-mode', 'carnet')
    setBrut(false)
    setOuvert(cle)
    const n = (carnet || []).find(x => x._cle === cle)
    if (n?.path) store.set('kb-carnet-courant', n.path)
    setCompact(true)
    if (bodyRef.current) bodyRef.current.scrollTop = 0
  }
  const ouvrirChemin = chemin => {
    if (!estCarnet(chemin)) return ouvrirSavoir(chemin)
    const n = (carnet || []).find(x => x.path === chemin)
    if (n) ouvrirCarnet(n._cle)
  }
  const changerMode = m => { vider(); setMode(m); store.set('kb-mode', m) }
  /* A [[link]] clicked in a notebook note: the target the index resolved, or
     else a notebook note of that exact title (the index reads "#1" in
     [[Episode #1]] as a heading anchor and finds nothing). */
  lienCarnet.current = cible => {
    const t = String(cible || '').trim()
    const liens = noteOuverte?.liens || {}
    const chemin = liens[t] ||
      (carnet || []).find(x => x.path && String(x.titre || '').trim().toLowerCase() === t.toLowerCase())?.path ||
      liens[t.split('#')[0].trim()]
    if (chemin) ouvrirChemin(chemin)
    else dire(`« ${t} » n'est pas dans ta KB`)
  }

  const nouvelle = () => {
    vider()
    const cle = `nouv-${Date.now().toString(36)}`
    const n = { _cle: cle, path: null, titre: '', type: null, epingle: false, cree: maintenant().slice(0, 10), creeAt: maintenant(), lignes: [] }
    nouvelleRef.current = cle
    setCarnet(l => ordreCarnet([...(l || []), n]))
    setMode('carnet')
    store.set('kb-mode', 'carnet')
    setBrut(false)
    setOuvert(cle)
    setCompact(true)
  }

  const epingler = () => {
    if (!ed.current) return
    const n = ed.current.note()
    n.epingle = !n.epingle
    ed.current.redessiner()
    setCarnet(l => ordreCarnet((l || []).map(x => x._cle === n._cle ? { ...copie(n), _cle: n._cle } : x)))
    programmer(n._cle, 0)
    dire(n.epingle ? 'Épinglée en haut du carnet' : 'Désépinglée')
  }

  const voirFichier = () => {
    if (brut) { setBrut(false); return }
    vider()
    setBrut(true)
  }

  const supprimer = () => {
    const n = ed.current ? copie(ed.current.note()) : noteOuverte && copie(noteOuverte)
    if (!n) return
    clearTimeout(attente.current.get(n._cle))
    attente.current.delete(n._cle)
    setCarnet(l => (l || []).filter(x => x._cle !== n._cle))
    setOuvert(null)
    setCompact(false)
    store.set('kb-carnet-courant', null)
    if (n.path) api.kbDeleteCarnet(n.path).catch(e => dire(`Suppression impossible : ${e.message}`))
    dire(`« ${n.titre || 'Sans titre'} » supprimée`, () => {
      const remise = { ...n, path: null }
      setCarnet(l => ordreCarnet([...(l || []), remise]))
      setOuvert(remise._cle)
      setCompact(true)
      if (remise.type || remise.titre) {
        api.kbSaveCarnet(aEnvoyer(remise)).then(r => {
          setCarnet(l => (l || []).map(x => x._cle === remise._cle ? { ...r, _cle: remise._cle } : x))
        }).catch(e => dire(`Note non remise : ${e.message}`))
      }
    })
  }

  /* Dictation, the same as the chat's: Voxtral writes, the line lands at the end. */
  const ouvrirMicro = async () => {
    if (dictee) return
    try { setDictee(await dicter({ canvas: onde.current, transcrire: api.vocal })) } catch (e) { dire(e.message) }
  }
  useEffect(() => { if (dictee) dictee.canvas = onde.current }, [dictee])
  const finirDictee = async issue => {
    if (!dictee || transcrit) return
    if (issue !== 'supprimer') setTranscrit(true)
    try {
      const { texte } = await dictee.finir(issue)
      if (texte && ed.current) ed.current.ajouter(texte)
    } catch (e) { dire(e.message) }
    setTranscrit(false)
    setDictee(null)
  }

  /* ---------- search ---------- */

  /* The search leaves after a typing pause: one request per letter would make
     six calls for a six-letter word, and only the last one counts. */
  useEffect(() => {
    const word = q.trim()
    if (word.length < 2) { setFound(null); return }
    const t = setTimeout(() => { api.kbSearch(word).then(setFound).catch(() => {}) }, 180)
    return () => clearTimeout(t)
  }, [q])

  const basculer = chemin => setOuverts(o => {
    const n = new Set(o)
    if (n.has(chemin)) n.delete(chemin); else n.add(chemin)
    store.set('kb-ouverts', [...n])
    return n
  })

  /* The knowledge tree, without the notebook (it has its own tab). */
  const racineSavoir = useMemo(() => {
    const r = arbre?.arbre
    if (!r) return null
    return { ...r, dossiers: r.dossiers.filter(d => d.chemin !== 'carnet') }
  }, [arbre])
  const totalSavoir = racineSavoir ? count(racineSavoir) : 0

  const resultats = found?.resultats || []
  const resCarnet = resultats.filter(r => estCarnet(r.path))
  const resSavoir = resultats.filter(r => !estCarnet(r.path))
  const epinglees = (carnet || []).filter(n => n.epingle)
  const autres = (carnet || []).filter(n => !n.epingle)

  /* ---------- the centre ---------- */

  const g = noteOuverte ? genre(noteOuverte) : null
  let titre = 'KB'
  if (mode === 'carnet' && noteOuverte) titre = noteOuverte.titre || 'Sans titre'
  if (mode === 'savoir' && note) titre = note.title

  /* Mounted permanently, hidden when another screen is being looked at: same pattern
     as .calwrap in App.jsx, so the tree / note state survives. */
  return (
    <div className={`kb${compact ? ' lu' : ''}`} style={visible ? undefined : { display: 'none' }}>
      <aside className="kbcol">
        <div className="kbseg">
          <div className="seg">
            <button className={mode === 'carnet' ? 'on' : ''} onClick={() => changerMode('carnet')}>Carnet</button>
            <button className={mode === 'savoir' ? 'on' : ''} onClick={() => changerMode('savoir')}>Savoir</button>
          </div>
        </div>
        {mode === 'carnet' && !found
          ? <div className="kbnew"><button className="btn sm prim" onClick={nouvelle}><IconPlus size={14} />Nouvelle note</button></div>
          : null}
        <div className="kbfind">
          <IconRecherche size={14} />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Chercher dans le carnet et le savoir"
            onKeyDown={e => { if (e.key === 'Escape') setQ('') }} />
          {q ? <button className="btn ico sm nu" onClick={() => setQ('')} title="Effacer"><IconClose size={14} /></button> : null}
        </div>

        <div className="kbliste">
          {found
            ? (
              <div className="kbres">
                {!resultats.length ? <div className="kbrien">Rien pour ce mot, ni dans le carnet ni dans le savoir.</div> : null}
                {resCarnet.length ? <div className="kbgroupe">Carnet · {resCarnet.length}</div> : null}
                {resCarnet.map(r => (
                  <button key={r.path} className="kbresit" onClick={() => ouvrirChemin(r.path)}>
                    <span className="kbrt"><span className="kbpast" style={{ background: noteColor(r.path) }} /><span>{r.title}</span></span>
                    <span className="kbrx">{r.extrait}</span>
                  </button>
                ))}
                {resSavoir.length ? <div className="kbgroupe">Savoir · {resSavoir.length}</div> : null}
                {resSavoir.map(r => (
                  <button key={r.path} className={`kbresit${courant === r.path && mode === 'savoir' ? ' on' : ''}`} onClick={() => ouvrirSavoir(r.path)}>
                    <span className="kbrt"><span className="kbpast" style={{ background: noteColor(r.path) }} /><span>{r.title}</span></span>
                    <span className="kbrx">{r.extrait}</span>
                    <span className="kbrp">{r.path}</span>
                  </button>
                ))}
              </div>
              )
            : mode === 'carnet'
              ? (
                <>
                  {epinglees.length ? <div className="kbgroupe"><IconPin size={12} />Épinglées</div> : null}
                  {epinglees.map(n => <CarteCarnet key={n._cle} n={n} on={n._cle === ouvert} ouvrir={ouvrirCarnet} />)}
                  {autres.length ? <div className="kbgroupe">Notes</div> : null}
                  {autres.map(n => <CarteCarnet key={n._cle} n={n} on={n._cle === ouvert} ouvrir={ouvrirCarnet} />)}
                  {carnet && !carnet.length ? <div className="kbrien">Le carnet est vide. « Nouvelle note » pour écrire la première.</div> : null}
                </>
                )
              : racineSavoir
                ? <Branche noeud={racineSavoir} ouverts={ouverts} basculer={basculer} courant={courant} ouvrir={ouvrirSavoir} />
                : null}
        </div>

        <div className="kbpied">
          {found
            ? `${resultats.length} résultat${resultats.length > 1 ? 's' : ''}`
            : mode === 'carnet'
              ? (carnet ? `${carnet.length} note${carnet.length > 1 ? 's' : ''} dans le carnet` : '')
              : (racineSavoir ? `${totalSavoir} notes de savoir` : '')}
        </div>
      </aside>

      <div className="kbmain">
        <div className="kbtabs">
          <button className="btn ico nu kbback" onClick={() => { vider(); setCompact(false) }} title="Revenir à la liste">
            <IconRetour size={16} />
          </button>
          <span className="kbtitre">{titre}</span>
          <div className="kbsp" />
          <span className={`kbetat${enregistre ? ' vu' : ''}`}><IconCheck2 size={12} />Enregistré</span>
          {mode === 'carnet' && noteOuverte
            ? (
              <span className="outils">
                {noteOuverte.type === 'lignes' && !brut
                  ? (
                    <>
                      <button className="btn ico sm nu" onClick={() => ed.current?.action('case')} title="Case à cocher"><IconGenre g="liste" size={16} /></button>
                      {dicteePossible() ? <button className="btn ico sm nu" onClick={ouvrirMicro} title="Dicter"><IconMicro size={16} /></button> : null}
                    </>
                    )
                  : null}
                <button className={`btn ico sm nu${noteOuverte.epingle ? ' on-pin' : ''}`} onClick={epingler} title={noteOuverte.epingle ? 'Désépingler' : 'Épingler'}><IconPin size={16} /></button>
                {noteOuverte.path ? <button className={`btn ico sm nu${brut ? ' on-pin' : ''}`} onClick={voirFichier} title="Voir le fichier"><IconCode size={16} /></button> : null}
                <button className="btn ico sm nu" onClick={supprimer} title="Supprimer"><IconTrash size={16} /></button>
              </span>
              )
            : null}
        </div>

        <div className="kbbody" ref={bodyRef}>
          {mode === 'carnet'
            ? noteOuverte
              ? brut
                ? (
                  <div className="cned">
                    <pre className="brut">{noteOuverte.brut || ''}</pre>
                    <div className="cnaide">Le fichier <b>{noteOuverte.path}</b> de ta KB : c'est lui que lisent Claude, Grok Bot et l'assistant. {g === 'dessin' ? "Le dessin est l'image enregistrée à côté. " : ''}Reclique sur <b>&lt;/&gt;</b> pour revenir à la note.</div>
                  </div>
                  )
                : (
                  <>
                    {dictee
                      ? (
                        <div className={`kbdictee${transcrit ? ' transcrit' : ''}`}>
                          <button className="btn ico nu rond" onClick={() => finirDictee('supprimer')} disabled={transcrit} title="Supprimer la dictée"><IconTrash size={16} /></button>
                          <canvas className="onde" ref={onde} aria-hidden="true" />
                          <button className="btn ico prim rond" onClick={() => finirDictee('garder')} disabled={transcrit} title="Ajouter à la note"><IconCheck2 size={16} /></button>
                        </div>
                        )
                      : null}
                    <div ref={edHost} />
                  </>
                  )
              : (
                <div className="kbvide">
                  <IconGenre g="texte" size={28} />
                  <p>Ton carnet : des listes, des idées, un dessin.</p>
                  <p className="kbvs">Choisis une note à gauche, ou « Nouvelle note ».</p>
                </div>
                )
            : note
              ? <Lecture note={note} ouvrir={ouvrirChemin} />
              : (
                <div className="kbvide">
                  <IconDossier size={28} />
                  <p>Ta base de connaissance, à part de l'agenda.</p>
                  <p className="kbvs">Choisis une note à gauche, ou cherche un mot.</p>
                </div>
                )}
        </div>
      </div>
      {message
        ? (
          <div className="toast kbtoast" key={message.id}>
            <span>{message.texte}</span>
            {message.annuler ? <button onClick={() => { message.annuler(); setMessage(null) }}>Annuler</button> : null}
          </div>
          )
        : null}
    </div>
  )
}
