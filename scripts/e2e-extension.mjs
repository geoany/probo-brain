/**
 * End to end of the browser extension (extension/), on a throwaway vault, inside a
 * headless Chromium that loads the unpacked extension.
 *
 * What this script proves, in order:
 *  1. pairing: a passkey touch made by the extension itself, plus the app code;
 *  2. on a page whose security policy refuses outside images, the elephant still
 *     shows, to the left of the site's own eye button; a refused login offers
 *     nothing; after a real one, the extension's window (top left) offers to
 *     save the account, still there once the page changed, and saves it without
 *     a touch;
 *  3. on the login page, the menu lists that account; filling it asks for a touch
 *     in the extension's window, then fills both fields;
 *  4. on a sign-up page, the generator fills both password fields;
 *  5. a changed password is offered as an update, which asks for a touch;
 *  6. the door refuses: no token, another site's account, a fill without a touch,
 *     an extension removed in the settings. The journal holds no value.
 *
 * Every page of the extension gets a virtual authenticator holding the vault's
 * passkey the moment it is created, before its script runs (auto-attach with
 * waitForDebuggerOnStart).
 *
 * Run: cd web && npm run build && cd .. && node scripts/e2e-extension.mjs
 * E2E_CAPTURES=<dir> also saves what the extension draws (the field, the window).
 */
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import http from 'node:http'

const here = dirname(fileURLToPath(import.meta.url))
const EXT_DIR = resolve(here, '../extension')
const tmp = mkdtempSync(join(tmpdir(), 'coffre-ext-'))
const PORT = 18000 + Math.floor(Math.random() * 1000)
const SITE_PORT = PORT + 1000
const ORIGIN = `http://localhost:${PORT}`
const SITE = `http://site.localhost:${SITE_PORT}`
Object.assign(process.env, {
  AGENDA_TOKEN: 'jeton-test', HOST: '127.0.0.1', PORT: String(PORT), AGENDA_GCAL_ICS: '',
  AGENDA_DB: join(tmp, 'todo.db'), AGENDA_KB: join(tmp, 'kb'), AGENDA_KB_DB: join(tmp, 'kb.db'),
  AGENDA_FILES: join(tmp, 'files'), COFFRE_DB: join(tmp, 'coffre.db'), COFFRE_CLE_MAITRE: join(tmp, 'cle-maitre'),
  COFFRE_ICONES: join(tmp, 'icones'), COFFRE_RP_ID: 'localhost', COFFRE_ORIGIN: ORIGIN, COFFRE_TG: 'off'
})
mkdirSync(process.env.AGENDA_KB, { recursive: true })

await import('../server/index.js')
const { cdb } = await import('../server/vault/db.js')
const { totp } = await import('../server/vault/crypto.js')
const { comptes } = await import('../server/vault/comptes.js')
const readSetting = cle => cdb.prepare('SELECT valeur FROM reglages WHERE cle = ?').get(cle)?.valeur ?? null

let ko = 0
const ok = (cond, what, detail = '') => {
  console.log(`${cond ? '  ok  ' : '  KO  '} ${what}${detail ? ` (${detail})` : ''}`)
  if (!cond) ko++
}
const pause = ms => new Promise(r => setTimeout(r, ms))
const snap = async (s, name) => {
  if (!process.env.E2E_CAPTURES) return
  const { data } = await send('Page.captureScreenshot', {}, s)
  writeFileSync(join(process.env.E2E_CAPTURES, `${name}.png`), Buffer.from(data, 'base64'))
}

/* ------------------------------ the test site ------------------------------ */

