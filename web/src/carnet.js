/**
 * The notebook editor, mounted in a plain element by Kb.jsx.
 *
 * Plain DOM and not React on purpose: every line is a contentEditable, and a
 * React render in the middle of typing rewrites the field and throws the
 * caret back to the start (the trap described in "Le champ de saisie n'est
 * jamais réécrit pendant la frappe"). Here the model changes, the DOM being
 * typed in is kept, and only a structural gesture (a new line, a box) redraws.
 *
 * Four kinds of note, one structure (server/kb/carnet.js writes the file):
 * - lines (`type: 'lignes'`): text and boxes mixed, Enter makes the next line
 *   of the same kind, a checked box is struck through and STAYS IN PLACE. A
 *   line is markdown: formatted while the caret is elsewhere, its source under
 *   the caret (note-md.js, ligneMd), as in the outliner;
 * - drawing (`'dessin'`): strokes on a 1000 × 625 sheet, mouse, finger or pen;
 * - mind map (`'carte'`): bubbles linked to their parent, dragged, renamed;
 * - a brand-new note (`type: null`) asks which of the four it will be.
 *
 * `changer(note)` is called after every change: the caller saves (debounced)
 * and refreshes its list. The note object is owned here; the caller may update
 * `path` on it after a save that renamed the file.
 */
import { onde, arrivee, deplier } from './fx.js'
import { escapeHtml as esc } from './markdown.js'
import { ligneMd, inlineMd, contextesMd } from './note-md.js'

/* ------------------------------------------------------------------ */
/* Kinds, colours and icons, shared with Kb.jsx                         */
/* ------------------------------------------------------------------ */

export const GENRES = {
  texte: { nom: 'Texte', h: 210, desc: 'écrire librement, ou dicter' },
  liste: { nom: 'Liste', h: 168, desc: 'des cases à cocher qui restent en place' },
  dessin: { nom: 'Dessin', h: 28, desc: 'à la main : souris, doigt ou stylet' },
  carte: { nom: 'Carte mentale', h: 280, desc: 'des bulles reliées, à déplacer' },
  vide: { nom: 'Nouvelle', h: 220, desc: '' }
}

export const genre = n => !n ? 'vide' : n.type === 'dessin' || n.type === 'carte' ? n.type
  : !n.type ? 'vide' : (n.lignes || []).some(l => l.t === 'c') ? 'liste' : 'texte'

/* The drawings are inner SVG markup: Kb.jsx and this module draw the same. */
export const TRACES = {
  texte: '<path d="M6 3.5h8l4.5 4.5v12.5H6Z"/><path d="M14 3.5V8h4.5M9 12h6.5M9 15.5h6.5M9 8.5h2.5"/>',
  liste: '<rect x="3.5" y="4" width="5" height="5" rx="1"/><path d="m4.8 6.6 1 1 1.6-2"/><rect x="3.5" y="14" width="5" height="5" rx="1"/><path d="M12 6.5h8.5M12 16.5h8.5"/>',
  dessin: '<path d="M4.5 19.5 5.4 15 15.6 4.8a2.1 2.1 0 0 1 3 3L8.4 18l-3.9 1.5Z"/><path d="m13.8 6.6 3 3"/>',
  carte: '<circle cx="12" cy="12" r="3"/><circle cx="4.5" cy="5.5" r="2"/><circle cx="19.5" cy="5.5" r="2"/><circle cx="4.5" cy="18.5" r="2"/><circle cx="19.5" cy="18.5" r="2"/><path d="M9.7 10.2 6 7M14.3 10.2 18 7M9.7 13.8 6 17M14.3 13.8 18 17"/>',
  vide: '<path d="M12 5.5v13M5.5 12h13"/>',
  plus: '<path d="M12 5.5v13M5.5 12h13"/>',
  undo: '<path d="M4 9.5h10a5 5 0 0 1 0 10h-5"/><path d="m8 5.5-4 4 4 4"/>',
  trash: '<path d="M4.5 7h15M10 7V4.5h4V7M6.5 7l1 12.5h9l1-12.5"/>',
  modifier: '<path d="M5 19h4L19.5 8.5a2.1 2.1 0 0 0-3-3L6 16v3"/><path d="m14.5 7.5 2 2"/>'
}
export const svg = (nom, s = 16) => `<svg viewBox="0 0 24 24" width="${s}" height="${s}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${TRACES[nom] || ''}</svg>`

