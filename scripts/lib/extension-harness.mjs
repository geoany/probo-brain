/**
 * What every test of the browser extension needs: a throwaway vault (the real
 * server, in this process, on its own files), a headless Chromium or Brave that
 * loads extension/, and the means to drive both through the DevTools protocol.
 *
 * Used by scripts/e2e-extension.mjs (local test pages) and
 * scripts/real-sites-extension.mjs (real login pages of real sites).
 *
 * Every page of the extension gets a virtual authenticator holding the vault's
 * passkey the moment it is created, before its script runs (auto-attach with
 * waitForDebuggerOnStart), the panel's frames inside web pages included: the
 * extension makes its own passkey touches, as it does in a real browser with
 * Windows Hello.
 */
import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'

const here = dirname(fileURLToPath(import.meta.url))
export const EXT_DIR = resolve(here, '../../extension')

export const pause = ms => new Promise(r => setTimeout(r, ms))
const trace = (what, details = {}) => { if (process.env.E2E_TRACE) console.log(`  >>  ${Date.now()} ${what} ${JSON.stringify(details)}`) }
const VIRTUAL = { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true }
const b64u = s => s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/* The tree the DOM domain returns pierces shadow roots, the extension's closed one included. */
export const classes = node => { const a = node.attributes || []; const i = a.indexOf('class'); return i >= 0 ? a[i + 1].split(/\s+/) : [] }
export const textOf = node => node.nodeType === 3 ? node.nodeValue : (node.children || []).map(textOf).join(' ')
export const findAll = (node, pred, out = []) => { if (pred(node)) out.push(node); for (const c of node.children || []) findAll(c, pred, out); return out }

/**
 * Starts the vault and the browser. `browserArgs` adds to the browser's command
 * line (a user agent, a language). Returns the helpers; `close()` stops it all.
 */
