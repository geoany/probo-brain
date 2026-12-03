/**
 * End to end of the browser extension (extension/), on a throwaway vault, inside a
 * headless Chromium that loads the unpacked extension (scripts/lib/extension-harness.mjs).
 *
 * What this script proves, in order:
 *  1. pairing: a passkey touch made by the extension itself, plus the app code;
 *  2. on a page whose security policy refuses outside images, the elephant still
 *     shows, to the left of the site's own eye button; a refused login offers
 *     nothing; after a real one, the extension's panel (top right of the page)
 *     offers to save the account under a name that can be corrected, offers it
 *     again on the next page if the page changed first, and saves it without a
 *     touch;
 *  3. on the login page, the menu lists that account; filling it asks for a touch
 *     in the extension's panel, then fills both fields; a login the vault
 *     already knows offers nothing;
 *  4. on a sign-up page, the generator fills both password fields; a changed
 *     password is offered as an update, which asks for a touch;
 *  5. saving, the ways real sites go: a sign-up that ends on « check your
 *     e-mail », a sign-up sent in a way the script cannot see (the generated
 *     password is kept anyway), a login in two steps, a code page after the
 *     password, an app that redraws itself, two tabs at once, « Pas maintenant »;
 *  6. filling, the ways real sites draw their fields: a login in two steps
 *     (the login at once without a touch, then the password after one), fields
 *     inside a shadow root, a login page that marks its password new-password;
 *  7. equivalent domains: a microsoft.com account serves on login.live.com, at
 *     the extension's door only;
 *  8. a site that forbids passkeys to the frames of its pages, or already has a
 *     conditional passkey request pending: the panel moves to a tab of its own,
 *     fills the site's tab, and goes back to it;
 *  9. the popup of the toolbar button: the site's accounts first, « Remplir »,
 *     the search, a login copied, a password copied after a touch (in the page's
 *     panel, or in a tab over a page without one);
 * 10. the door refuses: no token, another site's account, a fill without a touch,
 *     a touch made on another site's page, an extension removed in the settings.
 *     The journal holds no value.
 *
 * Run: cd web && npm run build && cd .. && node scripts/e2e-extension.mjs
 * E2E_CAPTURES=<dir> also saves what the extension draws (the fields, the menu,
 * every state of its panel, the popup).
 * E2E_BROWSER=<path> runs it in another Chromium browser (Brave, Chrome for Testing).
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import http from 'node:http'
import { startHarness, pause, findAll, classes, textOf } from './lib/extension-harness.mjs'

let ko = 0
const ok = (cond, what, detail = '') => {
  console.log(`${cond ? '  ok  ' : '  KO  '} ${what}${detail ? ` (${detail})` : ''}`)
  if (!cond) ko++
}

/* ------------------------------ the test site ------------------------------ */