/* ------------------------------------------------------------------ */
/* Drawing                                                             */
/* ------------------------------------------------------------------ */

const W = 1000
const H = 625
const PALETTE = { t: '--txt', a: '--acc', w: '--warn', d: '--done' }
const couleur = k => getComputedStyle(document.documentElement).getPropertyValue(PALETTE[k] || '--txt').trim() || '#888'

/** Paints strokes on a canvas sized by CSS. Also used for the list thumbnails. */
export function peindre (cv, traits) {
  const r = cv.getBoundingClientRect()
  const dpr = window.devicePixelRatio || 1
  if (!r.width) return
  cv.width = Math.round(r.width * dpr)
  cv.height = Math.round(r.height * dpr)
  const g = cv.getContext('2d')
  g.setTransform(cv.width / W, 0, 0, cv.height / H, 0, 0)
  g.lineCap = 'round'
  g.lineJoin = 'round'
  // A thin sheet (a phone, a thumbnail) would make the line a hair: thicken.
  const k = r.width < 500 ? Math.min(4, 500 / r.width) : 1
  for (const t of traits || []) {
    const q = t.p
    if (!q?.length) continue
    g.strokeStyle = couleur(t.c)
    g.lineWidth = (t.w || 4) * k
    g.beginPath()
    g.moveTo(q[0][0], q[0][1])
    if (q.length === 1) g.lineTo(q[0][0] + 0.5, q[0][1])
    for (let i = 1; i < q.length - 1; i++) g.quadraticCurveTo(q[i][0], q[i][1], (q[i][0] + q[i + 1][0]) / 2, (q[i][1] + q[i + 1][1]) / 2)
    if (q.length > 1) g.lineTo(q[q.length - 1][0], q[q.length - 1][1])
    g.stroke()
  }
}

/* ------------------------------------------------------------------ */
/* Mind map helpers                                                    */
/* ------------------------------------------------------------------ */

const BRANCHES = [28, 168, 330, 210, 48, 265]
const racine = n => n.noeuds.find(x => !x.p)
const enfants = (n, id) => n.noeuds.filter(x => x.p === id)
const parId = (n, id) => n.noeuds.find(x => x.id === id)
function teinte (n, x) {
  if (!x.p) return 250
  let k = x
  while (k.p && parId(n, k.p)?.p) k = parId(n, k.p)
  return BRANCHES[Math.max(0, enfants(n, racine(n).id).indexOf(k)) % BRANCHES.length]
}
const niveau = (n, x) => { let k = 0; let y = x; while (y?.p) { k++; y = parId(n, y.p) } return k }
function lien (n, x) {
  const a = parId(n, x.p)
  if (!a) return ''
  const mx = (a.x + x.x) / 2
  return `<path style="--h:${teinte(n, x)}" d="M${a.x},${a.y} C${mx},${a.y} ${mx},${x.y} ${x.x},${x.y}" vector-effect="non-scaling-stroke"/>`
}
const ANGLES = [-150, -30, 150, 30, -90, 90, 180, 0].map(a => a * Math.PI / 180)
function placer (n, par) {
  const rac = racine(n)
  const k = enfants(n, par.id).length
  let a, d
  if (par === rac) { a = ANGLES[k % ANGLES.length]; d = 1 } else {
    a = Math.atan2(par.y - rac.y, par.x - rac.x) + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.5
    d = 0.62
  }
  return {
    x: Math.round(Math.max(60, Math.min(W - 60, par.x + Math.cos(a) * 250 * d))),
    y: Math.round(Math.max(30, Math.min(H - 30, par.y + Math.sin(a) * 160 * d)))
  }
}

