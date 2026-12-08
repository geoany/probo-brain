/**
 * End to end of the KB screen: the notebook and the reading of a knowledge
 * note, on a throwaway base, in a real headless Chromium driven like a hand
 * (mouse, keyboard), and checked ON DISK after each gesture.
 *
 *  1. the notebook lists its notes, pinned first, one icon per kind;
 *  2. a box checked on screen becomes `- [x]` in the file, Enter makes the next box;
 *  3. a new note asks its kind; a drawing lands in an SVG next to the note;
 *  4. a mind map: select a bubble, add one, name it; the file is a nested list;
 *  5. a line added by an agent (POST /api/kb/carnet/ajouter) reaches the open screen;
 *  6. pin, delete, then « Annuler » gives the note back;
 *  7. a knowledge note opens on its TLDR, its "see also" with reasons, the
 *     whole note folded; the card fields are not shown;
 *  8. one search for both tabs;
 *  9. the phone: the list, a note, the way back;
 * 10. markdown in a note: formatted at rest, its source under the caret where
 *     the click landed, a list that goes on with Enter, [[links]] that open.
 *
 * Screenshots in $KB_CAPTURES (a temporary folder by default).
 *
 * Run: cd web && npm run build && cd .. && node scripts/e2e-carnet.mjs
 */
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'

const tmp = mkdtempSync(join(tmpdir(), 'kb-e2e-'))
const PORT = 18000 + Math.floor(Math.random() * 1000)
const ORIGIN = `http://localhost:${PORT}`
Object.assign(process.env, {
  AGENDA_TOKEN: 'jeton-test', HOST: '127.0.0.1', PORT: String(PORT), AGENDA_GCAL_ICS: '',
  AGENDA_DB: join(tmp, 'todo.db'), AGENDA_KB: join(tmp, 'kb'), AGENDA_KB_DB: join(tmp, 'kb.db'),
  AGENDA_FILES: join(tmp, 'files'), COFFRE_DB: join(tmp, 'coffre.db'), COFFRE_CLE_MAITRE: join(tmp, 'cle-maitre'),
  COFFRE_ICONES: join(tmp, 'icones'), COFFRE_TG: 'off',
  // No model call from this test: the card job must not run on the seeded notes.
  KB_FICHE_DELAI: '3600000'
})
const KB = process.env.AGENDA_KB
mkdirSync(join(KB, 'savoir'), { recursive: true })
const SHOTS = process.env.KB_CAPTURES || join(tmp, 'captures')
mkdirSync(SHOTS, { recursive: true })

/* ------------------------------ the seeded base ------------------------------ */

writeFileSync(join(KB, 'savoir', 'negocier.md'), `---
title: Négocier
these: La négociation se gagne avant la table.
sert_a: Préparer une négociation.
contre: Le réflexe de couper la poire en deux.
exception: Quand on ne peut pas partir.
---
<!-- tldr -->
La négociation se gagne **avant la table**.

| Outil | L'idée |
|---|---|
| Miroir | Répéter ses trois derniers mots |
| Étiquette | Nommer son émotion |

- **Chercher le non** : il le met en sécurité.
- **Quoi et comment** : jamais pourquoi.

> **Sauf si** tu ne peux pas partir.
<!-- /tldr -->

## L'écoute

Le miroir, l'étiquette, l'audit d'accusation.

## Le prix

L'échelle Ackerman, 65, 85, 95, 100.

<!-- tisse -->
## Voir aussi

- [[savoir/influence|Influence]] : Cialdini donne le levier, Voss le geste.
<!-- /tisse -->
`)
writeFileSync(join(KB, 'savoir', 'influence.md'), `---
title: Influence
these: On réagit à un seul signal.
---

Six leviers : réciprocité, engagement, preuve sociale, sympathie, autorité, rareté.
`)