export async function startHarness ({ browser = process.env.E2E_BROWSER || '/usr/bin/chromium', browserArgs = [] } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'coffre-ext-'))
  const PORT = 18000 + Math.floor(Math.random() * 1000)
  const ORIGIN = `http://localhost:${PORT}`
  Object.assign(process.env, {
    AGENDA_TOKEN: 'jeton-test', HOST: '127.0.0.1', PORT: String(PORT), AGENDA_GCAL_ICS: '',
    AGENDA_DB: join(tmp, 'todo.db'), AGENDA_KB: join(tmp, 'kb'), AGENDA_KB_DB: join(tmp, 'kb.db'),
    AGENDA_FILES: join(tmp, 'files'), COFFRE_DB: join(tmp, 'coffre.db'), COFFRE_CLE_MAITRE: join(tmp, 'cle-maitre'),
    COFFRE_ICONES: join(tmp, 'icones'), COFFRE_RP_ID: 'localhost', COFFRE_ORIGIN: ORIGIN, COFFRE_TG: 'off'
  })
  mkdirSync(process.env.AGENDA_KB, { recursive: true })

  await import('../../server/index.js')
  const { cdb } = await import('../../server/vault/db.js')
  const { totp } = await import('../../server/vault/crypto.js')
  const { comptes } = await import('../../server/vault/comptes.js')
  const readSetting = cle => cdb.prepare('SELECT valeur FROM reglages WHERE cle = ?').get(cle)?.valeur ?? null

  /* ------------------------------ the browser + CDP ------------------------------ */

  const DBG = 19000 + Math.floor(Math.random() * 1000)
  const proc = spawn(browser, [
    '--headless=new', `--remote-debugging-port=${DBG}`, `--user-data-dir=${join(tmp, 'chrome')}`,
    `--load-extension=${EXT_DIR}`, `--disable-extensions-except=${EXT_DIR}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1280,860', ...browserArgs, 'about:blank'
  ], { stdio: 'ignore' })

  let B
  const pending = new Map(); const listeners = new Map(); let n = 0
  for (let i = 0; i < 60 && !B; i++) {
    try {
      const v = await (await fetch(`http://127.0.0.1:${DBG}/json/version`)).json()
      B = new WebSocket(v.webSocketDebuggerUrl)
      await new Promise((res, rej) => { B.onopen = res; B.onerror = rej })
    } catch { B = null; await pause(200) }
  }
  if (!B) { proc.kill('SIGKILL'); throw new Error('navigateur injoignable') }
  B.onmessage = m => {
    const d = JSON.parse(m.data)
    if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id) }
    if (d.method) for (const fn of listeners.get(d.method) || []) fn(d.params, d.sessionId)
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
     tests read it through the DOM domain, which pierces shadow roots. */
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
  const shadowText = async s => { const r = await shadowRoot(s); return r ? textOf(r) : '' }
  /* Shown ones only: a badge whose field left the screen is hidden, not removed. */
  const shadowCount = async (s, cls) => {
    const r = await shadowRoot(s)
    if (!r) return 0
    return findAll(r, x => classes(x).includes(cls)).filter(x => { const a = x.attributes || []; const i = a.indexOf('style'); return i < 0 || !/display:\s*none/.test(a[i + 1]) }).length
  }
  async function shadowClick (s, cls, text = '') {
    const r = await shadowRoot(s)
    const node = r && findAll(r, x => classes(x).includes(cls) && textOf(x).includes(text))[0]
    if (!node) throw new Error(`absent dans l'extension : .${cls} ${text}`)
    const { object } = await send('DOM.resolveNode', { backendNodeId: node.backendNodeId }, s)
    await send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: 'function () { this.click() }' }, s)
  }

  let extId = ''
  for (let i = 0; i < 50 && !extId; i++) {
    const l = await (await fetch(`http://127.0.0.1:${DBG}/json/list`)).json()
    extId = l.find(t => t.url.startsWith('chrome-extension://') && t.url.endsWith('/background.js'))?.url.split('/')[2] || ''
    if (!extId) await pause(200)
  }

  let credential = null          // the vault's passkey, copied into each extension page
  const sessions = new Map()     // targetId -> sessionId
  const touches = []             // the extension pages that received the passkey
  const panels = []              // the extension's panels: { targetId, sessionId, tab } (tab: opened in a tab of its own)
  const panelTargets = new Set() // no panel counted twice, however its address is learned
  const panelUrls = new Map()    // an address event can precede the attachment of its frame
  // For the next panels: auto false, a touch that never comes; uv false, a touch refused.
  const presence = { auto: true, uv: true }
  const isPanel = url => url.startsWith(`chrome-extension://${extId}/`) && url.includes('/panneau.html')

  /* An extension page receives the vault's passkey. The server checks that the
     counter moves forward: the copy starts where the server stands. */
  const giveKey = async (sessionId, url) => {
    await send('WebAuthn.enable', {}, sessionId)
    const { authenticatorId } = await send('WebAuthn.addVirtualAuthenticator', { options: { ...VIRTUAL, hasPrf: false, automaticPresenceSimulation: presence.auto, isUserVerified: presence.uv } }, sessionId)
    const counter = cdb.prepare('SELECT compteur FROM passkeys WHERE id = ?').get(b64u(credential.credentialId))?.compteur || 0
    await send('WebAuthn.addCredential', { authenticatorId, credential: { ...credential, signCount: counter } }, sessionId)
    if (url) {
      touches.push(url.split('/').pop())
      trace('key given to an extension page', { sessionId, page: touches.at(-1), touches: touches.length })
    }
  }

  /* A quick fill closes its frame before polling Target.getTargetInfo can learn
     its address. targetInfoChanged carries that address before the panel runs;
     registering it here also keeps short-lived panels in `panels` and `touches`. */
  const registerFramePanel = (targetId, url) => {
    const sessionId = sessions.get(targetId)
    if (!sessionId || panelTargets.has(targetId) || !isPanel(url)) return
    panelTargets.add(targetId)
    touches.push(url.split('/').pop())
    panels.push({ targetId, sessionId, tab: false })
    trace('panel registered', { targetId, sessionId, touches: touches.length, panels: panels.length })
  }
  on('Target.attachedToTarget', async ({ sessionId, targetInfo, waitingForDebugger }) => {
    sessions.set(targetInfo.targetId, sessionId)
    const mine = targetInfo.url.startsWith(`chrome-extension://${extId}/`)
    try {
      // A web page: its frames attach too, the extension's panel among them.
      if (targetInfo.type === 'page' && !mine) await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId)
      if (targetInfo.type === 'page' && mine && credential) await giveKey(sessionId, targetInfo.url)
      if (targetInfo.type === 'page' && mine && isPanel(targetInfo.url)) panels.push({ targetId: targetInfo.targetId, sessionId, tab: true })
      if (targetInfo.type === 'iframe' && credential) {
        await giveKey(sessionId, '')
        registerFramePanel(targetInfo.targetId, targetInfo.url || panelUrls.get(targetInfo.targetId) || '')
      }
    } catch (e) { console.log('  !!  passkey du panneau :', e.message) }
    if (waitingForDebugger) send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => {})
  })
  on('Target.targetInfoChanged', ({ targetInfo }) => {
    if (targetInfo.type !== 'iframe' || !isPanel(targetInfo.url)) return
    panelUrls.set(targetInfo.targetId, targetInfo.url)
    registerFramePanel(targetInfo.targetId, targetInfo.url)
  })
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true })

  async function openTab (url) {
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
  const targetOf = s => [...sessions].find(([, v]) => v === s)?.[0]

  /** The vault, opened once in the app: its passkey becomes the extension's. */
  async function openVault () {
    const app = await openTab()
    await send('WebAuthn.enable', {}, app)
    const { authenticatorId } = await send('WebAuthn.addVirtualAuthenticator', { options: { ...VIRTUAL, hasPrf: true } }, app)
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
    credential = (await send('WebAuthn.getCredentials', { authenticatorId }, app)).credentials[0]
    return { app, secret, credential }
  }

  /** Pairs the extension: its connection page, the app code, one touch. */
  const shown = id => `getComputedStyle(document.getElementById('${id}')).display !== 'none'`
  async function pair ({ server = ORIGIN, name = 'Brave test', secret }) {
    const cx = await openTab(`chrome-extension://${extId}/connexion.html`)
    await waitFor(() => js(cx, `${shown('form')} && !(${shown('connecte')})`), 'le formulaire de connexion, seul')
    await js(cx, `(() => {
      document.getElementById('serveur').value = ${JSON.stringify(server)}
      document.getElementById('nom').value = ${JSON.stringify(name)}
      document.getElementById('code').value = ${JSON.stringify(totp(secret))}
      document.getElementById('go').click(); return true })()`)
    try {
      await waitFor(() => js(cx, `${shown('connecte')} && !(${shown('form')})`), 'la connexion de l\'extension, le formulaire disparu', 15000)
    } catch (e) { console.log('       erreur affichée :', await js(cx, 'document.getElementById("err").textContent').catch(() => '?')); throw e }
    const token = await js(cx, 'chrome.storage.local.get("jeton").then(r => r.jeton)')
    return { cx, token, shown }
  }

  /** The extension's door, called like the extension does, with its token. */
  const door = (token, path, { method = 'GET', body, tok = token } = {}) => fetch(`${ORIGIN}/coffre-ext${path}`, {
    method, headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined
  }).then(async r => ({ statut: r.status, j: await r.json().catch(() => ({})) }))

  /** The panel that opens after `count` others, once it is ready to be read. */
  async function nextPanel (count, what) {
    await waitFor(async () => panels.length > count, what, 15000)
    const w = panels.at(-1)
    await waitFor(() => js(w.sessionId, '!!document.getElementById("quoi")?.textContent'), `${what}, rempli`)
    return w
  }

  /** The extension's popup, opened by its button over this tab, as a person clicks it. */
  async function openPopup (tab) {
    await send('Page.bringToFront', {}, tab)
    const sw = (await send('Target.getTargets')).targetInfos.find(t => t.type === 'service_worker' && t.url.startsWith(`chrome-extension://${extId}/`))
    // A fresh session each time: the service worker sleeps and wakes, its old session goes with it.
    const worker = (await send('Target.attachToTarget', { targetId: sw.targetId, flatten: true })).sessionId
    const known = new Set((await send('Target.getTargets')).targetInfos.filter(t => t.url.includes('/popup.html')).map(t => t.targetId))
    await js(worker, 'chrome.action.openPopup().then(() => true)')
    let popup = null
    await waitFor(async () => { popup = (await send('Target.getTargets')).targetInfos.find(t => t.url.includes('/popup.html') && !known.has(t.targetId)); return popup && sessions.has(popup.targetId) }, 'le popup')
    const s = sessions.get(popup.targetId)
    await send('Runtime.enable', {}, s)
    return { targetId: popup.targetId, sessionId: s }
  }

  function close () {
    try { B?.close() } catch {}
    proc.kill('SIGKILL')
  }

  return {
    tmp, ORIGIN, PORT, extId, cdb, totp, comptes, readSetting,
    send, on, js, waitFor, shadowRoot, shadowText, shadowCount, shadowClick,
    openTab, targetOf, openVault, pair, door, nextPanel, openPopup, close,
    sessions, touches, panels, presence
  }
}