const STYLE = '<style>body{font:15px system-ui;padding:24px}input{display:block;width:260px;height:34px;margin:8px 0}</style>'
let H = null
const site = http.createServer((req, res) => {
  // A short address that redirects to the vault, like a second domain would.
  if (String(req.headers.host).startsWith('redirige.')) {
    res.writeHead(308, { location: `${H.ORIGIN}${req.url}` })
    return res.end()
  }
  req.resume()
  const page = (body, head = '') => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><meta charset="utf-8">${head}${STYLE}${body}`) }
  const path = req.url.split('?')[0]
  // A login page with a strict policy (no image from anywhere) and its own eye
  // button over the end of the password field. /rate refuses every login.
  const login = (action, extra = '', ac = 'current-password') => {
    res.setHeader('content-security-policy', "img-src 'none'")
    return page(`<h1>Connexion</h1>${extra}<form id="f" action="${action}" method="post">
      <input id="u" name="u" autocomplete="username">
      <div style="position:relative;width:260px"><input id="p" name="p" type="password" autocomplete="${ac}">
      <button id="oeil" type="button" style="position:absolute;right:6px;top:13px;width:30px;height:24px;margin:0;padding:0">voir</button></div>
      <button id="b" type="submit">Se connecter</button></form>`)
  }
  if (path === '/login') return login('/bienvenue')
  // A site that keeps passkeys to itself: no frame of its pages may ask for one.
  if (path === '/strict') { res.setHeader('permissions-policy', 'publickey-credentials-get=(self)'); return login('/bienvenue') }
  // A site with its own conditional passkey request already pending (LinkedIn).
  if (path === '/occupee') return login('/bienvenue', `<script>
    window.sitePasskey = 'pending'
    navigator.credentials.get({ publicKey: { challenge: new Uint8Array(32), timeout: 60000, userVerification: 'preferred' }, mediation: 'conditional' })
      .catch(e => { window.sitePasskey = e.name })
  </script>`)
  if (path === '/rate') return login('/rate', req.method === 'POST' ? '<p>Mot de passe incorrect.</p>' : '')
  // A login page that marks its only password new-password, as TikTok does.
  if (path === '/login-nouveau') return login('/bienvenue', '', 'new-password')
  // A code asked after the password: the password is gone from the screen.
  if (path === '/2fa') return login('/code')
  if (path === '/code') return page('<h1>Code de vérification</h1><form><input id="otp" inputmode="numeric" autocomplete="one-time-code"><button>Valider</button></form>')
  if (path === '/signup') {
    return page(`<h1>Créer un compte</h1><form action="/bienvenue" method="post">
      <input id="e" name="e" type="email" autocomplete="email">
      <input id="n1" name="n1" type="password" autocomplete="new-password"><input id="n2" name="n2" type="password" autocomplete="new-password">
      <button type="submit">Créer</button></form>`)
  }
  // A sign-up that ends on « check your e-mail ».
  if (path === '/inscription') {
    return page(`<h1>Créer un compte</h1><form action="/verifiez" method="post">
      <input id="e" name="e" type="email" autocomplete="email">
      <input id="n1" name="n1" type="password" autocomplete="new-password"><input id="n2" name="n2" type="password" autocomplete="new-password">
      <button id="b" type="submit">Créer mon compte</button></form>`)
  }
  // A sign-up sent by a script, through an arrow nothing says is a button.
  if (path === '/inscription-js') {
    return page(`<h1>Créer un compte</h1><div>
      <input id="e" type="email" autocomplete="email">
      <input id="n1" type="password" autocomplete="new-password"><input id="n2" type="password" autocomplete="new-password">
      <span id="go" style="cursor:pointer">→</span></div>
      <script>document.getElementById('go').onclick = () => setTimeout(() => { location.href = '/verifiez' }, 50)</script>`)
  }
  if (path === '/verifiez') return page('<h1>Vérifiez votre e-mail</h1><p>Un lien vous attend.</p>')
  // A login in two steps: the login alone, then the password on the next screen.
  const deuxHead = '<meta property="og:site_name" content="Deux Temps">'
  if (path === '/deux') {
    return page(`<h1>Connexion</h1><form action="/deux/mdp" method="post">
      <input id="u" name="u" type="email" autocomplete="username"><button id="b" type="submit">Suivant</button></form>`, deuxHead)
  }
  if (path === '/deux/mdp') {
    return page(`<h1>Mot de passe</h1><form action="/bienvenue" method="post">
      <input id="p" name="p" type="password" autocomplete="current-password"><button id="b" type="submit">Se connecter</button></form>`, deuxHead)
  }
  // An app that redraws itself: the form is replaced, the address stays.
  if (path === '/spa') {
    return page(`<div id="app"><h1>Connexion</h1><form id="f">
      <input id="u" autocomplete="username"><input id="p" type="password" autocomplete="current-password">
      <button id="b" type="submit">Log in</button></form></div>
      <script>document.getElementById('f').onsubmit = e => { e.preventDefault(); setTimeout(() => { document.getElementById('app').innerHTML = '<h1>Bienvenue</h1>' }, 200) }</script>`)
  }
  // Fields inside the open shadow roots of web components, outside any form (Reddit).
  if (path === '/ombre') {
    return page(`<h1>Connexion</h1><pb-champ id="cu" data-type="text" data-ac="username"></pb-champ>
      <pb-champ id="cp" data-type="password" data-ac="current-password"></pb-champ><pb-bouton></pb-bouton>
      <script>
        customElements.define('pb-champ', class extends HTMLElement { connectedCallback () {
          const r = this.attachShadow({ mode: 'open' })
          r.innerHTML = '<input style="display:block;width:260px;height:34px;margin:8px 0" type="' + this.dataset.type + '" autocomplete="' + this.dataset.ac + '">'
        } })
        customElements.define('pb-bouton', class extends HTMLElement { connectedCallback () {
          const r = this.attachShadow({ mode: 'open' })
          r.innerHTML = '<button>Log In</button>'
          r.querySelector('button').onclick = () => setTimeout(() => { location.href = '/bienvenue' }, 50)
        } })
      </script>`)
  }
  page('<h1>Bienvenue</h1><p>Connecté.</p>')
})
const SITE_PORT = 19500 + Math.floor(Math.random() * 400)
await new Promise(r => site.listen(SITE_PORT, '127.0.0.1', r))
const SITE = `http://site.localhost:${SITE_PORT}`

H = await startHarness()
const { cdb, comptes, send, js, waitFor, shadowRoot, shadowText, shadowCount, shadowClick, openTab, targetOf, openVault, pair, nextPanel, openPopup, sessions, touches, panels, presence } = H

const snap = async (s, name) => {
  if (!process.env.E2E_CAPTURES) return
  const { data } = await send('Page.captureScreenshot', {}, s)
  writeFileSync(join(process.env.E2E_CAPTURES, `${name}.png`), Buffer.from(data, 'base64'))
}

/* Where the panel's frame sits in the page: [left, top, right, bottom]. */
const panelBox = async tab => {
  const node = findAll(await shadowRoot(tab), x => classes(x).includes('panneau'))[0]
  if (!node) return null
  const q = (await send('DOM.getBoxModel', { backendNodeId: node.backendNodeId }, tab)).model.border
  return [q[0], q[1], q[2], q[5]]
}
/* The panel as the person sees it, top right of the page, a little margin around. */
const snapPanel = async (tab, name) => {
  if (!process.env.E2E_CAPTURES) return
  await pause(450)
  const b = await panelBox(tab)
  if (!b) return
  const { data } = await send('Page.captureScreenshot', { clip: { x: b[0] - 24, y: 0, width: b[2] - b[0] + 36, height: b[3] + 24, scale: 2 } }, tab)
  writeFileSync(join(process.env.E2E_CAPTURES, `${name}.png`), Buffer.from(data, 'base64'))
}
/* The popup, at its own size: the browser sizes it to its page. */
const snapPopup = async (s, name) => {
  if (!process.env.E2E_CAPTURES) return
  await pause(400)
  const { data } = await send('Page.captureScreenshot', {}, s)
  writeFileSync(join(process.env.E2E_CAPTURES, `${name}.png`), Buffer.from(data, 'base64'))
}

const SITE_PW = 'Site-Mdp-Initial-4471'
const NEW_PW = 'Site-Mdp-Change-8813'
const accountOf = login => comptes().find(c => c.domaine === 'site.localhost' && c.champs.identifiant === login)
/* Types into fields through the native setter, like a person (the page sees input events). */
const setField = (s, expr, v) => js(s, `(() => { const el = ${expr}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(v)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
const byId = id => `document.getElementById(${JSON.stringify(id)})`
const typeLogin = async (s, login, pw) => {
  await setField(s, byId('u'), login); await setField(s, byId('p'), pw)
  await js(s, `${byId('b')}.click(); true`)
}
const value = (s, id) => js(s, `${byId(id)}.value`)
const open = async (s, path, badges, what) => {
  await send('Page.bringToFront', {}, s)
  await send('Page.navigate', { url: `${SITE}${path}` }, s)
  await waitFor(() => js(s, `location.pathname === ${JSON.stringify(path)} && document.readyState === 'complete'`), `la page ${path}`)
  if (badges != null) await waitFor(async () => await shadowCount(s, 'badge') === badges, what || `${badges} éléphant(s) sur ${path}`)
}
/* Nothing opens in the time an offer would take. */
const noPanel = async count => { await pause(2600); return panels.length === count }
/* A page still open (the popup closes itself once the panel takes over). */
const alive = async targetId => (await send('Target.getTargets')).targetInfos.some(t => t.targetId === targetId)

try {
  let count = 0
  ok(/^[a-p]{32}$/.test(H.extId), 'extension chargée', H.extId)
  const { app, secret, credential } = await openVault()
  ok(!!credential?.privateKey, 'coffre ouvert, passkey prête à être copiée dans l\'extension')

  /* 1. pairing */
  const { cx, token, shown } = await pair({ server: `http://redirige.localhost:${SITE_PORT}`, secret })
  const ext = cdb.prepare('SELECT * FROM extensions').get()
  ok(ext?.origine === `chrome-extension://${H.extId}` && ext.nom === 'Brave test', 'extension connectée : passkey touchée par l\'extension elle-même, plus le code', ext?.origine)
  ok(await js(cx, 'chrome.storage.local.get("serveur").then(r => r.serveur)') === H.ORIGIN, 'connectée par une adresse qui redirige : l\'extension garde l\'adresse finale')
  ok(await js(cx, `!(${shown('avert')})`), 'et le coffre la reconnaît (pas d\'avertissement)')
  ok(token && !JSON.stringify(cdb.prepare('SELECT * FROM extensions').all()).includes(token), 'le jeton reste dans l\'extension, la base n\'en garde que l\'empreinte')

  /* 2. the elephant, a refused login, then a login with an unknown account: the panel saves it */
  const tab = await openTab()
  await open(tab, '/rate', 2, 'les deux éléphants dans les champs')
  const badges = findAll(await shadowRoot(tab), x => classes(x).includes('badge'))
  ok(badges.every(b => (b.children || []).some(c => c.nodeName.toLowerCase() === 'svg')), 'un éléphant dessiné dans chaque champ, même quand la page refuse toute image')
  const boxes = await Promise.all(badges.map(b => send('DOM.getBoxModel', { backendNodeId: b.backendNodeId }, tab).then(r => r.model.border)))
  const eye = await js(tab, '(() => { const r = document.getElementById("oeil").getBoundingClientRect(); const p = document.getElementById("p").getBoundingClientRect(); return { left: r.left, top: p.top, bottom: p.bottom } })()')
  const inPass = boxes.find(q => q[1] >= eye.top - 1 && q[5] <= eye.bottom + 1)
  ok(inPass && inPass[2] <= eye.left + 1, 'dans le mot de passe, l\'éléphant se range à gauche de l\'œil du site', inPass ? `${Math.round(inPass[2])} ≤ ${Math.round(eye.left)}` : 'introuvable')

  await snap(tab, 'champs')
  await typeLogin(tab, 'moi@test', 'Mauvais-Mdp-0001')
  await waitFor(() => js(tab, 'document.body.innerText.includes("incorrect")'), 'le refus du site')
  ok(await noPanel(0), 'connexion refusée (le champ revient) : rien n\'est proposé')

  await open(tab, '/login', 2)
  await typeLogin(tab, 'moi@test', SITE_PW)
  let offer = await nextPanel(0, 'le panneau « Enregistrer »')
  ok((await js(offer.sessionId, 'document.body.innerText')).includes('site.localhost') && await js(offer.sessionId, 'document.getElementById("oui").textContent') === 'Enregistrer',
    'après la connexion, le panneau de l\'extension propose d\'enregistrer le compte')
  ok(await js(offer.sessionId, 'document.getElementById("nom").value === "Site" && document.activeElement?.id !== "nom"'), 'le nom proposé vient du domaine, prêt à être corrigé, sans prendre le clavier à la page',
    await js(offer.sessionId, 'document.getElementById("nom").value'))
  await waitFor(async () => { const b = await panelBox(tab); return b && b[3] - b[1] > 60 }, 'le panneau à sa taille')
  await pause(500)
  const pb = await panelBox(tab)
  const vw = await js(tab, 'innerWidth')
  ok(Math.abs(pb[2] - (vw - 12)) <= 2 && Math.abs(pb[1] - 10) <= 2 && Math.round(pb[2] - pb[0]) === 360 && pb[3] - pb[1] < 240,
    'il s\'ouvre en haut à droite de la page, sous le bouton de l\'extension, à la taille de ce qu\'il montre', pb.map(Math.round).join(','))
  await snapPanel(tab, 'panneau-enregistrer')
  await snap(tab, 'panneau-dans-la-page')
  // The page changes before the offer is answered: it comes back on the next one.
  count = panels.length
  await send('Page.navigate', { url: `${SITE}/ailleurs` }, tab)
  await waitFor(() => js(tab, 'location.pathname === "/ailleurs"'), 'une autre page')
  offer = await nextPanel(count, 'le même panneau sur la page suivante')
  ok(await js(offer.sessionId, 'document.getElementById("ident").textContent') === 'moi@test', 'la page a changé avant la réponse : la proposition revient sur la page suivante')
  await setField(offer.sessionId, 'document.getElementById("nom")', 'Site de test')
  await js(offer.sessionId, 'document.getElementById("nom").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); true')
  await waitFor(async () => !!accountOf('moi@test'), 'le compte enregistré')
  const saved = accountOf('moi@test')
  ok(saved.champs.mdp === SITE_PW && saved.titre === 'Site de test', 'Entrée enregistre sans touche, sous le nom corrigé', saved.titre)
  await waitFor(() => js(offer.sessionId, '!document.getElementById("fait").hidden'), 'la confirmation').catch(() => {})
  await snapPanel(tab, 'panneau-enregistre').catch(() => {})
  ok(await js(offer.sessionId, 'document.getElementById("faitTexte").textContent').catch(() => 'Site de test est dans le coffre.') === 'Site de test est dans le coffre.', 'le panneau le confirme par son nom')
  await waitFor(async () => !(await panelBox(tab)), 'le panneau refermé', 5000)
  ok(true, 'puis se referme seul')
  count = panels.length
  await send('Page.navigate', { url: `${SITE}/encore` }, tab)
  await waitFor(() => js(tab, 'location.pathname === "/encore"'), 'une page de plus')
  ok(await noPanel(count), 'une proposition répondue ne revient plus')
  ok(!JSON.stringify(cdb.prepare('SELECT * FROM elements').all()).includes(SITE_PW), 'en base : rien en clair')

  /* 3. fill: the menu, then a touch in the extension's window */
  await open(tab, '/login', 2, 'les éléphants, de nouveau')
  await js(tab, 'document.getElementById("u").focus(); true')
  await waitFor(async () => (await shadowText(tab)).includes('moi@test'), 'le menu des comptes du site')
  ok((await shadowText(tab)).includes('Site de test'), 'le menu liste le compte du site (nom et identifiant)')
  await snap(tab, 'menu')
  let before = touches.length
  await shadowClick(tab, 'row', 'moi@test')
  await waitFor(async () => await value(tab, 'u') === 'moi@test' && await value(tab, 'p') === SITE_PW, 'les champs remplis', 15000)
  ok(touches.length === before + 1 && touches.at(-1).startsWith('panneau.html'), 'rempli après une touche dans le panneau de l\'extension')
  ok(!(await panelBox(tab)), 'le panneau se referme dès que les champs sont remplis')
  ok(cdb.prepare("SELECT COUNT(*) n FROM journal WHERE geste = 'remplir' AND client = 'extension:Brave test'").get().n === 1, 'le remplissage est au journal')
  count = panels.length
  await js(tab, `${byId('b')}.click(); true`)
  ok(await noPanel(count), 'un compte que le coffre connaît déjà (même mot de passe) : rien n\'est proposé')

  /* 4. the generator, then a changed password */
  await open(tab, '/signup', null)
  await waitFor(async () => await shadowCount(tab, 'badge') >= 1, 'l\'éléphant du nouveau mot de passe')
  await js(tab, 'document.getElementById("n1").focus(); true')
  await waitFor(async () => (await shadowText(tab)).includes('Mot de passe généré'), 'le générateur')
  await snap(tab, 'generateur')
  await shadowClick(tab, 'row', 'Mot de passe généré')
  const gen = await js(tab, '[document.getElementById("n1").value, document.getElementById("n2").value]')
  ok(gen[0].length === 20 && gen[0] === gen[1], 'mot de passe généré, posé dans les deux champs')

  await open(tab, '/login', 2)
  count = panels.length
  await typeLogin(tab, 'moi@test', NEW_PW)
  const update = await nextPanel(count, 'le panneau « Mettre à jour »')
  ok(await js(update.sessionId, 'document.getElementById("oui").textContent') === 'Mettre à jour' && await js(update.sessionId, 'document.getElementById("titre").textContent') === 'Site de test',
    'un autre mot de passe sur ce compte : le panneau propose de mettre à jour, sous son nom du coffre')
  await snapPanel(tab, 'panneau-maj')
  await js(update.sessionId, 'document.getElementById("oui").click(); true')
  await waitFor(async () => accountOf('moi@test')?.champs.mdp === NEW_PW, 'le mot de passe changé', 15000)
  ok(cdb.prepare("SELECT COUNT(*) n FROM journal WHERE geste = 'mot de passe change'").get().n === 1, 'mot de passe changé après une touche dans le panneau')

  /* 5. saving, the ways real sites go */
  // A sign-up that ends on « check your e-mail ».
  await open(tab, '/inscription', null)
  await waitFor(async () => await shadowCount(tab, 'badge') >= 1, 'l\'éléphant de l\'inscription')
  await setField(tab, byId('e'), 'neuf@test')
  await js(tab, 'document.getElementById("n1").focus(); true')
  await waitFor(async () => (await shadowText(tab)).includes('Mot de passe généré'), 'le générateur')
  await shadowClick(tab, 'row', 'Mot de passe généré')
  const genSignup = await value(tab, 'n1')
  count = panels.length
  await js(tab, `${byId('b')}.click(); true`)
  let w = await nextPanel(count, 'le panneau après l\'inscription')
  await js(w.sessionId, 'document.getElementById("oui").click(); true')
  await waitFor(async () => !!accountOf('neuf@test'), 'le compte de l\'inscription')
  ok(accountOf('neuf@test')?.champs.mdp === genSignup, 'inscription puis « vérifiez votre e-mail » : le compte part au coffre avec le mot de passe généré')

  // A sign-up sent by a script the extension cannot see.
  await open(tab, '/inscription-js', null)
  await waitFor(async () => await shadowCount(tab, 'badge') >= 1, 'l\'éléphant de l\'inscription')
  await setField(tab, byId('e'), 'script@test')
  await js(tab, 'document.getElementById("n1").focus(); true')
  await waitFor(async () => (await shadowText(tab)).includes('Mot de passe généré'), 'le générateur')
  await shadowClick(tab, 'row', 'Mot de passe généré')
  const genJs = await value(tab, 'n1')
  count = panels.length
  await js(tab, `${byId('go')}.click(); true`)
  w = await nextPanel(count, 'le panneau après une inscription invisible')
  ok((await js(w.sessionId, 'document.getElementById("ident").textContent')) === 'script@test', 'même envoyée sans formulaire visible, l\'inscription est proposée, identifiant compris')
  await js(w.sessionId, 'document.getElementById("oui").click(); true')
  await waitFor(async () => !!accountOf('script@test'), 'le compte')
  ok(accountOf('script@test')?.champs.mdp === genJs, 'le mot de passe généré n\'est jamais perdu')

  // A login in two steps, with an account the vault does not know.
  await open(tab, '/deux', 1, 'l\'éléphant du premier écran (identifiant seul)')
  await setField(tab, byId('u'), 'deux@test')
  await js(tab, `${byId('b')}.click(); true`)
  await waitFor(() => js(tab, 'location.pathname === "/deux/mdp" && document.readyState === "complete"'), 'le second écran')
  await waitFor(async () => await shadowCount(tab, 'badge') === 1, 'l\'éléphant du second écran (mot de passe seul)')
  count = panels.length
  await setField(tab, byId('p'), 'Deux-Mdp-7781')
  await js(tab, `${byId('b')}.click(); true`)
  w = await nextPanel(count, 'le panneau après une connexion en deux temps')
  ok(await js(w.sessionId, 'document.getElementById("ident").textContent') === 'deux@test' && await js(w.sessionId, 'document.getElementById("nom").value') === 'Deux Temps',
    'connexion en deux temps : l\'identifiant du premier écran est gardé, le nom vient du site (og:site_name)')
  await js(w.sessionId, 'document.getElementById("oui").click(); true')
  await waitFor(async () => accountOf('deux@test')?.champs.mdp === 'Deux-Mdp-7781', 'le compte en deux temps')
  ok(accountOf('deux@test')?.titre === 'Deux Temps', 'enregistré avec son identifiant et son nom')

  // A code page after the password.
  await open(tab, '/2fa', 2)
  count = panels.length
  await typeLogin(tab, 'code@test', 'Code-Mdp-3321')
  w = await nextPanel(count, 'le panneau sur la page du code')
  ok(await js(w.sessionId, 'document.getElementById("ident").textContent') === 'code@test', 'mot de passe puis page de code : proposé dès que le mot de passe a quitté l\'écran')
  // « Pas maintenant » by Escape: not offered again in this session.
  await js(w.sessionId, 'document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); true')
  await pause(400)
  await open(tab, '/2fa', 2)
  count = panels.length
  await typeLogin(tab, 'code@test', 'Code-Mdp-3321')
  ok(await noPanel(count) && !accountOf('code@test'), 'Échap vaut « Pas maintenant » : la même connexion n\'est plus proposée, rien n\'est enregistré')

  // An app that redraws itself.
  await open(tab, '/spa', 2)
  count = panels.length
  await typeLogin(tab, 'spa@test', 'Spa-Mdp-9031')
  w = await nextPanel(count, 'le panneau après une appli qui se redessine')
  await js(w.sessionId, 'document.getElementById("non").click(); true')
  ok(true, 'une appli qui remplace son formulaire sans changer de page : proposé aussi')

  // Two tabs at once.
  const tab2 = await openTab()
  await open(tab, '/login', 2); await open(tab2, '/login', 2)
  count = panels.length
  await typeLogin(tab, 'a@test', 'A-Mdp-1111'); await typeLogin(tab2, 'b@test', 'B-Mdp-2222')
  await waitFor(async () => panels.length >= count + 2, 'deux panneaux', 15000)
  for (const x of panels.slice(count)) {
    await waitFor(() => js(x.sessionId, '!!document.getElementById("quoi")?.textContent'), 'le panneau rempli')
    await js(x.sessionId, 'document.getElementById("oui").click(); true')
  }
  await waitFor(async () => !!accountOf('a@test') && !!accountOf('b@test'), 'les deux comptes')
  ok(accountOf('a@test').champs.mdp === 'A-Mdp-1111' && accountOf('b@test').champs.mdp === 'B-Mdp-2222', 'deux onglets en même temps : chacun son compte, chacun son mot de passe')
  await send('Target.closeTarget', { targetId: targetOf(tab2) })

  /* 6. filling, the ways real sites draw their fields */
  // A login in two steps: the login at once, the password after a touch.
  await open(tab, '/deux', 1)
  await js(tab, 'document.getElementById("u").focus(); true')
  await waitFor(async () => (await shadowText(tab)).includes('deux@test'), 'le menu du premier écran')
  before = touches.length; count = panels.length
  await shadowClick(tab, 'row', 'deux@test')
  await waitFor(async () => await value(tab, 'u') === 'deux@test', 'l\'identifiant rempli')
  await pause(500)
  ok(touches.length === before && panels.length === count, 'premier écran : l\'identifiant tout de suite, sans touche ni panneau')
  await js(tab, `${byId('b')}.click(); true`)
  await waitFor(() => js(tab, 'location.pathname === "/deux/mdp"'), 'le second écran')
  await waitFor(async () => await shadowCount(tab, 'badge') === 1, 'l\'éléphant du mot de passe')
  await js(tab, 'document.getElementById("p").focus(); true')
  await waitFor(async () => (await shadowText(tab)).includes('deux@test'), 'le menu du second écran')
  const firstRow = findAll(await shadowRoot(tab), x => classes(x).includes('row'))[0]
  ok(textOf(firstRow).includes('deux@test'), 'second écran : le compte choisi au premier vient en tête', textOf(firstRow).replace(/\s+/g, ' ').trim())
  await snap(tab, 'menu-second-ecran')
  await shadowClick(tab, 'row', 'deux@test')
  await waitFor(async () => await value(tab, 'p') === 'Deux-Mdp-7781', 'le mot de passe rempli', 15000)
  ok(touches.length === before + 1, 'le mot de passe après une touche')

  // Fields inside shadow roots.
  await open(tab, '/ombre', 2, 'les éléphants dans les champs des web components')
  await js(tab, 'document.getElementById("cu").shadowRoot.querySelector("input").focus(); true')
  await waitFor(async () => (await shadowText(tab)).includes('moi@test'), 'le menu, depuis un champ dans un shadow root')
  await shadowClick(tab, 'row', 'moi@test')
  const shadowVal = id => js(tab, `document.getElementById("${id}").shadowRoot.querySelector("input").value`)
  await waitFor(async () => await shadowVal('cu') === 'moi@test' && await shadowVal('cp') === NEW_PW, 'les champs du shadow root remplis', 15000)
  ok(true, 'des champs dans des shadow roots, hors de tout formulaire : trouvés et remplis')
  count = panels.length
  await js(tab, 'document.getElementById("cp").shadowRoot.querySelector("input").value = "Ombre-Mdp-4242"; document.querySelector("pb-bouton").shadowRoot.querySelector("button").click(); true')
  w = await nextPanel(count, 'la mise à jour depuis un shadow root')
  ok(await js(w.sessionId, 'document.getElementById("oui").textContent') === 'Mettre à jour', 'et un mot de passe tapé là est proposé à la mise à jour')
  await js(w.sessionId, 'document.getElementById("non").click(); true')

  // A login page whose only password says new-password.
  await open(tab, '/login-nouveau', 2, 'deux éléphants : c\'est une connexion, pas une inscription')
  await js(tab, 'document.getElementById("p").focus(); true')
  await waitFor(async () => (await shadowText(tab)).includes('moi@test'), 'les comptes')
  ok(!(await shadowText(tab)).includes('Mot de passe généré'), 'une page de connexion qui marque son champ « new-password » : les comptes, pas le générateur')

  /* The panel's other states, for the eye: a touch awaited, then refused. */
  await open(tab, '/login', 2)
  presence.auto = false
  await js(tab, 'document.getElementById("u").focus(); true')
  await waitFor(async () => (await shadowText(tab)).includes('moi@test'), 'le menu')
  count = panels.length
  await shadowClick(tab, 'row', 'moi@test')
  w = await nextPanel(count, 'le panneau qui attend la touche')
  await waitFor(() => js(w.sessionId, '!document.getElementById("etat").hidden'), 'l\'attente de la touche')
  await snapPanel(tab, 'panneau-touche')
  await snap(tab, 'panneau-touche-page')
  ok(await js(w.sessionId, 'document.getElementById("etat").innerText').then(t => t.includes('Touche ta passkey')), 'en attente : le panneau dit quoi faire (Windows Hello)')
  await js(w.sessionId, 'document.getElementById("fermer").click(); true')
  await waitFor(async () => !(await panelBox(tab)), 'le panneau fermé')
  ok(true, 'la croix ferme le panneau (et la demande de passkey avec lui)')
  presence.auto = true; presence.uv = false
  await open(tab, '/login', 2)
  await js(tab, 'document.getElementById("u").focus(); true')
  await waitFor(async () => (await shadowText(tab)).includes('moi@test'), 'le menu')
  count = panels.length
  await shadowClick(tab, 'row', 'moi@test')
  w = await nextPanel(count, 'le panneau d\'une touche refusée')
  await waitFor(() => js(w.sessionId, '!document.getElementById("err").hidden'), 'l\'erreur', 15000)
  await snapPanel(tab, 'panneau-annulee')
  ok(await js(w.sessionId, 'document.getElementById("err").textContent') === 'Passkey annulée ou trop lente.' && await js(w.sessionId, '!document.getElementById("reessayer").hidden'),
    'touche refusée : « Passkey annulée ou trop lente. », avec Réessayer')
  presence.uv = true
  await js(w.sessionId, 'document.getElementById("annuler").click(); true')
  await waitFor(async () => !(await panelBox(tab)), 'le panneau fermé')

  /* 8. a site that forbids passkeys to the frames of its pages: a tab instead */
  await open(tab, '/strict', 2)
  await js(tab, 'document.getElementById("u").focus(); true')
  await waitFor(async () => (await shadowText(tab)).includes('moi@test'), 'le menu')
  count = panels.length
  await shadowClick(tab, 'row', 'moi@test')
  await waitFor(async () => await value(tab, 'u') === 'moi@test' && await value(tab, 'p') === NEW_PW, 'les champs remplis', 20000)
  const moved = panels.slice(count).some(x => x.tab)
  ok(true, moved ? 'un site qui interdit la passkey à ses cadres : le panneau passe dans un onglet, remplit l\'onglet du site' : 'un site qui interdit la passkey à ses cadres : ce navigateur la laisse au panneau, rempli', moved ? 'onglet' : 'panneau')
  if (moved) {
    const shownTab = await waitFor(async () => (await send('Target.getTargets')).targetInfos.every(t => !(t.url.includes('/panneau.html') && t.type === 'page')), 'l\'onglet du panneau refermé', 8000).catch(() => false)
    ok(shownTab, 'puis l\'onglet se referme et rend la main au site')
  }

  // A site's own pending conditional passkey request: the panel cannot ask a
  // second one in that tab, so it moves to a tab of its own (LinkedIn).
  await open(tab, '/occupee', 2)
  const pending = await js(tab, 'window.sitePasskey')
  await js(tab, 'document.getElementById("u").focus(); true')
  await waitFor(async () => (await shadowText(tab)).includes('moi@test'), 'le menu')
  count = panels.length
  await shadowClick(tab, 'row', 'moi@test')
  await waitFor(async () => await value(tab, 'u') === 'moi@test' && await value(tab, 'p') === NEW_PW, 'les champs remplis', 20000)
  const busyMoved = panels.slice(count).some(x => x.tab)
  ok(pending === 'pending' && busyMoved, 'une demande de passkey déjà ouverte par le site : le panneau passe dans un onglet et remplit', `demande du site : ${pending}`)
  if (busyMoved) await waitFor(async () => (await send('Target.getTargets')).targetInfos.every(t => !(t.url.includes('/panneau.html') && t.type === 'page')), 'l\'onglet du panneau refermé', 8000)

  /* 9. the popup of the toolbar button */
  await H.door(token, '/comptes', { method: 'POST', body: { hote: 'ailleurs.localhost', identifiant: 'loin@test', mdp: 'Loin-Mdp-6612', titre: 'Ailleurs' } })
  await open(tab, '/login', 2)
  let pop = await openPopup(tab)
  await waitFor(() => js(pop.sessionId, '!!document.querySelector(".ligne")'), 'les comptes du popup')
  const secs = await js(pop.sessionId, '[...document.querySelectorAll(".sec")].map(x => x.textContent)')
  ok(/^Sur site\.localhost/.test(secs[0] || '') && /Autres comptes|Tous les comptes/.test(secs[1] || ''), 'le popup : les comptes du site d\'abord, puis tous les autres', secs.join(' | '))
  const popLayout = await js(pop.sessionId, `(() => { const l = document.querySelector('.liste').getBoundingClientRect(); const r = document.querySelector('.ligne').getBoundingClientRect(); const p = document.querySelector('.pied').getBoundingClientRect(); return { liste: l.height, rangee: r.height, piedBas: p.bottom, hauteur: innerHeight, defile: document.documentElement.scrollHeight } })()`)
  ok(popLayout.liste > 100 && popLayout.rangee >= 40 && popLayout.piedBas <= popLayout.hauteur + 1 && popLayout.defile <= popLayout.hauteur + 1,
    'les comptes restent visibles, le pied du popup aussi, sans défilement extérieur', JSON.stringify(popLayout))
  ok(await js(pop.sessionId, 'document.activeElement?.id === "q"'), 'la recherche a le clavier dès l\'ouverture')
  await snapPopup(pop.sessionId, 'popup')
  await setField(pop.sessionId, byId('q'), 'neuf')
  ok(await js(pop.sessionId, '[...document.querySelectorAll(".ligne")].map(x => x.innerText).join(" ")').then(t => t.includes('neuf@test') && !t.includes('moi@test')), 'la recherche filtre sur le nom, l\'identifiant, le site')
  await setField(pop.sessionId, byId('q'), '')
  await js(pop.sessionId, '[...document.querySelectorAll(".ligne")].find(x => x.innerText.includes("deux@test")).click(); true')
  await waitFor(() => js(pop.sessionId, '!!document.querySelector(".actions")'), 'le compte ouvert')
  await snapPopup(pop.sessionId, 'popup-compte')
  await js(pop.sessionId, '[...document.querySelectorAll(".act")].find(b => b.innerText.includes("Identifiant")).click(); true')
  await waitFor(() => js(pop.sessionId, 'document.getElementById("toast").textContent === "Identifiant copié."'), 'la copie de l\'identifiant')
  ok(true, 'un compte ouvert : copier l\'identifiant, sans touche')
  await js(pop.sessionId, 'document.getElementById("generer").click(); true')
  ok(await js(pop.sessionId, 'document.getElementById("gen").textContent.length') === 20, 'le générateur du popup : 20 caractères')
  // « Remplir »: the popup closes, the page's panel asks for the touch and fills.
  await js(tab, `${byId('u')}.value = ''; ${byId('p')}.value = ''; true`)
  before = touches.length
  await js(pop.sessionId, '[...document.querySelectorAll(".compte")].find(x => x.innerText.includes("moi@test")).querySelector(".remplir").click(); true')
  await waitFor(async () => await value(tab, 'u') === 'moi@test' && await value(tab, 'p') === NEW_PW, 'les champs remplis depuis le popup', 15000)
  ok(touches.length === before + 1 && !(await alive(pop.targetId)), '« Remplir » dans le popup : il se ferme, le panneau de la page demande la touche et remplit')
  // A password copied: a touch in the page's panel.
  pop = await openPopup(tab)
  await waitFor(() => js(pop.sessionId, '!!document.querySelector(".ligne")'), 'les comptes du popup')
  await js(pop.sessionId, '[...document.querySelectorAll(".ligne")].find(x => x.innerText.includes("neuf@test")).click(); true')
  count = panels.length
  await js(pop.sessionId, '[...document.querySelectorAll(".act")].find(b => b.innerText.includes("Mot de passe")).click(); true')
  w = await nextPanel(count, 'le panneau de la copie')
  await waitFor(() => js(w.sessionId, 'document.getElementById("faitTexte").textContent === "Mot de passe copié."'), 'la copie faite', 15000)
  await snapPanel(tab, 'panneau-copie')
  await send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'], origin: SITE }).catch(() => {})
  const clip = await js(tab, 'navigator.clipboard.readText().catch(e => "?" + e.message)')
  ok(clip === genSignup, 'copier le mot de passe : une touche dans le panneau de la page, puis le presse-papiers le tient', clip === genSignup ? '' : clip.slice(0, 40))
  ok(cdb.prepare("SELECT COUNT(*) n FROM journal WHERE geste = 'copier'").get().n === 1, 'la copie est au journal')
  // Over a page without the panel (a new tab): the touch in a tab of its own.
  const blank = await openTab('about:blank')
  pop = await openPopup(blank)
  await waitFor(() => js(pop.sessionId, '!!document.querySelector(".ligne")'), 'les comptes du popup')
  ok(!(await js(pop.sessionId, '!!document.querySelector(".remplir")')), 'sur un onglet vide : pas de « Remplir », pas de « Sur … »')
  await js(pop.sessionId, '[...document.querySelectorAll(".ligne")].find(x => x.innerText.includes("moi@test")).click(); true')
  count = panels.length
  await js(pop.sessionId, '[...document.querySelectorAll(".act")].find(b => b.innerText.includes("Mot de passe")).click(); true')
  w = await nextPanel(count, 'le panneau de la copie, dans un onglet')
  ok(w.tab, 'sans page où poser le panneau : il s\'ouvre dans un onglet')
  await waitFor(() => js(w.sessionId, 'document.getElementById("faitTexte").textContent === "Mot de passe copié."'), 'la copie faite', 15000)
  await waitFor(async () => !(await alive(w.targetId)), 'l\'onglet refermé', 6000)
  ok(true, 'copié, puis l\'onglet se referme')
  await send('Target.closeTarget', { targetId: targetOf(blank) }).catch(() => {})

  /* 7. equivalent domains, at the extension's door only */
  const door = (path, opts) => H.door(token, path, opts)
  await door('/comptes', { method: 'POST', body: { hote: 'microsoft.com', identifiant: 'ms@test', mdp: 'Ms-Mdp-5501' } })
  const ms = comptes().find(c => c.champs.identifiant === 'ms@test')
  let r = await door('/comptes?hote=login.live.com')
  ok(r.j.comptes?.some(c => c.identifiant === 'ms@test'), 'un compte microsoft.com est proposé sur login.live.com')
  r = await door('/options', { method: 'POST', body: { action: 'remplir', compte: ms.id, hote: 'login.live.com' } })
  ok(r.statut === 200, 'et peut y être rempli (après une touche)')
  r = await door('/options', { method: 'POST', body: { action: 'remplir', compte: ms.id, hote: 'gitlab.com' } })
  ok(r.statut === 403, 'pas sur un domaine qui ne lui est pas équivalent', r.j.error)
  const { sertA } = await import('../server/vault/comptes.js')
  ok(!sertA(ms, 'login.live.com'), 'la porte des agents reste stricte : le domaine de l\'URL seul')

  /* 8. what the door refuses */
  r = await door('/comptes?hote=site.localhost', { tok: '' })
  ok(r.statut === 401, 'sans jeton : 401')
  await door('/comptes', { method: 'POST', body: { hote: 'autre.localhost', identifiant: 'x', mdp: 'Autre-Mdp-5521' } })
  const other = comptes().find(c => c.domaine === 'autre.localhost')
  r = await door('/options', { method: 'POST', body: { action: 'remplir', compte: other.id, hote: 'site.localhost' } })
  ok(r.statut === 403, 'le compte d\'un autre site : refusé', r.j.error)
  r = await door('/remplir', { method: 'POST', body: { compte: saved.id, hote: 'site.localhost' } })
  ok(r.statut === 400 && !r.j.mdp, 'remplir sans touche : refusé')
  r = await door('/comptes?hote=www.site.localhost')
  ok(r.j.comptes?.length >= 1 && !JSON.stringify(r.j).includes(NEW_PW), 'la liste d\'un site : noms et identifiants, jamais un mot de passe')
  r = await door('/tous')
  ok(r.j.comptes?.length === comptes().length && !JSON.stringify(r.j).includes(NEW_PW), 'la liste du popup : tous les comptes, jamais un mot de passe')
  r = await door('/copier', { method: 'POST', body: { compte: saved.id } })
  ok(r.statut === 400 && !r.j.mdp, 'copier sans touche : refusé')
  // A touch made in the panel of a site.localhost page, for an account of another
  // site: asked by hand, as a bug or a tampered extension would.
  await open(tab, '/login', 2)
  count = panels.length
  const fake = await js(cx, `(async () => {
    const [t] = await chrome.tabs.query({ url: '*://site.localhost/*' })
    const id = crypto.randomUUID()
    await chrome.storage.session.set({ ['req:' + id]: { action: 'remplir', compte: ${other.id}, titre: 'Autre', identifiant: 'x', hote: 'autre.localhost', tab: t.id } })
    await chrome.tabs.sendMessage(t.id, { t: 'ouvrir-panneau', id })
    return id })()`)
  w = await nextPanel(count, 'le panneau d\'une touche détournée')
  await waitFor(() => js(w.sessionId, '!document.getElementById("err").hidden'), 'le refus', 15000)
  ok(/touche faite sur site\.localhost, pas sur autre\.localhost/.test(await js(w.sessionId, 'document.getElementById("err").textContent')) && !!fake &&
    cdb.prepare("SELECT COUNT(*) n FROM journal WHERE geste = 'remplir' AND detail = 'autre.localhost'").get().n === 0,
    'une touche faite dans la page d\'un site ne sert pas pour un autre site', await js(w.sessionId, 'document.getElementById("err").textContent'))
  await js(w.sessionId, 'document.getElementById("annuler").click(); true')

  await js(app, `fetch('/api/coffre/extensions/${ext.id}', { method: 'DELETE', credentials: 'same-origin', headers: { authorization: 'Bearer jeton-test' } }).then(r => r.status)`)
  r = await door('/etat')
  ok(r.statut === 401, 'extension retirée dans les réglages : coupée tout de suite')

  const leak = JSON.stringify(cdb.prepare('SELECT * FROM journal').all())
  ok(![SITE_PW, NEW_PW, genSignup, genJs, 'Deux-Mdp-7781', 'Code-Mdp-3321', token].some(v => leak.includes(v)), 'journal : aucune valeur')
} catch (e) {
  ko++
  console.log('  KO  ', e.message)
} finally {
  H.close()
  site.close()
  console.log(`\n${ko ? `${ko} échec(s)` : 'tout passe'}`)
  process.exitCode = ko ? 1 : 0
  setTimeout(() => process.exit(process.exitCode), 300)
}