await import('../server/index.js')
const carnet = await import('../server/kb/carnet.js')
const { reindexer } = await import('../server/kb/index.js')
carnet.ecrireCarnet({ titre: 'Courses', type: 'lignes', epingle: true, creeAt: '2026-12-01 09:00:00', lignes: [{ t: 'c', x: "Lait d'avoine", ok: false }, { t: 'c', x: 'Pain', ok: true }, { t: 'c', x: 'Café', ok: false }] })
carnet.ecrireCarnet({ titre: 'Anniversaire', type: 'carte', creeAt: '2026-12-03 09:00:00', noeuds: [{ id: 'r', t: 'Anniversaire', x: 500, y: 312, p: null }, { id: 'a', t: 'Lieu', x: 270, y: 160, p: 'r' }, { id: 'b', t: 'Repas', x: 730, y: 465, p: 'r' }] })
carnet.ecrireCarnet({ titre: 'Idées', type: 'lignes', creeAt: '2026-12-02 09:00:00', lignes: [{ t: 'p', x: 'Un post sur les appels à froid' }] })
reindexer()

const fichier = p => { try { return readFileSync(join(KB, p), 'utf8') } catch { return '' } }

let ko = 0
const ok = (cond, what, detail = '') => {
  console.log(`${cond ? '  ok  ' : '  KO  '} ${what}${detail ? ` (${detail})` : ''}`)
  if (!cond) ko++
}
const pause = ms => new Promise(r => setTimeout(r, ms))

/* ------------------------------ chromium + CDP ------------------------------ */

const DBG = 19000 + Math.floor(Math.random() * 1000)
const chrome = spawn(process.env.E2E_BROWSER || '/usr/bin/chromium', [
  '--headless=new', `--remote-debugging-port=${DBG}`, `--user-data-dir=${join(tmp, 'chrome')}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1280,860', 'about:blank'
], { stdio: 'ignore' })

let ws; let n = 0
const pending = new Map()
const erreurs = []
async function cdp () {
  for (let i = 0; i < 50; i++) {
    try {
      const l = await (await fetch(`http://127.0.0.1:${DBG}/json/list`)).json()
      const p = l.find(t => t.type === 'page')
      if (p) {
        ws = new WebSocket(p.webSocketDebuggerUrl)
        await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
        ws.onmessage = m => {
          const d = JSON.parse(m.data)
          if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id) }
          if (d.method === 'Runtime.exceptionThrown') erreurs.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text)
        }
        return
      }
    } catch {}
    await pause(200)
  }
  throw new Error('chromium injoignable')
}
const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++n
  pending.set(id, d => d.error ? rej(new Error(`${method}: ${d.error.message}`)) : res(d.result))
  ws.send(JSON.stringify({ id, method, params }))
})
async function js (expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
  return r.result.value
}
async function waitFor (expr, what, ms = 8000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) { if (await js(expr).catch(() => false)) return true; await pause(120) }
  throw new Error(`attendu en vain : ${what}`)
}
async function attendreFichier (test, what, ms = 6000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) { if (test()) return true; await pause(150) }
  return false
}
/* The centre of an element, scrolled into view, in viewport coordinates. */
const centre = sel => js(`(() => { const e = ${sel}; if (!e) throw new Error('absent : ' + ${JSON.stringify(sel)}); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2] })()`)
const souris = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra })
async function clic (sel) { const [x, y] = await centre(sel); await souris('mousePressed', x, y); await souris('mouseReleased', x, y); await pause(150) }
async function glisser (sel, dx, dy) {
  const [x, y] = await centre(sel)
  await souris('mousePressed', x, y)
  for (let i = 1; i <= 10; i++) await souris('mouseMoved', x + dx * i / 10, y + dy * i / 10)
  await souris('mouseReleased', x + dx, y + dy)
  await pause(150)
}
const taper = async s => { for (const ch of s) await send('Input.insertText', { text: ch }) }
const touche = async (key, code, vk, text) => {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, text })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk })
}
const entree = () => touche('Enter', 'Enter', 13, '\r')
/* The caret at the end of a contentEditable. */
const finDe = sel => js(`(() => { const el = ${sel}; el.focus(); const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true })()`)
async function capture (nom, width = 1280) {
  await send('Emulation.setDeviceMetricsOverride', { width, height: 860, deviceScaleFactor: 1, mobile: width < 600 })
  await pause(350)
  const { data } = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(SHOTS, `${nom}.png`), Buffer.from(data, 'base64'))
}