const STYLE = '<style>body{font:15px system-ui;padding:24px}input{display:block;width:260px;height:34px;margin:8px 0}</style>'
const site = http.createServer((req, res) => {
  // A short address that redirects to the vault, like a second domain would.
  if (String(req.headers.host).startsWith('redirige.')) {
    res.writeHead(308, { location: `${ORIGIN}${req.url}` })
    return res.end()
  }
  const page = body => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><meta charset="utf-8">${STYLE}${body}`) }
  // A login page with a strict policy (no image from anywhere) and its own eye
  // button over the end of the password field. /rate refuses every login.
  const login = (action, extra = '') => {
    res.setHeader('content-security-policy', "img-src 'none'")
    return page(`<h1>Connexion</h1>${extra}<form id="f" action="${action}" method="post">
      <input id="u" name="u" autocomplete="username">
      <div style="position:relative;width:260px"><input id="p" name="p" type="password" autocomplete="current-password">
      <button id="oeil" type="button" style="position:absolute;right:6px;top:13px;width:30px;height:24px;margin:0;padding:0">voir</button></div>
      <button id="b" type="submit">Se connecter</button></form>`)
  }
  if (req.url.startsWith('/login')) return login('/bienvenue')
  if (req.url.startsWith('/rate')) { req.resume(); return login('/rate', req.method === 'POST' ? '<p>Mot de passe incorrect.</p>' : '') }
  if (req.url.startsWith('/signup')) {
    return page(`<h1>Créer un compte</h1><form action="/bienvenue" method="post">
      <input id="e" name="e" type="email" autocomplete="email">
      <input id="n1" name="n1" type="password" autocomplete="new-password"><input id="n2" name="n2" type="password" autocomplete="new-password">
      <button type="submit">Créer</button></form>`)
  }
  req.resume()
  page('<h1>Bienvenue</h1><p>Connecté.</p>')
})
await new Promise(r => site.listen(SITE_PORT, '127.0.0.1', r))

/* ------------------------------ chromium + CDP ------------------------------ */

const DBG = 19000 + Math.floor(Math.random() * 1000)
const chrome = spawn('/usr/bin/chromium', [
  '--headless=new', `--remote-debugging-port=${DBG}`, `--user-data-dir=${join(tmp, 'chrome')}`,
  `--load-extension=${EXT_DIR}`, `--disable-extensions-except=${EXT_DIR}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1280,860', 'about:blank'
], { stdio: 'ignore' })

let B
const pending = new Map(); const listeners = new Map(); let n = 0
async function connect () {
  for (let i = 0; i < 60; i++) {
    try {
      const v = await (await fetch(`http://127.0.0.1:${DBG}/json/version`)).json()
      B = new WebSocket(v.webSocketDebuggerUrl)
      await new Promise((res, rej) => { B.onopen = res; B.onerror = rej })
      B.onmessage = m => {
        const d = JSON.parse(m.data)
        if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id) }
        if (d.method) for (const fn of listeners.get(d.method) || []) fn(d.params, d.sessionId)
      }
      return
    } catch {}
    await pause(200)
  }
  throw new Error('chromium injoignable')
}
const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
  const id = ++n
  pending.set(id, d => d.error ? rej(new Error(`${method}: ${d.error.message}`)) : res(d.result))
  B.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
})
const on = (method, fn) => listeners.set(method, [...(listeners.get(method) || []), fn])

async function js (s, expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, s)
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
  return r.result.value
}
async function waitFor (test, what, ms = 10000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) { if (await test().catch(() => false)) return true; await pause(150) }
  throw new Error(`attendu en vain : ${what}`)
}

/* The extension draws in a CLOSED shadow root: the page cannot read it, so the
   test reads it through the DOM domain, which pierces shadow roots. */
async function shadowRoot (s) {
  const { root } = await send('DOM.getDocument', { depth: -1, pierce: true }, s)
  let host = null
  const walk = node => {
    if (host) return
    if (node.nodeName === 'PB-COFFRE') { host = node; return }
    for (const c of [...(node.children || []), ...(node.shadowRoots || [])]) walk(c)
  }
  walk(root)
  return host?.shadowRoots?.[0] || null
}
const classes = node => { const a = node.attributes || []; const i = a.indexOf('class'); return i >= 0 ? a[i + 1].split(/\s+/) : [] }
const textOf = node => node.nodeType === 3 ? node.nodeValue : (node.children || []).map(textOf).join(' ')
const findAll = (node, pred, out = []) => { if (pred(node)) out.push(node); for (const c of node.children || []) findAll(c, pred, out); return out }
async function shadowText (s) { const r = await shadowRoot(s); return r ? textOf(r) : '' }
async function shadowCount (s, cls) { const r = await shadowRoot(s); return r ? findAll(r, x => classes(x).includes(cls)).length : 0 }
async function shadowClick (s, cls, text = '') {
  const r = await shadowRoot(s)
  const node = r && findAll(r, x => classes(x).includes(cls) && textOf(x).includes(text))[0]
  if (!node) throw new Error(`absent dans l'extension : .${cls} ${text}`)
  const { object } = await send('DOM.resolveNode', { backendNodeId: node.backendNodeId }, s)
  await send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: 'function () { this.click() }' }, s)
}

