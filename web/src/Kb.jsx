import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from './api.js'
import { renderNote } from './note-md.js'
import { IconClose } from './Icons.jsx'
// The component carries its stylesheet: that way the screen cannot
// arrive in the application without its rules, and main.jsx has nothing to know.
import './kb.css'

/**
 * The knowledge base screen.
 *
 * It is a brick apart from the to-do: one comes here to CONSULT it, not to check it off.
 * Only two things: the tree (I know where it is filed) and the
 * search (I know what it says), on the left; the note, on the right.
 *
 * Writing does not happen here: it goes through the agent's tools and through
 * the files. One more editor would be a second writing path to maintain
 * for a use the user already does by dictating.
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


/* The same little localStorage reader as in App.jsx: a screen state that
   does not survive the tab closing is not a preference. */
const store = {
  get: (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v) } catch { return d } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch {} }
}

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
        // The folder icon replaces the chevron: it says the family
        // (its hue), the level (its shade) and the state (flap closed or lifted).
        // Three pieces of information for a single mark, where two used to be needed.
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
            // The note carries its folder colour, toned down: one sees
            // which family it belongs to without the list becoming a Christmas tree.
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
/* The screen                                                          */
/* ------------------------------------------------------------------ */

export default function Kb ({ visible = true, onToast }) {
  const [arbre, setArbre] = useState(null)
  // Folders are CLOSED by default and the open state survives the
  // session: a column filed yesterday must reopen as it was.
  const [ouverts, setOuverts] = useState(() => new Set(store.get('kb-ouverts', [])))
  const [courant, setCourant] = useState(() => store.get('kb-courant', null))
  const [note, setNote] = useState(null)
  const [q, setQ] = useState('')
  const [found, setFound] = useState(null)
  // On a phone, the centre stays hidden until a note has been opened.
  const [compact, setCompact] = useState(false)
  const bodyRef = useRef(null)

  // NO call is made until the screen has been visible once. The
  // component is mounted permanently (hiding it by unmounting would lose the expanded
  // tree and the open note), so its effects used to fire at the opening of
  // the application, for a screen one does not open. We note the visit, a
  // single time.
  const [seen, setSeen] = useState(visible)
  useEffect(() => { if (visible) setSeen(true) }, [visible])

  useEffect(() => {
    if (!seen || arbre) return
    api.kbTree().then(setArbre).catch(() => {})
    // Landing: the last note read, if it still exists.
    const chemin = store.get('kb-courant', null)
    if (chemin) api.kbNote(chemin).then(setNote).catch(() => {})
  }, [seen, arbre])

  /**
   * The base refreshes itself, like the agenda.
   *
   * The knowledge base moves without this screen knowing: the agent
   * writes a note in a conversation, Claude Code files one from the MCP
   * server. Without this reminder, one had to close and reopen the application to see
   * anything, which is exactly the defect the rest of the project
   * forbids itself (see "The screen never shows a wait").
   *
   * Two moments, and only two: arriving on the screen, and coming back to the
   * foreground while already on it. No regular polling, there is
   * nothing moving on its own while one reads a note.
   */
  const refresh = useRef(() => {})
  refresh.current = () => {
    api.kbTree().then(setArbre).catch(() => {})
    if (courant) api.kbNote(courant).then(setNote).catch(() => {})
  }

  useEffect(() => {
    if (!visible) return
    refresh.current()
    const onReturn = () => { if (document.visibilityState === 'visible') refresh.current() }
    document.addEventListener('visibilitychange', onReturn)
    return () => document.removeEventListener('visibilitychange', onReturn)
  }, [visible])

  const ouvrir = chemin => {
    setCourant(chemin)
    store.set('kb-courant', chemin)
    setCompact(true)
    api.kbNote(chemin).then(setNote).catch(() => setNote(null))
    if (bodyRef.current) bodyRef.current.scrollTop = 0
  }

  const root = arbre ? arbre.arbre : null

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

  /* The note body, without what only serves the model (see note-md.js). The
     wiki-links [[chemin|Titre]] of the text stay clickable. */
  const html = useMemo(() => note ? renderNote(note.body, note.title) : '', [note])

  /* Mounted permanently, hidden when another screen is being looked at: same pattern
     as .calwrap in App.jsx, so the tree / note state survives. */
  return (
    <div className={`kb${compact ? ' lu' : ''}`} style={visible ? undefined : { display: 'none' }}>
      <aside className="kbcol">
        <div className="kbfind">
          <IconRecherche size={14} />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="chercher dans les notes"
            onKeyDown={e => { if (e.key === 'Escape') setQ('') }} />
          {q ? <button className="btn ico sm nu" onClick={() => setQ('')} title="Effacer"><IconClose size={14} /></button> : null}
        </div>

        <div className="kbliste">
          {found
            ? (
              <div className="kbres">
                <div className="kbrestitre">
                  {found.resultats.length
                    ? `${found.resultats.length} note${found.resultats.length > 1 ? 's' : ''}`
                    : 'rien de trouvé'}
                </div>
                {found.resultats.map(r => (
                  <button key={r.path} className={`kbresit${courant === r.path ? ' on' : ''}`} onClick={() => ouvrir(r.path)}>
                    <span className="kbrt">
                      <span className="kbpast" style={{ background: noteColor(r.path) }} />
                      <span>{r.title}</span>
                    </span>
                    <span className="kbrx">{r.extrait}</span>
                    <span className="kbrp">{r.path}</span>
                  </button>
                ))}
              </div>
              )
            : root
                ? (
                  <Branche noeud={root} ouverts={ouverts} basculer={basculer} courant={courant} ouvrir={ouvrir} />
                  )
                : null}
        </div>

        {arbre ? <div className="kbpied">{arbre.total} notes · {arbre.dossiers} dossiers</div> : null}
      </aside>

      <div className="kbmain">
        <div className="kbtabs">
          <button className="btn ico nu kbback" onClick={() => setCompact(false)} title="Revenir à l'arborescence">
            <IconRetour size={16} />
          </button>
          <span className="kbtitre">{note?.title || 'Note'}</span>
          <div className="kbsp" />
          {note ? <span className="kbpath">{note.path}</span> : null}
        </div>

        <div className="kbbody" ref={bodyRef}>
          {note
              ? (
                /* The note reads from top to bottom: the title, the TL;DR (its thesis,
                   what it asserts in one sentence), then the text. The other
                   fields (contre, exception, sert_a) and the mesh stay
                   in the file for the model, they are not displayed. */
                <article className="kbnote">
                  <header className="kbn-tete">
                    <h1>{note.title}</h1>
                    <div className="kbmeta">
                      <span className="kbpast" style={{ background: noteColor(note.path) }} />
                      <span>{note.path.split('/').slice(0, -1).map(readableName).join(' / ') || 'racine'}</span>
                      {note.updated ? <span>· {note.updated.slice(0, 10)}</span> : null}
                    </div>
                  </header>

                  {note.these ? <p className="kbtldr"><span>TL;DR</span>{note.these}</p> : null}

                  <div className="kbmd" dangerouslySetInnerHTML={{ __html: html }}
                    onClick={e => {
                      const a = e.target.closest && e.target.closest('a.kbwiki')
                      if (!a) return
                      const p = a.dataset.note
                      ouvrir(p.endsWith('.md') ? p : `${p}.md`)
                    }} />
                </article>
                )
              : (
                <div className="kbvide">
                  <IconDossier size={28} />
                  <p>Ta base de connaissance, à part de l'agenda.</p>
                  <p className="kbvs">Choisis une note à gauche, ou cherche un mot.</p>
                </div>
                )}
        </div>
      </div>
    </div>
  )
}