/* ------------------------------------------------------------------ */
/* The editor                                                          */
/* ------------------------------------------------------------------ */

const c = (x, ok = false) => ({ t: 'c', x, ok })
const p = x => ({ t: 'p', x })
const dateFr = iso => { const [, m, d] = String(iso || '').split('-'); return d && m ? `${d}/${m}` : '' }

export function monterEditeur (host, n, { changer = () => {}, toast = () => {}, ouvrirLien = () => {} } = {}) {
  const st = { sel: null, couleur: 't', dernier: null, observe: null, glisse: null, trait: null }
  const signaler = () => changer(n)

  /* ---------- drawing the whole note ---------- */
  function dessiner () {
    st.observe?.disconnect()
    st.observe = null
    const g = genre(n)
    const tete = `<h1 contenteditable="true" spellcheck="false">${esc(n.titre || '')}</h1>
      <div class="cnd"><span class="g" style="--h:${GENRES[g].h}">${svg(g, 12)}${GENRES[g].nom}</span>${n.cree ? `· créée le ${dateFr(n.cree)}` : ''}${n.epingle ? ' · épinglée' : ''}</div>`
    if (!n.type) {
      host.innerHTML = `<div class="cned">${tete}
        <p class="choix-q">Qu'est-ce que tu veux faire ?</p>
        <div class="choix">${['texte', 'liste', 'dessin', 'carte'].map(k => `<button class="ch" data-genre="${k}" style="--h:${GENRES[k].h}"><span class="ch-ico">${svg(k, 20)}</span><span><b>${GENRES[k].nom}</b><span>${GENRES[k].desc}</span></span></button>`).join('')}</div>
        <div class="cnaide">Tape d'abord un titre si tu veux ; <kbd>Entrée</kbd> dans le titre choisit Texte.</div></div>`
      host.querySelectorAll('[data-genre]').forEach(b => { b.onclick = () => choisir(b.dataset.genre) })
      deplier([...host.querySelectorAll('.ch')])
      return
    }
    if (n.type === 'dessin') return dessinerFeuille(tete)
    if (n.type === 'carte') return dessinerCarte(tete)
    const cx = contextes()
    const fs = (n.lignes || []).map((l, i) => forme(l, cx[i]))
    host.innerHTML = `<div class="cned">${tete}
      <div class="cls">${(n.lignes || []).map((l, i) => ligne(l, i, fs[i])).join('')}</div>
      <div class="cnaide"><kbd>Entrée</kbd> ligne suivante · <kbd>⌫</kbd> au début enlève la case · le bouton case transforme la ligne · le markdown se met en forme : <b>## titre</b>, <b>- puce</b>, <b>**gras**</b></div></div>`
    host.querySelectorAll('.cl .ct').forEach((ct, i) => { ct._html = fs[i].html })
  }
  const ligne = (l, i, f) => `<div class="${classes(l, f)}" data-i="${i}"${f.style ? ` style="${f.style}"` : ''}>${l.t === 'c' ? `<button class="cb${l.ok ? ' on' : ''}" aria-label="cocher"></button>` : ''}<span class="ct" contenteditable="true" spellcheck="true" data-ph="${l.t === 'c' ? 'Élément de liste' : 'Écris ici'}">${f.html}</span></div>`

  /* ---------- markdown: formatted at rest, the source under the caret ---------- */
  // A box carries inline formatting only; a text line can be a heading, a bullet...
  const forme = (l, ctx) => l.t === 'c' ? { cls: '', style: '', html: inlineMd(l.x) } : ligneMd(l.x, ctx)
  const classes = (l, f, brut = false) => `cl ${l.t}${l.ok ? ' ok' : ''}${f.cls ? ` ${f.cls}` : ''}${brut ? ' md-src' : ''}`
  const contextes = () => contextesMd((n.lignes || []).map(l => l.t === 'p' ? l.x : null))
  /** The row takes the shape of its source (a heading stays large while edited). */
  function habiller (cl, brut) {
    const i = +cl.dataset.i
    const l = n.lignes[i]
    if (!l) return null
    const f = forme(l, contextes()[i])
    cl.className = classes(l, f, brut)
    cl.style.cssText = f.style
    return f
  }
  /** Back to formatted, every row the caret is not in: a fence typed above changes the lines below. */
  function reformer () {
    const cx = contextes()
    host.querySelectorAll('.cl').forEach(cl => {
      if (cl.contains(document.activeElement)) return
      const l = n.lignes[+cl.dataset.i]
      const ct = cl.querySelector('.ct')
      if (!l || !ct) return
      const f = forme(l, cx[+cl.dataset.i])
      cl.className = classes(l, f)
      cl.style.cssText = f.style
      // Compared to what was last written, never to innerHTML (the browser
      // re-serialises it): a field rewritten for nothing loses its caret.
      if (ct._html !== f.html) { ct.innerHTML = f.html; ct._html = f.html }
    })
  }
  /** The field shows its source; the caret is placed by the caller. */
  function enBrut (ct) {
    const cl = ct.closest('.cl')
    if (cl.classList.contains('md-src')) return false
    const l = n.lignes[+cl.dataset.i]
    habiller(cl, true)
    // A line without any mark is the same text both ways: untouched, the
    // caret stays where the click put it.
    if (ct.textContent === l.x && !ct.firstElementChild) return false
    ct.textContent = l.x
    ct._html = null
    return true
  }
  /** Where, in the text of a field, the pointer is. */
  function sousPointeur (ct, x, y) {
    let node, off
    if (document.caretPositionFromPoint) { const q = document.caretPositionFromPoint(x, y); node = q?.offsetNode; off = q?.offset } else if (document.caretRangeFromPoint) { const q = document.caretRangeFromPoint(x, y); node = q?.startContainer; off = q?.startOffset }
    if (!node || !ct.contains(node)) return null
    const r = document.createRange()
    r.selectNodeContents(ct)
    r.setEnd(node, off)
    return r.toString().length
  }
  /* The rendered text is the source minus its marks (note-md.js): walk both
     side by side to find, in the source, the character the click was before. */
  function versSource (vu, src, k) {
    if (k == null || k >= vu.length) return src.length
    let j = 0
    for (let a = 0; a <= k; a++) {
      const at = src.indexOf(vu[a], j)
      if (a === k) return at < 0 ? j : at
      if (at >= 0) j = at + 1
    }
    return src.length
  }

  function choisir (g) {
    if (g === 'texte') { n.type = 'lignes'; n.lignes = [p('')] }
    if (g === 'liste') { n.type = 'lignes'; n.lignes = [c('')] }
    if (g === 'dessin') { n.type = 'dessin'; n.traits = [] }
    if (g === 'carte') { n.type = 'carte'; n.noeuds = [{ id: 'r', t: n.titre || 'Idée centrale', x: W / 2, y: Math.round(H / 2), p: null }]; st.sel = 'r' }
    dessiner()
    if (n.type === 'lignes') poser(0, 0)
    signaler()
  }

  /* ---------- lines ---------- */
  function caret (el) {
    const s = window.getSelection()
    if (!s.rangeCount) return 0
    const r = s.getRangeAt(0).cloneRange()
    r.selectNodeContents(el)
    r.setEnd(s.getRangeAt(0).startContainer, s.getRangeAt(0).startOffset)
    return r.toString().length
  }
  function curseur (el, pos) {
    const t = el.firstChild
    const r = document.createRange()
    if (t) r.setStart(t, Math.min(pos, t.length)); else r.setStart(el, 0)
    r.collapse(true)
    const s = window.getSelection()
    s.removeAllRanges()
    s.addRange(r)
  }
  function poser (i, pos) {
    const ct = host.querySelector(`.cl[data-i="${i}"] .ct`)
    if (!ct) return
    enBrut(ct)
    ct.focus()
    curseur(ct, pos)
  }
  function refaire (i, pos, nouvelle = false) {
    dessiner()
    poser(i, pos)
    if (nouvelle) arrivee(host.querySelector(`.cl[data-i="${i}"]`))
    signaler()
  }

  /* Reached by the keyboard (Tab) or by a script: the source, the caret at the end. */
  const onFocus = e => {
    const cl = e.target.closest?.('.cl')
    if (!cl) return
    st.dernier = +cl.dataset.i
    const ct = e.target.closest('.ct')
    if (ct && enBrut(ct)) curseur(ct, n.lignes[+cl.dataset.i].x.length)
  }
  const onBlur = e => {
    if (!e.target.closest?.('.cl.md-src')) return
    // The window lost focus (another app, another tab): the line stays as it
    // is, and the caret is still there on the way back.
    if (!document.hasFocus()) return
    reformer()
  }
  /* A press on a line at rest is handled here, not by the browser: it would
     put the caret in the formatted text, then lose it when the text turns
     into its source (Chrome places it after the focus, at the start). The
     place of the press is read on the formatted line, then found in the source. */
  const onMouse = e => {
    const ct = e.target.closest?.('.ct')
    if (!ct || e.button !== 0 || ct.closest('.cl').classList.contains('md-src')) return
    e.preventDefault()
    // A link stays a link at rest (as in the outliner).
    const a = e.target.closest('a')
    if (a) {
      if (a.classList.contains('kbwiki')) ouvrirLien(a.dataset.note)
      else window.open(a.href, '_blank', 'noopener')
      return
    }
    const vu = ct.textContent
    const k = sousPointeur(ct, e.clientX, e.clientY)
    ct.focus()
    curseur(ct, versSource(vu, n.lignes[+ct.closest('.cl').dataset.i].x, k))
  }
  const onClick = e => {
    const cb = e.target.closest?.('.cl .cb')
    if (!cb || n.type !== 'lignes') return
    const i = +cb.closest('.cl').dataset.i
    const l = n.lignes[i]
    l.ok = !l.ok
    cb.classList.toggle('on', l.ok)
    cb.closest('.cl').classList.toggle('ok', l.ok)
    if (l.ok) onde(cb)
    signaler()
  }
  const onInput = e => {
    if (e.target.matches?.('h1')) {
      const avant = n.titre || ''
      n.titre = e.target.textContent
      if (n.type === 'carte' && racine(n) && [avant, 'Idée centrale'].includes(racine(n).t)) {
        // The centre of a map follows the title as long as it says the same.
        racine(n).t = n.titre || 'Idée centrale'
        const b = host.querySelector('.bulle.racine')
        if (b) b.textContent = racine(n).t
      }
      signaler()
      return
    }
    const cl = e.target.closest?.('.cl')
    if (cl && n.type === 'lignes') { n.lignes[+cl.dataset.i].x = e.target.textContent; habiller(cl, true); signaler() }
  }
  const onKey = e => {
    if (e.target.matches?.('h1') && e.key === 'Enter') {
      e.preventDefault()
      if (!n.type) { choisir('texte'); return }
      if (n.type === 'lignes') { if (!n.lignes.length) n.lignes.push(p('')); refaire(0, 0) } else e.target.blur()
      return
    }
    const cl = e.target.closest?.('.cl')
    if (!cl || n.type !== 'lignes') return
    const i = +cl.dataset.i
    const l = n.lignes[i]
    const pos = caret(e.target)
    if (e.key === 'Enter') {
      e.preventDefault()
      if (l.t === 'c' && !l.x) { l.t = 'p'; delete l.ok; refaire(i, 0); return }
      // A bullet or a number goes on to the next line; Enter on an empty one ends the list.
      const puce = l.t === 'p' && l.x.match(/^(\s*)([-*+•]|\d+[.)])\s+/)
      if (puce && pos >= puce[0].length) {
        if (!l.x.slice(puce[0].length).trim()) { l.x = ''; refaire(i, 0); return }
        const marque = /\d/.test(puce[2]) ? `${parseInt(puce[2], 10) + 1}${puce[2].slice(-1)}` : puce[2]
        const tete = `${puce[1]}${marque} `
        n.lignes.splice(i + 1, 0, p(tete + l.x.slice(pos)))
        l.x = l.x.slice(0, pos)
        refaire(i + 1, tete.length, true)
        return
      }
      const reste = l.x.slice(pos)
      l.x = l.x.slice(0, pos)
      n.lignes.splice(i + 1, 0, l.t === 'c' ? c(reste) : p(reste))
      refaire(i + 1, 0, true)
    } else if (e.key === 'Backspace' && pos === 0 && !window.getSelection().toString()) {
      if (l.t === 'c') { e.preventDefault(); l.t = 'p'; delete l.ok; refaire(i, 0); return }
      if (i > 0) {
        e.preventDefault()
        const prev = n.lignes[i - 1]
        const joint = prev.x.length
        prev.x += l.x
        n.lignes.splice(i, 1)
        refaire(i - 1, joint)
      }
    } else if (e.key === 'ArrowUp' && pos === 0 && i > 0) { e.preventDefault(); poser(i - 1, n.lignes[i - 1].x.length) } else if (e.key === 'ArrowDown' && pos === l.x.length && i < n.lignes.length - 1) { e.preventDefault(); poser(i + 1, 0) }
  }
  /* Pasting keeps the text only: a pasted page would carry its own markup in. */
  const onPaste = e => {
    if (!e.target.closest?.('.ct, h1')) return
    e.preventDefault()
    const t = (e.clipboardData?.getData('text/plain') || '').replace(/\s*\n\s*/g, ' ')
    document.execCommand('insertText', false, t)
  }
  host.addEventListener('focusin', onFocus)
  host.addEventListener('focusout', onBlur)
  host.addEventListener('mousedown', onMouse)
  host.addEventListener('click', onClick)
  host.addEventListener('input', onInput)
  host.addEventListener('keydown', onKey)
  host.addEventListener('paste', onPaste)

  /* ---------- drawing ---------- */
  function dessinerFeuille (tete) {
    host.innerHTML = `<div class="cned">${tete}
      <div class="dz-outils">${Object.keys(PALETTE).map(k => `<button class="pastille${st.couleur === k ? ' on' : ''}" data-c="${k}" style="--c:var(${PALETTE[k]})" title="Couleur"></button>`).join('')}
        <span class="sep"></span>
        <button class="btn sm nu" data-d="annuler">${svg('undo', 14)}Annuler le trait</button>
        <button class="btn sm nu" data-d="effacer">${svg('trash', 14)}Tout effacer</button></div>
      <div class="feuille"><canvas></canvas></div>
      <div class="cnaide">Dessine à la souris, au doigt ou au stylet. Le dessin s'enregistre tout seul, en image à côté de la note.</div></div>`
    const cv = host.querySelector('canvas')
    const zone = host.querySelector('.feuille')
    const repeindre = () => peindre(cv, n.traits)
    st.observe = new ResizeObserver(repeindre)
    st.observe.observe(zone)
    host.querySelectorAll('[data-c]').forEach(b => {
      b.onclick = () => { st.couleur = b.dataset.c; host.querySelectorAll('[data-c]').forEach(x => x.classList.toggle('on', x === b)) }
    })
    host.querySelector('[data-d="annuler"]').onclick = () => { n.traits.pop(); repeindre(); signaler() }
    host.querySelector('[data-d="effacer"]').onclick = () => {
      if (!n.traits.length) return
      const avant = n.traits
      n.traits = []
      repeindre()
      signaler()
      toast('Dessin effacé', () => { n.traits = avant; repeindre(); signaler() })
    }
    const pos = e => { const r = zone.getBoundingClientRect(); return [Math.round((e.clientX - r.left) / r.width * W), Math.round((e.clientY - r.top) / r.height * H)] }
    zone.onpointerdown = e => {
      zone.setPointerCapture(e.pointerId)
      st.trait = { c: st.couleur, w: 4, p: [pos(e)] }
      n.traits.push(st.trait)
      repeindre()
    }
    zone.onpointermove = e => {
      if (!st.trait) return
      // The extra points a pen or a finger sends between two frames.
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e]
      for (const x of evs.length ? evs : [e]) st.trait.p.push(pos(x))
      repeindre()
    }
    zone.onpointerup = zone.onpointercancel = () => { if (!st.trait) return; st.trait = null; signaler() }
  }

  /* ---------- mind map ---------- */
  function dessinerCarte (tete) {
    host.innerHTML = `<div class="cned">${tete}
      <div class="dz-outils">
        <button class="btn sm" data-m="ajout">${svg('plus', 14)}Bulle</button>
        <button class="btn sm nu" data-m="nom">${svg('modifier', 14)}Renommer</button>
        <button class="btn sm nu" data-m="suppr">${svg('trash', 14)}Supprimer la bulle</button></div>
      <div class="mm"></div>
      <div class="cnaide">Clique une bulle, puis <b>Bulle</b> pour lui ajouter une branche. Glisse une bulle pour la déplacer, double-clique pour la renommer.</div></div>`
    const mm = host.querySelector('.mm')
    const liens = () => `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${n.noeuds.filter(x => x.p).map(x => lien(n, x)).join('')}</svg>`
    const rendre = () => {
      mm.innerHTML = liens() + n.noeuds.map(x => `<div class="bulle ${x.p ? `n${Math.min(niveau(n, x), 2)}` : 'racine'}${st.sel === x.id ? ' sel' : ''}" data-id="${esc(x.id)}" style="--h:${teinte(n, x)};left:${x.x / 10}%;top:${x.y / 6.25}%">${esc(x.t) || '&nbsp;'}</div>`).join('')
    }
    rendre()
    const editer = id => {
      const b = mm.querySelector(`[data-id="${CSS.escape(id)}"]`)
      if (!b) return
      b.contentEditable = 'true'
      b.focus()
      const r = document.createRange()
      r.selectNodeContents(b)
      const s = getSelection()
      s.removeAllRanges()
      s.addRange(r)
      b.onblur = () => {
        const x = parId(n, id)
        if (x) x.t = b.textContent.replace(/\s+/g, ' ').trim() || x.t
        b.onblur = null
        rendre()
        signaler()
      }
      b.onkeydown = e => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); b.blur() } }
    }
    mm.onpointerdown = e => {
      const b = e.target.closest('.bulle')
      if (!b || b.isContentEditable) return
      st.glisse = { id: b.dataset.id, x0: e.clientX, y0: e.clientY, bouge: false, b, ptr: e.pointerId }
    }
    mm.onpointermove = e => {
      const g = st.glisse
      if (!g) return
      if (!g.bouge && Math.hypot(e.clientX - g.x0, e.clientY - g.y0) < 4) return
      // Captured only once the drag starts: a capture from the press would
      // send the double click to the map instead of the bubble.
      if (!g.bouge) mm.setPointerCapture(g.ptr)
      g.bouge = true
      g.b.classList.add('glisse')
      const r = mm.getBoundingClientRect()
      const x = parId(n, g.id)
      x.x = Math.max(40, Math.min(W - 40, Math.round((e.clientX - r.left) / r.width * W)))
      x.y = Math.max(25, Math.min(H - 25, Math.round((e.clientY - r.top) / r.height * H)))
      g.b.style.left = `${x.x / 10}%`
      g.b.style.top = `${x.y / 6.25}%`
      mm.querySelector('svg').outerHTML = liens()
    }
    mm.onpointerup = mm.onpointercancel = () => {
      const g = st.glisse
      if (!g) return
      st.glisse = null
      g.b.classList.remove('glisse')
      if (g.bouge) signaler()
      else { st.sel = g.id; mm.querySelectorAll('.bulle').forEach(b => b.classList.toggle('sel', b.dataset.id === g.id)) }
    }
    mm.ondblclick = e => { const b = e.target.closest('.bulle'); if (b) { st.sel = b.dataset.id; editer(b.dataset.id) } }
    host.querySelector('[data-m="ajout"]').onclick = () => {
      const par = parId(n, st.sel) || racine(n)
      const x = { id: `b${Date.now().toString(36)}`, t: 'Nouvelle idée', p: par.id, ...placer(n, par) }
      n.noeuds.push(x)
      st.sel = x.id
      rendre()
      arrivee(mm.querySelector(`[data-id="${x.id}"]`))
      editer(x.id)
      signaler()
    }
    host.querySelector('[data-m="nom"]').onclick = () => { if (st.sel) editer(st.sel) }
    host.querySelector('[data-m="suppr"]').onclick = () => {
      const x = parId(n, st.sel)
      if (!x || !x.p) { toast('Choisis une bulle, pas le centre'); return }
      const partir = new Set([x.id])
      let encore = true
      while (encore) { encore = false; for (const y of n.noeuds) if (y.p && partir.has(y.p) && !partir.has(y.id)) { partir.add(y.id); encore = true } }
      const avant = n.noeuds
      n.noeuds = n.noeuds.filter(y => !partir.has(y.id))
      st.sel = x.p
      rendre()
      signaler()
      toast(`« ${x.t} » supprimée`, () => { n.noeuds = avant; rendre(); signaler() })
    }
  }

  dessiner()

  return {
    note: () => n,
    /** A toolbar gesture: 'case' (box on the current line). */
    action (act) {
      if (act === 'case' && n.type === 'lignes') {
        const i = st.dernier
        if (i == null || !n.lignes[i]) { n.lignes.push(c('')); refaire(n.lignes.length - 1, 0, true); return }
        const l = n.lignes[i]
        if (l.t === 'c') { l.t = 'p'; delete l.ok } else { l.t = 'c'; l.ok = false }
        refaire(i, l.x.length)
      }
    },
    /** Dictated text: a new line of the note's kind, at the end. */
    ajouter (texte) {
      if (n.type !== 'lignes') return
      const liste = n.lignes.some(l => l.t === 'c')
      // An empty last line takes the text instead of leaving a hole.
      const der = n.lignes[n.lignes.length - 1]
      if (der && !der.x) der.x = texte
      else n.lignes.push(liste ? c(texte) : p(texte))
      refaire(n.lignes.length - 1, 9999, true)
    },
    /** The note changed elsewhere (another screen, an agent): take it, unless typing here. */
    remplacer (n2) {
      if (host.contains(document.activeElement) && document.activeElement !== document.body) return false
      if (st.trait || st.glisse) return false
      Object.keys(n).forEach(k => delete n[k])
      Object.assign(n, n2)
      dessiner()
      return true
    },
    focusTitre () { host.querySelector('h1')?.focus() },
    /** Redraw after a change made from outside (pinned, for instance). */
    redessiner () { if (!host.contains(document.activeElement)) dessiner() },
    detruire () {
      st.observe?.disconnect()
      host.removeEventListener('focusin', onFocus)
      host.removeEventListener('focusout', onBlur)
      host.removeEventListener('mousedown', onMouse)
      host.removeEventListener('click', onClick)
      host.removeEventListener('input', onInput)
      host.removeEventListener('keydown', onKey)
      host.removeEventListener('paste', onPaste)
      host.innerHTML = ''
    }
  }
}