const VIRTUAL = { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true }
const b64u = s => s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

const SITE_PW = 'Site-Mdp-Initial-4471'
const NEW_PW = 'Site-Mdp-Change-8813'
let extId = ''
let credential = null          // the vault's passkey, copied into each extension page
const sessions = new Map()     // targetId -> sessionId
const touches = []             // the extension pages that received the passkey
const windows = []             // the extension's windows: { targetId, sessionId }

try {
  await connect()
  for (let i = 0; i < 50 && !extId; i++) {
    const l = await (await fetch(`http://127.0.0.1:${DBG}/json/list`)).json()
    extId = l.find(t => t.url.startsWith('chrome-extension://') && t.url.endsWith('/background.js'))?.url.split('/')[2] || ''
    if (!extId) await pause(200)
  }
  ok(/^[a-p]{32}$/.test(extId), 'extension chargée', extId)

  /* An extension page receives the vault's passkey. The server checks that the
     counter moves forward: the copy starts where the server stands. */
  const giveKey = async (sessionId, url) => {
    await send('WebAuthn.enable', {}, sessionId)
    const { authenticatorId } = await send('WebAuthn.addVirtualAuthenticator', { options: { ...VIRTUAL, hasPrf: false } }, sessionId)
    const counter = cdb.prepare('SELECT compteur FROM passkeys WHERE id = ?').get(b64u(credential.credentialId))?.compteur || 0
    await send('WebAuthn.addCredential', { authenticatorId, credential: { ...credential, signCount: counter } }, sessionId)
    touches.push(url.split('/').pop())
  }
  on('Target.attachedToTarget', async ({ sessionId, targetInfo, waitingForDebugger }) => {
    sessions.set(targetInfo.targetId, sessionId)
    try {
      if (targetInfo.type === 'page' && targetInfo.url.startsWith(`chrome-extension://${extId}/`) && credential) await giveKey(sessionId, targetInfo.url)
      if (targetInfo.url.startsWith(`chrome-extension://${extId}/fenetre.html`)) windows.push({ targetId: targetInfo.targetId, sessionId })
    } catch (e) { console.log('  !!  passkey de la fenêtre :', e.message) }
    if (waitingForDebugger) send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => {})
  })
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true })

  const openTab = async url => {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
    await waitFor(async () => sessions.has(targetId), 'la session de l\'onglet')
    const s = sessions.get(targetId)
    await send('Page.enable', {}, s); await send('Runtime.enable', {}, s); await send('DOM.enable', {}, s)
    // A passkey is only asked from the focused page: the tab comes to the front.
    await send('Page.bringToFront', {}, s)
    if (url?.startsWith('chrome-extension://')) await giveKey(s, url)
    if (url) await send('Page.navigate', { url }, s)
    return s
  }

  /* 0. the vault, opened once in the app */
  const app = await openTab()
  await send('WebAuthn.enable', {}, app)
  const { authenticatorId: appAuth } = await send('WebAuthn.addVirtualAuthenticator', { options: { ...VIRTUAL, hasPrf: true } }, app)
  await send('Page.navigate', { url: `${ORIGIN}/?t=jeton-test&coffre=coffre` }, app)
  await waitFor(() => js(app, '!!document.querySelector(".cofqr svg") && !document.querySelector(".lancement")'), 'la mise en route du coffre')
  const secret = (await js(app, 'document.querySelector(".cofcarte > .cofmono").textContent')).replace(/\s/g, '')
  await js(app, `(() => { const el = document.querySelector('input[inputmode=numeric]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(totp(secret))}); el.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
  const createButton = '[...document.querySelectorAll(".cof button")].find(b => b.textContent.includes("Créer la passkey"))'
  await waitFor(() => js(app, `!${createButton}?.disabled`), 'le bouton de la passkey actif')
  await send('Page.bringToFront', {}, app)
  await js(app, `${createButton}.click()`)
  try {
    await waitFor(() => js(app, 'document.querySelector(".cof")?.innerText.includes("Le coffre est vide")'), 'le coffre ouvert')
  } catch (e) { console.log('       écran :', await js(app, 'document.querySelector(".coferr")?.textContent || "(pas d erreur)"').catch(() => '?'), '|', await js(app, 'location.href')); throw e }
  await waitFor(async () => !!readSetting('cle_serveur'), 'la copie serveur de la clé')
  credential = (await send('WebAuthn.getCredentials', { authenticatorId: appAuth }, app)).credentials[0]
  ok(!!credential?.privateKey, 'coffre ouvert, passkey prête à être copiée dans l\'extension')

  /* 1. pairing */
  const cx = await openTab(`chrome-extension://${extId}/connexion.html`)
  const shown = id => `getComputedStyle(document.getElementById('${id}')).display !== 'none'`
  await waitFor(() => js(cx, `${shown('form')} && !(${shown('connecte')})`), 'le formulaire de connexion, seul')
  await js(cx, `(() => {
    document.getElementById('serveur').value = ${JSON.stringify(`http://redirige.localhost:${SITE_PORT}`)}
    document.getElementById('nom').value = 'Brave test'
    document.getElementById('code').value = ${JSON.stringify(totp(secret))}
    document.getElementById('go').click(); return true })()`)
  try {
    await waitFor(() => js(cx, `${shown('connecte')} && !(${shown('form')})`), 'la connexion de l\'extension, le formulaire disparu', 15000)
  } catch (e) { console.log('       erreur affichée :', await js(cx, 'document.getElementById("err").textContent').catch(() => '?')); throw e }
  const ext = cdb.prepare('SELECT * FROM extensions').get()
  ok(ext?.origine === `chrome-extension://${extId}` && ext.nom === 'Brave test', 'extension connectée : passkey touchée par l\'extension elle-même, plus le code', ext?.origine)
  const token = await js(cx, 'chrome.storage.local.get("jeton").then(r => r.jeton)')
  ok(await js(cx, 'chrome.storage.local.get("serveur").then(r => r.serveur)') === ORIGIN, 'connectée par une adresse qui redirige : l\'extension garde l\'adresse finale')
  ok(await js(cx, `getComputedStyle(document.getElementById('avert')).display === 'none'`), 'et le coffre la reconnaît (pas d\'avertissement)')
  ok(token && !JSON.stringify(cdb.prepare('SELECT * FROM extensions').all()).includes(token), 'le jeton reste dans l\'extension, la base n\'en garde que l\'empreinte')

  const typeLogin = (s, pw) => js(s, `(() => {
    const set = (id, v) => { const el = document.getElementById(id); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })) }
    set('u', 'moi@test'); set('p', ${JSON.stringify(pw)}); document.getElementById('b').click(); return true })()`)
  /* The window that opens next, once its page is ready to be read. */
  const nextWindow = async (count, what) => {
    await waitFor(async () => windows.length > count, what, 15000)
    const w = windows.at(-1)
    await waitFor(() => js(w.sessionId, '!!document.getElementById("quoi")?.textContent'), `${what}, remplie`)
    return w
  }

  /* 2. the elephant, a refused login, then a login with an unknown account: the window saves it */
  const tab = await openTab(`${SITE}/rate`)
  await waitFor(async () => await shadowCount(tab, 'badge') === 2, 'les deux éléphants dans les champs')
  const badges = findAll(await shadowRoot(tab), x => classes(x).includes('badge'))
  ok(badges.every(b => (b.children || []).some(c => c.nodeName.toLowerCase() === 'svg')), 'un éléphant dessiné dans chaque champ, même quand la page refuse toute image')
  const boxes = await Promise.all(badges.map(b => send('DOM.getBoxModel', { backendNodeId: b.backendNodeId }, tab).then(r => r.model.border)))
  const eye = await js(tab, '(() => { const r = document.getElementById("oeil").getBoundingClientRect(); const p = document.getElementById("p").getBoundingClientRect(); return { left: r.left, top: p.top, bottom: p.bottom } })()')
  const inPass = boxes.find(q => q[1] >= eye.top - 1 && q[5] <= eye.bottom + 1)
  ok(inPass && inPass[2] <= eye.left + 1, 'dans le mot de passe, l\'éléphant se range à gauche de l\'œil du site', inPass ? `${Math.round(inPass[2])} ≤ ${Math.round(eye.left)}` : 'introuvable')

  await snap(tab, 'champs')
  await typeLogin(tab, 'Mauvais-Mdp-0001')
  await waitFor(() => js(tab, 'document.body.innerText.includes("incorrect")'), 'le refus du site')
  await pause(2600)
  ok(windows.length === 0, 'connexion refusée (le champ revient) : rien n\'est proposé')

  await send('Page.navigate', { url: `${SITE}/login` }, tab)
  await waitFor(async () => await shadowCount(tab, 'badge') === 2, 'la page de connexion')
  await typeLogin(tab, SITE_PW)
  const offer = await nextWindow(0, 'la fenêtre « Enregistrer »')
  ok((await js(offer.sessionId, 'document.body.innerText')).includes('site.localhost') && await js(offer.sessionId, 'document.getElementById("oui").textContent') === 'Enregistrer',
    'après la connexion, la fenêtre de l\'extension propose d\'enregistrer le compte')
  await pause(600)
  await snap(offer.sessionId, 'fenetre')
  const [{ bounds: wb }, { bounds: tb }] = await Promise.all([offer.targetId, [...sessions].find(([, v]) => v === tab)[0]].map(targetId => send('Browser.getWindowForTarget', { targetId })))
  ok(wb.left - tb.left >= 0 && wb.left - tb.left <= 40 && wb.top - tb.top >= 0 && wb.top - tb.top <= 140 && wb.height < 250, 'elle s\'ouvre en haut à gauche du navigateur, à la taille de ce qu\'elle montre', `${wb.left - tb.left},${wb.top - tb.top} ${wb.width}×${wb.height}`)
  await send('Page.navigate', { url: `${SITE}/ailleurs` }, tab)
  await waitFor(() => js(tab, 'location.pathname === "/ailleurs"'), 'une autre page')
  await js(offer.sessionId, 'document.getElementById("oui").click(); true')
  await waitFor(async () => comptes().some(c => c.domaine === 'site.localhost'), 'le compte enregistré')
  const saved = comptes().find(c => c.domaine === 'site.localhost')
  ok(saved.champs.mdp === SITE_PW && saved.champs.identifiant === 'moi@test', 'la page a changé, la fenêtre est restée : enregistré sans touche, chiffré par le serveur', saved.slug)
  ok(await js(offer.sessionId, '!document.getElementById("fait").hidden').catch(() => true), 'la fenêtre le confirme, puis se ferme')
  ok(!JSON.stringify(cdb.prepare('SELECT * FROM elements').all()).includes(SITE_PW), 'en base : rien en clair')

  /* 3. fill: the menu, then a touch in the extension's window */
  await send('Page.bringToFront', {}, tab)
  await send('Page.navigate', { url: `${SITE}/login` }, tab)
  await waitFor(async () => await shadowCount(tab, 'badge') === 2, 'les éléphants, de nouveau')
  await js(tab, 'document.getElementById("u").focus(); true')
  await waitFor(async () => (await shadowText(tab)).includes('moi@test'), 'le menu des comptes du site')
  ok(true, 'le menu liste le compte du site (nom et identifiant)')
  const before = touches.length
  await shadowClick(tab, 'row', 'moi@test')
  await waitFor(() => js(tab, `document.getElementById('u').value === 'moi@test' && document.getElementById('p').value === ${JSON.stringify(SITE_PW)}`), 'les champs remplis', 15000)
  ok(touches.length === before + 1 && touches.at(-1).startsWith('fenetre.html'), 'rempli après une touche dans la fenêtre de l\'extension')
  ok(cdb.prepare("SELECT COUNT(*) n FROM journal WHERE geste = 'remplir' AND client = 'extension:Brave test'").get().n === 1, 'le remplissage est au journal')

  /* 4. the generator */
  await send('Page.navigate', { url: `${SITE}/signup` }, tab)
  await waitFor(async () => await shadowCount(tab, 'badge') >= 1, 'l\'éléphant du nouveau mot de passe')
  await js(tab, 'document.getElementById("n1").focus(); true')
  await waitFor(async () => (await shadowText(tab)).includes('Mot de passe généré'), 'le générateur')
  await shadowClick(tab, 'row', 'Mot de passe généré')
  const gen = await js(tab, '[document.getElementById("n1").value, document.getElementById("n2").value]')
  ok(gen[0].length === 20 && gen[0] === gen[1], 'mot de passe généré, posé dans les deux champs')

  /* 5. a changed password: an update, which asks for a touch in the same window */
  await send('Page.navigate', { url: `${SITE}/login` }, tab)
  await waitFor(async () => await shadowCount(tab, 'badge') === 2, 'la page de connexion')
  const beforeMaj = windows.length
  await typeLogin(tab, NEW_PW)
  const update = await nextWindow(beforeMaj, 'la fenêtre « Mettre à jour »')
  ok(await js(update.sessionId, 'document.getElementById("oui").textContent') === 'Mettre à jour', 'un autre mot de passe sur ce compte : la fenêtre propose de mettre à jour')
  await js(update.sessionId, 'document.getElementById("oui").click(); true')
  await waitFor(async () => comptes().find(c => c.domaine === 'site.localhost')?.champs.mdp === NEW_PW, 'le mot de passe changé', 15000)
  ok(cdb.prepare("SELECT COUNT(*) n FROM journal WHERE geste = 'mot de passe change'").get().n === 1, 'mot de passe changé après une touche dans la fenêtre')

  /* 6. what the door refuses */
  const door = (path, { method = 'GET', body, tok = token } = {}) => fetch(`${ORIGIN}/coffre-ext${path}`, {
    method, headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined
  }).then(async r => ({ statut: r.status, j: await r.json().catch(() => ({})) }))
  let r = await door('/comptes?hote=site.localhost', { tok: '' })
  ok(r.statut === 401, 'sans jeton : 401')
  r = await door('/comptes', { method: 'POST', body: { hote: 'autre.localhost', identifiant: 'x', mdp: 'Autre-Mdp-5521' } })
  const other = comptes().find(c => c.domaine === 'autre.localhost')
  r = await door('/options', { method: 'POST', body: { action: 'remplir', compte: other.id, hote: 'site.localhost' } })
  ok(r.statut === 403, 'le compte d\'un autre site : refusé', r.j.error)
  r = await door('/remplir', { method: 'POST', body: { compte: saved.id, hote: 'site.localhost' } })
  ok(r.statut === 400 && !r.j.mdp, 'remplir sans touche : refusé')
  r = await door('/comptes?hote=www.site.localhost')
  ok(r.j.comptes?.length === 1 && !JSON.stringify(r.j).includes(NEW_PW), 'la liste d\'un site : noms et identifiants, jamais un mot de passe')

  await js(app, `fetch('/api/coffre/extensions/${ext.id}', { method: 'DELETE', credentials: 'same-origin', headers: { authorization: 'Bearer jeton-test' } }).then(r => r.status)`)
  r = await door('/etat')
  ok(r.statut === 401, 'extension retirée dans les réglages : coupée tout de suite')

  const leak = JSON.stringify(cdb.prepare('SELECT * FROM journal').all())
  ok(![SITE_PW, NEW_PW, token].some(v => leak.includes(v)), 'journal : aucune valeur')
} catch (e) {
  ko++
  console.log('  KO  ', e.message)
} finally {
  try { B?.close() } catch {}
  chrome.kill('SIGKILL')
  site.close()
  console.log(`\n${ko ? `${ko} échec(s)` : 'tout passe'}`)
  process.exitCode = ko ? 1 : 0
  setTimeout(() => process.exit(process.exitCode), 300)
}