try {
  await cdp()
  await send('Runtime.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false })
  await send('Page.navigate', { url: `${ORIGIN}/?t=jeton-test` })
  await waitFor("!!document.querySelector('[title=\"La base de connaissance\"]')", 'la barre latérale')
  await js("document.querySelector('[title=\"La base de connaissance\"]').click()")
  await waitFor("document.querySelectorAll('.kb .cn').length === 3", 'les trois notes du carnet')
  // The launch animation covers the page for a moment: a click would land on it.
  await waitFor("!document.querySelector('.lancement')", "la fin de l'animation de lancement")

  /* 1. the list */
  const liste = await js("[...document.querySelectorAll('.kb .cn')].map(b => b.querySelector('.cn-t span:not(.cn-n)').textContent).join(', ')")
  ok(liste === 'Courses, Anniversaire, Idées', 'le carnet : épinglée en haut, puis la plus récente', liste)
  ok(await js("document.querySelectorAll('.kb .cn .cn-ico svg').length === 3"), 'une icône par note')
  await capture('1-carnet')

  /* 2. a checklist */
  await clic("[...document.querySelectorAll('.kb .cn')][0]")
  await waitFor("document.querySelectorAll('.kb .cl').length === 3", "l'éditeur de la liste")
  await clic("document.querySelector('.kb .cl[data-i=\"0\"] .cb')")
  ok(await attendreFichier(() => fichier('carnet/courses.md').includes("- [x] Lait d'avoine")), 'cocher écrit [x] dans le fichier')
  ok(await js("[...document.querySelectorAll('.kb .cl .ct')].map(e => e.textContent).join('|') === \"Lait d'avoine|Pain|Café\""), 'la case cochée reste à sa place')
  await finDe("document.querySelector('.kb .cl[data-i=\"2\"] .ct')")
  await entree(); await taper('Citrons')
  ok(await attendreFichier(() => fichier('carnet/courses.md').includes('- [ ] Citrons')), 'Entrée crée la case suivante, écrite dans le fichier')
  await capture('2-liste')

  /* 3. a new note: the picker, a title, a drawing */
  await clic("document.querySelector('.kb .kbnew .btn')")
  await waitFor("document.querySelectorAll('.kb .ch').length === 4", 'le choix des quatre sortes')
  await pause(600)
  await capture('3-nouvelle')
  await taper('Plan du bureau')
  await clic("document.querySelector('.kb [data-genre=\"dessin\"]')")
  await waitFor("!!document.querySelector('.kb .feuille canvas')", 'la feuille')
  await glisser("document.querySelector('.kb .feuille')", 160, 60)
  await glisser("document.querySelector('.kb .feuille')", -120, 80)
  ok(await attendreFichier(() => fichier('carnet/plan-du-bureau.md').includes('type: dessin') && (fichier('carnet/plan-du-bureau.svg').match(/<polyline/g) || []).length === 2),
    'le dessin : type dans la note, deux traits dans le SVG à côté')
  const encre = await js("(() => { const c = document.querySelector('.kb .feuille canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let k = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) k++; return k })()")
  ok(encre > 200, 'le trait se voit sur la feuille', `${encre} px`)
  ok(await js("!!document.querySelector('.kb .cn .vign')"), 'la vignette du dessin dans la liste')
  await capture('3-dessin')

  /* 4. the mind map */
  await clic("[...document.querySelectorAll('.kb .cn')].find(b => b.textContent.includes('Anniversaire'))")
  await waitFor("document.querySelectorAll('.kb .bulle').length === 3", 'les bulles')
  await clic("document.querySelector('.kb .bulle:not(.racine)')")
  ok(await js("document.querySelector('.kb .bulle.sel')?.textContent === 'Lieu'"), 'cliquer une bulle la choisit')
  await clic("document.querySelector('.kb [data-m=\"ajout\"]')")
  await taper('Le bar en bas'); await entree()
  ok(await attendreFichier(() => /- Lieu <!-- \d+,\d+ -->\n {4}- Le bar en bas <!--/.test(fichier('carnet/anniversaire.md'))), 'la nouvelle bulle est une branche de « Lieu » dans le fichier')
  const avant = await js("document.querySelector('.kb .bulle[data-id]:not(.racine)').style.left")
  await glisser("[...document.querySelectorAll('.kb .bulle')].find(b => b.textContent === 'Repas')", -60, -30)
  ok(await js(`[...document.querySelectorAll('.kb .bulle')].find(b => b.textContent === 'Repas').style.left !== '73%'`), 'glisser une bulle la déplace', avant)
  await capture('4-carte')

  /* 5. an agent adds a line, the open screen follows */
  await clic("[...document.querySelectorAll('.kb .cn')][0]")
  await waitFor("document.querySelectorAll('.kb .cl').length === 4", 'la liste rouverte')
  await js("document.activeElement && document.activeElement.blur()")
  const r = await (await fetch(`${ORIGIN}/api/kb/carnet/ajouter`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer jeton-test' }, body: JSON.stringify({ note: 'courses', texte: 'Lessive' }) })).json()
  ok(r.ok && /Case « Lessive »/.test(r.message), "la route d'ajout répond", r.message)
  await waitFor("[...document.querySelectorAll('.kb .cl .ct')].some(e => e.textContent === 'Lessive')", "la ligne de l'agent à l'écran")
  ok(true, "la ligne de l'agent arrive dans la note ouverte, sans recharger")

  /* 6. pin, delete, undo */
  await clic("document.querySelector('.kb [title=\"Épingler\"], .kb [title=\"Désépingler\"]')")
  await clic("[...document.querySelectorAll('.kb .cn')].find(b => b.textContent.includes('Idées'))")
  await clic("document.querySelector('.kb [title=\"Épingler\"]')")
  ok(await attendreFichier(() => fichier('carnet/idees.md').includes('pinned: true')), 'épingler écrit pinned dans le fichier')
  await clic("document.querySelector('.kb [title=\"Supprimer\"]')")
  ok(await attendreFichier(() => !existsSync(join(KB, 'carnet/idees.md'))), 'supprimer efface le fichier')
  await clic("document.querySelector('.kbtoast button')")
  ok(await attendreFichier(() => fichier('carnet/idees.md').includes('Un post sur les appels à froid')), '« Annuler » remet la note')

  /* 7. reading a knowledge note */
  await clic("[...document.querySelectorAll('.kb .seg button')].find(b => b.textContent === 'Savoir')")
  await waitFor("!!document.querySelector('.kb .kbdos')", "l'arbre du savoir")
  ok(await js("![...document.querySelectorAll('.kb .kbdos .kbnom')].some(e => e.textContent === 'carnet')"), "le carnet n'est pas dans l'arbre du savoir")
  await clic("[...document.querySelectorAll('.kb .kbdos')].find(b => b.textContent.includes('savoir'))")
  await clic("[...document.querySelectorAll('.kb .kbfic')].find(b => b.textContent.includes('Négocier'))")
  await waitFor("!!document.querySelector('.kb .tldr')", 'le TLDR')
  const lecture = await js(`(() => {
    const b = document.querySelector('.kb .kbnote')
    return {
      lignes: b.querySelectorAll('.tldr tbody tr').length,
      cartes: [...b.querySelectorAll('.tldr li strong')].map(e => e.textContent).join(', '),
      carte: b.querySelector('.tldr li')?.textContent,
      encadre: !!b.querySelector('.tldr blockquote'),
      voir: [...b.querySelectorAll('.voir-l')].map(e => e.querySelector('.voir-t').textContent + ' : ' + (e.querySelector('.voir-p')?.textContent || '')).join(' / '),
      fiche: /Préparer une négociation|couper la poire|ne peut pas partir/.test(b.textContent),
      ferme: !b.querySelector('.entiere-c'),
      ordre: [...b.children].map(e => e.className || e.querySelector('.kbpl')?.firstChild.textContent).join(' > ')
    }
  })()`)
  ok(lecture.lignes === 2 && lecture.cartes === 'Chercher le non, Quoi et comment' && lecture.encadre, 'le TLDR : tableau, cartes, encadré', `${lecture.lignes} lignes, ${lecture.cartes}`)
  ok(lecture.carte === 'Chercher le nonIl le met en sécurité.', 'une carte : le nom en haut, la phrase en dessous', lecture.carte)
  ok(lecture.voir === 'Influence : Cialdini donne le levier, Voss le geste.', 'voir aussi, avec la raison', lecture.voir)
  ok(!lecture.fiche, "l'indexation (sert à, contre, exception) ne s'affiche pas")
  ok(lecture.ferme && lecture.ordre === 'kbn-tete > tldr > Voir aussi > entiere', 'TLDR, voir aussi, puis la note entière repliée', lecture.ordre)
  await capture('7-lecture')
  await clic("document.querySelector('.kb .entiere-t')")
  ok(await js("document.querySelector('.kb .entiere-c')?.textContent.includes('Ackerman') && !document.querySelector('.kb .entiere-c').textContent.includes('Sauf si')"), 'la note entière se déplie, sans répéter le TLDR')
  await clic("document.querySelector('.kb .voir-l.lien')")
  await waitFor("document.querySelector('.kb .kbnote h1')?.textContent === 'Influence'", 'la note liée')
  ok(await js("!document.querySelector('.kb .tldr') && document.querySelector('.kb .kbmd').textContent.includes('Six leviers')"), 'une note sans TLDR se lit en entier, ouverte')

  /* 8. one search */
  await js(`(() => { const el = document.querySelector('.kb .kbfind input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'lessive'); el.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await waitFor("[...document.querySelectorAll('.kb .kbgroupe')].some(g => g.textContent.startsWith('Carnet'))", 'le résultat du carnet')
  await clic("document.querySelector('.kb .kbresit')")
  await waitFor("document.querySelector('.kb .cned h1')?.textContent === 'Courses'", 'la note trouvée')
  ok(true, 'chercher « lessive » trouve la liste de courses et l’ouvre')
  await js(`(() => { const el = document.querySelector('.kb .kbfind input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ''); el.dispatchEvent(new Event('input', { bubbles: true })) })()`)

  /* 9. the phone */
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
  await pause(400)
  await js("document.querySelector('.kb .kbback')?.click()")
  await pause(300)
  await capture('9-tel-liste', 390)
  ok(await js("getComputedStyle(document.querySelector('.kb .kbcol')).display !== 'none' && document.querySelectorAll('.kb .cn').length === 4"), 'au téléphone, la liste du carnet')
  await clic("[...document.querySelectorAll('.kb .cn')].find(b => b.textContent.includes('Anniversaire'))")
  await waitFor("document.querySelectorAll('.kb .bulle').length >= 4", 'la carte au téléphone')
  await capture('9-tel-carte', 390)
  ok(await js("document.querySelector('.kb .kbbody').scrollWidth <= document.querySelector('.kb .kbbody').clientWidth + 1"), 'rien ne déborde au téléphone')
  await js("document.querySelector('.kb .kbback').click()")
  await clic("[...document.querySelectorAll('.kb .seg button')].find(b => b.textContent === 'Savoir')")
  await clic("[...document.querySelectorAll('.kb .kbfic')].find(b => b.textContent.includes('Négocier'))")
  await waitFor("!!document.querySelector('.kb .tldr')", 'le TLDR au téléphone')
  await capture('9-tel-lecture', 390)

  /* 10. markdown in a notebook note */
  carnet.ecrireCarnet({
    titre: 'Réunion', type: 'lignes', creeAt: '2026-12-04 09:00:00',
    lignes: [
      { t: 'p', x: '## Résumé' },
      { t: 'p', x: "- **Le prix.** Un devis sur-mesure, voir [[Négocier]]" },
      { t: 'p', x: '  - une sous-puce' },
      { t: 'p', x: '1. Première idée' },
      { t: 'p', x: 'Un lien vers [[Courses]] et `du code`' },
      { t: 'p', x: '[[Personne]] introuvable' },
      { t: 'c', x: '**Gros** achat', ok: false }
    ]
  })
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false })
  await send('Page.navigate', { url: `${ORIGIN}/` })
  await waitFor("!!document.querySelector('[title=\"La base de connaissance\"]')", 'la barre latérale, rechargée')
  await waitFor("!document.querySelector('.lancement')", "la fin de l'animation de lancement")
  await js("document.querySelector('[title=\"La base de connaissance\"]').click()")
  await waitFor("[...document.querySelectorAll('.kb .seg button')].some(b => b.textContent === 'Carnet')", 'les onglets')
  await clic("[...document.querySelectorAll('.kb .seg button')].find(b => b.textContent === 'Carnet')")
  await waitFor("[...document.querySelectorAll('.kb .cn')].some(b => b.textContent.includes('Réunion'))", 'la note markdown dans la liste')
  // A note with a box is shown as a checklist: its preview is the box, without the stars.
  const apercuMd = await js("[...document.querySelectorAll('.kb .cn')].find(b => b.textContent.includes('Réunion')).querySelector('.cn-p').textContent")
  ok(apercuMd.trim() === 'Gros achat', "l'aperçu de la liste se lit sans les marques", apercuMd)
  await clic("[...document.querySelectorAll('.kb .cn')].find(b => b.textContent.includes('Réunion'))")
  await waitFor("document.querySelectorAll('.kb .cl').length === 7", "l'éditeur de la note markdown")
  const rendu = await js(`(() => {
    const cl = i => document.querySelector('.kb .cl[data-i="' + i + '"]')
    return {
      titre: cl(0).classList.contains('md-h2') && cl(0).querySelector('.ct').textContent,
      taille: parseFloat(getComputedStyle(cl(0).querySelector('.ct')).fontSize) > parseFloat(getComputedStyle(cl(4).querySelector('.ct')).fontSize),
      gras: cl(1).querySelector('strong')?.textContent,
      puce: getComputedStyle(cl(1).querySelector('.ct'), '::after').content !== 'none',
      sous: getComputedStyle(cl(2)).getPropertyValue('--niv').trim(),
      num: cl(3).querySelector('.mdnum')?.textContent,
      code: cl(4).querySelector('code')?.textContent,
      liens: document.querySelectorAll('.kb .cl .ct a.kbwiki').length,
      caseGras: cl(6).querySelector('strong')?.textContent,
      brut: /\\*\\*|##|\\[\\[|\`/.test(document.querySelector('.kb .cls').textContent)
    }
  })()`)
  ok(rendu.titre === 'Résumé' && rendu.taille, 'un titre ## : plus grand, sans les dièses', JSON.stringify(rendu.titre))
  ok(rendu.gras === "Le prix." && rendu.puce && rendu.sous === '1' && rendu.num === '1.', 'gras, puce dessinée, sous-puce décalée, numéro', JSON.stringify(rendu))
  ok(rendu.code === 'du code' && rendu.liens === 3 && rendu.caseGras === 'Gros', 'code, liens [[…]], gras dans une case')
  ok(!rendu.brut, 'au repos, aucune marque markdown ne se voit')
  await capture('10-markdown')

  // A click in the middle of "sur-mesure": the source shows, the caret is where the click landed.
  const [mx, my] = await js(`(() => {
    const ct = document.querySelector('.kb .cl[data-i="1"] .ct')
    const w = document.createTreeWalker(ct, NodeFilter.SHOW_TEXT)
    let t; while ((t = w.nextNode()) && !t.data.includes('mesure'));
    const r = document.createRange(); const k = t.data.indexOf('mesure'); r.setStart(t, k); r.setEnd(t, k + 1)
    const b = r.getBoundingClientRect(); return [b.left + 1, b.top + b.height / 2]
  })()`)
  await souris('mousePressed', mx, my); await souris('mouseReleased', mx, my); await pause(150)
  const edite = await js(`(() => {
    const ct = document.querySelector('.kb .cl[data-i="1"] .ct')
    const s = getSelection(); const r = s.getRangeAt(0).cloneRange(); r.selectNodeContents(ct); r.setEnd(s.anchorNode, s.anchorOffset)
    return { brut: ct.closest('.cl').classList.contains('md-src'), texte: ct.textContent, pos: r.toString().length, focus: document.activeElement === ct, police: getComputedStyle(ct.closest('.cl')).fontFamily }
  })()`)
  const attendu = "- **Le prix.** Un devis sur-mesure, voir [[Négocier]]".indexOf('mesure')
  ok(edite.brut && edite.focus && edite.texte === "- **Le prix.** Un devis sur-mesure, voir [[Négocier]]", 'au clic, la ligne montre sa source', edite.texte)
  ok(!/monospace/.test(edite.police), 'la ligne en cours garde la police du texte', edite.police)
  ok(edite.pos === attendu, 'le curseur tombe là où on a cliqué', `${edite.pos}, attendu ${attendu}`)
  await taper('X')
  ok(await attendreFichier(() => fichier('carnet/reunion.md').includes('Un devis sur-Xmesure, voir [[Négocier]]')), 'la frappe part dans le fichier, au bon endroit')
  await clic("document.querySelector('.kb .cl[data-i=\"4\"] .ct')")
  ok(await js(`(() => {
    const a = document.querySelector('.kb .cl[data-i="1"]'); const b = document.querySelector('.kb .cl[data-i="4"]')
    return !a.classList.contains('md-src') && a.querySelector('strong')?.textContent === "Le prix." && b.classList.contains('md-src') && b.querySelector('.ct').textContent.includes('[[Courses]]')
  })()`), 'en partant, la ligne se remet en forme ; la ligne cliquée montre la sienne')
  await capture('10-markdown-edition')

  // Enter goes on with the list; Enter on an empty item ends it.
  await finDe("document.querySelector('.kb .cl[data-i=\"3\"] .ct')")
  await entree(); await taper('Deuxième')
  ok(await attendreFichier(() => fichier('carnet/reunion.md').includes('1. Première idée\n2. Deuxième')), 'Entrée sur « 1. » donne « 2. », la liste reste serrée dans le fichier')
  await entree(); await entree()
  ok(await js("document.activeElement?.textContent === '' && !document.activeElement.closest('.cl').className.includes('md-ol')"), 'Entrée sur un numéro vide termine la liste')

  // The links open what they name.
  await js("document.activeElement && document.activeElement.blur()")
  await clic("[...document.querySelectorAll('.kb .cl .ct a.kbwiki')].find(a => a.textContent === 'Personne')")
  await waitFor("document.querySelector('.kbtoast')?.textContent.includes('Personne')", 'le message du lien introuvable')
  ok(true, 'un lien vers rien le dit')
  await clic("[...document.querySelectorAll('.kb .cl .ct a.kbwiki')].find(a => a.textContent === 'Courses')")
  await waitFor("document.querySelector('.kb .cned h1')?.textContent === 'Courses'", 'la note du carnet liée')
  ok(true, '[[Courses]] ouvre la note du carnet')
  await clic("[...document.querySelectorAll('.kb .cn')].find(b => b.textContent.includes('Réunion'))")
  await waitFor("document.querySelectorAll('.kb .cl .ct a.kbwiki').length === 3", 'la note markdown rouverte')
  await clic("[...document.querySelectorAll('.kb .cl .ct a.kbwiki')].find(a => a.textContent === 'Négocier')")
  await waitFor("document.querySelector('.kb .kbnote h1')?.textContent === 'Négocier'", 'la note de savoir liée')
  ok(true, '[[Négocier]] ouvre la note de savoir')

  ok(!erreurs.length, 'aucune erreur JavaScript', erreurs.join(' | '))
} catch (e) {
  ko++
  console.log(`  KO   ${e.message}`)
  try { await capture('echec') } catch {}
} finally {
  console.log(`\n${ko ? `${ko} échec(s)` : 'tout est vert'} · captures : ${SHOTS}`)
  chrome.kill()
  setTimeout(() => process.exit(ko ? 1 : 0), 100)
}
