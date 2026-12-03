/**
 * End to end of the vault, on a throwaway database and master key, inside a real
 * headless Chromium fitted with a virtual authenticator that can do PRF.
 *
 * What this script proves, in order:
 *  1. the setup (authenticator app + passkey) then the first opening, which
 *     hands out the backup key;
 *  2. a saved account exists in the database ONLY encrypted, and the server
 *     holds its own sealed copy of the vault key;
 *  3. every account is used by an agent through coffre_http without asking, the
 *     value comes back masked; towards another site than the account's, refused;
 *  4. /valeur only goes out to a local client;
 *  5. the MCP lists, and never contains the value;
 *  6. a second account is usable at once by every agent; a wrong key is refused;
 *  7. closing then reopening with the passkey returns the items (PRF really reopens);
 *  8. the backup key + the app code reopen too;
 *  9. importing a Passky export;
 * 10. a passkey WITHOUT PRF: the device keeps its half and reopens.
 *
 * Screenshots in $COFFRE_CAPTURES (a temporary folder by default).
 *
 * Run: cd web && npm run build && cd .. && node scripts/e2e-vault.mjs
 */
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'

const tmp = mkdtempSync(join(tmpdir(), 'coffre-e2e-'))
const PORT = 18000 + Math.floor(Math.random() * 1000)
const ORIGIN = `http://localhost:${PORT}`
Object.assign(process.env, {
  AGENDA_TOKEN: 'jeton-test', HOST: '127.0.0.1', PORT: String(PORT), AGENDA_GCAL_ICS: '',
  AGENDA_DB: join(tmp, 'todo.db'), AGENDA_KB: join(tmp, 'kb'), AGENDA_KB_DB: join(tmp, 'kb.db'),
  AGENDA_FILES: join(tmp, 'files'), COFFRE_DB: join(tmp, 'coffre.db'), COFFRE_CLE_MAITRE: join(tmp, 'cle-maitre'), COFFRE_ICONES: join(tmp, 'icones'),
  COFFRE_RP_ID: 'localhost', COFFRE_ORIGIN: ORIGIN, COFFRE_TG: 'off',
  COFFRE_TOKEN_CLAUDE: 'jeton-claude-test', COFFRE_TOKEN_GROK: 'jeton-grok-test', COFFRE_CLIENTS_LOCAUX: 'claude'
})
mkdirSync(process.env.AGENDA_KB, { recursive: true })
const SHOTS = process.env.COFFRE_CAPTURES || join(tmp, 'captures')
mkdirSync(SHOTS, { recursive: true })

await import('../server/index.js')
const { cdb } = await import('../server/vault/db.js')
const { totp, ouvrir } = await import('../server/vault/crypto.js')
const { comptes, domaineDe } = await import('../server/vault/comptes.js')
const readSetting = cle => cdb.prepare('SELECT valeur FROM reglages WHERE cle = ?').get(cle)?.valeur ?? null

let ko = 0
const ok = (cond, what, detail = '') => {
  console.log(`${cond ? '  ok  ' : '  KO  '} ${what}${detail ? ` (${detail})` : ''}`)
  if (!cond) ko++
}
const pause = ms => new Promise(r => setTimeout(r, ms))

/* ------------------------------ chromium + CDP ------------------------------ */

const DBG = 19000 + Math.floor(Math.random() * 1000)
const chrome = spawn('/usr/bin/chromium', [
  '--headless=new', `--remote-debugging-port=${DBG}`, `--user-data-dir=${join(tmp, 'chrome')}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1280,860', 'about:blank'
], { stdio: 'ignore' })

let ws; let n = 0
const pending = new Map()
async function cdp () {
  for (let i = 0; i < 50; i++) {
    try {
      const l = await (await fetch(`http://127.0.0.1:${DBG}/json/list`)).json()
      const p = l.find(t => t.type === 'page')
      if (p) {
        ws = new WebSocket(p.webSocketDebuggerUrl)
        await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
        ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id) } }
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
  while (Date.now() - t0 < ms) { if (await js(expr).catch(() => false)) return true; await pause(150) }
  throw new Error(`attendu en vain : ${what}`)
}
const click = (labelText, within = '.cof') => js(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(within)} + ' button,' + ${JSON.stringify(within)} + ' label')].find(x => x.textContent.trim().startsWith(${JSON.stringify(labelText)}) && !x.disabled); if (!b) throw new Error('bouton absent : ' + ${JSON.stringify(labelText)}); b.click(); return true })()`)
const clickTitle = title => js(`(() => { const b = document.querySelector('[title=${JSON.stringify(title)}]'); if (!b) throw new Error('absent : ${title}'); b.click(); return true })()`)
/* A React controlled field: you must go through the native setter, then the input event. */
const typeInto = (cssSel, valeur, idx = 0) => js(`(() => {
  const el = document.querySelectorAll(${JSON.stringify(cssSel)})[${idx}]
  if (!el) throw new Error('champ absent : ${cssSel}')
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(valeur)})
  el.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
const fieldLabel = (label, valeur) => js(`(() => {
  const l = [...document.querySelectorAll('label.coflab')].find(x => x.textContent.trim().startsWith(${JSON.stringify(label)}))
  const el = l && l.querySelector('input,textarea')
  if (!el) throw new Error('champ absent : ${label}')
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(valeur)})
  el.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
const rowExists = name => `[...document.querySelectorAll('.cofitem b')].some(b => b.textContent === ${JSON.stringify(name)}) && !document.querySelector('.cofedit')`
const openRow = name => js(`(() => { const r = [...document.querySelectorAll('.cofitem')].find(x => x.querySelector('b')?.textContent === ${JSON.stringify(name)}); if (!r) throw new Error('ligne absente : ${name}'); r.click(); return true })()`)
const labelText = () => js('document.querySelector(".cof")?.innerText || ""')
async function capture (shotName, size = 1280) {
  await send('Emulation.setDeviceMetricsOverride', { width: size, height: size < 600 ? 860 : 860, deviceScaleFactor: 1, mobile: size < 600 })
  await pause(250)
  const { data } = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(SHOTS, `${shotName}.png`), Buffer.from(data, 'base64'))
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false })
}

const agent = (token, path, payload, verb = 'POST') => fetch(`${ORIGIN}/coffre-agents${path}`, {
  method: verb,
  headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
  body: payload ? JSON.stringify(payload) : undefined
}).then(async r => ({ statut: r.status, j: await r.json().catch(() => ({})) }))
const GROK = 'jeton-grok-test'; const CLAUDE = 'jeton-claude-test'

const FREE_PASSWORD = 'Tr3s-Secret-Libre-4821'
const SECOND_PASSWORD = 'Tr3s-Secret-Deux-9917'

try {
  await cdp()
  await send('Page.enable'); await send('Runtime.enable')
  await send('WebAuthn.enable')
  const { authenticatorId: auth1 } = await send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true }
  })

  await send('Page.navigate', { url: `${ORIGIN}/?t=jeton-test` })
  await waitFor('!!document.querySelector("[title^=\\"Les mots de passe\\"]")', 'la barre laterale')
  // The launch animation (about two seconds) would cover the first captures.
  await waitFor('!document.querySelector(".lancement")', 'la fin du lancement', 6000)
  await clickTitle('Les mots de passe')

  /* 1. setup */
  await waitFor('!!document.querySelector(".cofqr svg")', 'le QR de l\'appli')
  const secret = (await js('document.querySelector(".cofcarte > .cofmono").textContent')).replace(/\s/g, '')
  ok(/^[A-Z2-7]{32}$/.test(secret), 'secret TOTP affiché')
  await capture('1-mise-en-route', 1280)
  await typeInto('input[inputmode=numeric]', totp(secret))
  await click('Créer la passkey')
  await waitFor('document.querySelector(".cof")?.innerText.includes("Le coffre est vide")', 'le coffre ouvert et vide')
  ok(cdb.prepare("SELECT COUNT(*) n FROM enveloppes WHERE type = 'passkey'").get().n === 1, 'enveloppe passkey (PRF) posée')
  for (let i = 0; i < 40 && !readSetting('sequestre'); i++) await pause(150)   // the escrow leaves right after opening
  const seq = readSetting('sequestre')
  let backupKey = seq ? ouvrir(seq).cle : ''
  ok(/^([A-Z2-7]{4}-){7}[A-Z2-7]{4}$/.test(backupKey) && !(await labelText()).includes(backupKey), 'clé de secours au séquestre dès la création, jamais affichée')

  /* 0. the domain an account may travel to */
  const domains = [['https://www.ovh.com/manager/', 'ovh.com'], ['eu.api.ovh.com', 'ovh.com'], ['https://moi.github.io/x', 'moi.github.io'],
    ['bbc.co.uk', 'bbc.co.uk'], ['https://login.bbc.co.uk', 'bbc.co.uk'], ['', ''], ['192.168.1.4', '192.168.1.4']]
  ok(domains.every(([u, d]) => domaineDe(u) === d), 'domaine permis tiré de l\'URL', domains.filter(([u, d]) => domaineDe(u) !== d).map(([u]) => `${u} -> ${domaineDe(u)}`).join(', '))

  /* 2. one account */
  await clickTitle('Nouveau compte')
  await fieldLabel('Nom', 'Echo libre')
  await fieldLabel('URL', 'httpbin.org')
  await fieldLabel('Identifiant', 'user@test')
  await fieldLabel('Mot de passe', FREE_PASSWORD)
  await capture('3-fiche-edition', 1280)
  await click('Enregistrer')
  await waitFor(rowExists('Echo libre'), 'le compte dans la liste')
  await capture('4-liste', 1280)
  await capture('4-liste-tel', 400)
  const dump = JSON.stringify(cdb.prepare('SELECT * FROM elements').all())
  ok(!dump.includes(FREE_PASSWORD) && !dump.includes('user@test') && !dump.includes('httpbin'), 'en base : rien en clair dans elements')
  const serverCopy = readSetting('cle_serveur')
  ok(!!serverCopy && !serverCopy.includes(FREE_PASSWORD), 'copie de la clé du coffre scellée sur le serveur')
  const seen = comptes().find(x => x.slug === 'echo-libre')
  ok(seen?.domaine === 'httpbin.org' && seen?.champs.mdp === FREE_PASSWORD, 'le serveur ouvre le compte avec sa copie', seen?.domaine)

  /* 2 bis. the site icons, fetched by the server */
  const iconStatus = host => js(`fetch('/api/coffre/icone/${host}', { credentials: 'same-origin' }).then(async r => r.status + ' ' + (r.headers.get('content-type') || '') + ' ' + (r.headers.get('content-security-policy') || ''))`)
  const gh = await iconStatus('github.com')
  ok(/^200 image\//.test(gh) && /sandbox/.test(gh), 'favicon de github.com servi, en bac à sable', gh.split(' ').slice(0, 2).join(' '))
  ok((await iconStatus('127.0.0.1.nip.io')).startsWith('404'), 'favicon : une adresse interne est refusée')
  const noSession = await fetch(`${ORIGIN}/api/coffre/icone/github.com`, { headers: { authorization: 'Bearer jeton-test' } }).then(r => r.status)
  ok(noSession === 401, 'favicon : rien sans le coffre ouvert')
  await waitFor('!!document.querySelector(".cofitem .cofav img")', 'l\'icone dans la liste')
  await js('document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true }))')
  ok(await js('document.activeElement?.closest(".coffind") !== null'), 'la touche / met le curseur dans la recherche')
  await js('document.activeElement.blur()')

  /* 3. coffre_http */
  let r = await agent(GROK, '/http', { url: 'https://httpbin.org/anything?x={{coffre:echo-libre.mdp}}', en_tetes: { 'X-Secret': '{{coffre:echo-libre.mdp}}' } })
  ok(r.statut === 200 && r.j.statut === 200, 'coffre_http vers httpbin', `statut ${r.j.statut}`)
  ok(!JSON.stringify(r.j).includes(FREE_PASSWORD) && JSON.stringify(r.j).includes('[coffre:masqué]'), 'la valeur revient masquée')
  r = await agent(GROK, '/http', { url: 'https://postman-echo.com/get', en_tetes: { 'X-Secret': '{{coffre:echo-libre.mdp}}' } })
  ok(r.statut === 400 && /ne peut partir que vers/.test(r.j.error), 'site non permis : refusé')
  r = await agent(GROK, '/http', { url: 'https://{{coffre:echo-libre.mdp}}.httpbin.org/' })
  ok(r.statut === 400, 'référence dans le nom du site : refusée')
  r = await agent('faux', '/secrets', null, 'GET')
  ok(r.statut === 401, 'jeton inconnu : 401')

  /* 4. /valeur */
  r = await agent(CLAUDE, '/valeur', { secret: 'echo-libre', champ: 'mdp' })
  ok(r.statut === 200 && r.j.valeur === FREE_PASSWORD, '/valeur pour claude en local')
  r = await agent(GROK, '/valeur', { secret: 'echo-libre', champ: 'mdp' })
  ok(r.statut === 400 && !r.j.valeur, '/valeur refusée à grok')

  /* 4 bis. the `coffre run` command line, when COFFRE_CLI points at it */
  if (!process.env.COFFRE_CLI) console.log('  --   coffre run : COFFRE_CLI absent, sauté')
  else {
  const cli = (...args) => new Promise(res => {
    const p = spawn('python3', [process.env.COFFRE_CLI, ...args], {
      env: { ...process.env, COFFRE_URL: `${ORIGIN}/coffre-agents`, COFFRE_TOKEN_CLAUDE: CLAUDE, COFFRE_CLIENT: 'claude' }
    })
    let out = ''
    p.stdout.on('data', d => { out += d }); p.stderr.on('data', d => { out += d })
    p.on('close', code => res({ code, out }))
  })
  let o = await cli('run', '--env', 'SEC=coffre://echo-libre.mdp', '--', 'sh', '-c', 'echo "valeur=$SEC"; [ "$SEC" = "' + FREE_PASSWORD + '" ] && echo egal')
  ok(o.code === 0 && o.out.includes('egal') && o.out.includes('valeur=[coffre:masqué]') && !o.out.includes(FREE_PASSWORD), 'coffre run : injectée, masquée à l\'écran', o.out.trim().replace(/\n/g, ' | '))
  o = await cli('lister')
  ok(o.code === 0 && o.out.includes('echo-libre') && !o.out.includes(FREE_PASSWORD), 'coffre lister')
  }

  /* 5. MCP */
  const mcp = async (method, params = {}) => (await agent(GROK, '/mcp', { jsonrpc: '2.0', id: 1, method, params })).j
  const init = await mcp('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
  ok(init.result?.serverInfo?.name === 'coffre', 'MCP initialize')
  const toolList = await mcp('tools/list')
  const toolNames = (toolList.result?.tools || []).map(t => t.name).sort().join(',')
  ok(toolNames === 'coffre_http,coffre_lister', 'MCP : deux outils', toolNames)
  const listing = await mcp('tools/call', { name: 'coffre_lister', arguments: {} })
  ok(listing.result?.content?.[0]?.text.includes('echo-libre') && !JSON.stringify(listing).includes(FREE_PASSWORD), 'coffre_lister sans valeur')
  const viaMcp = await mcp('tools/call', { name: 'coffre_http', arguments: { url: 'https://httpbin.org/anything', en_tetes: { Authorization: 'Bearer {{coffre:echo-libre.mdp}}' } } })
  ok(!viaMcp.result?.isError && !JSON.stringify(viaMcp).includes(FREE_PASSWORD), 'coffre_http par MCP, masqué')

  /* 6. a second account: every agent uses it at once */
  await clickTitle('Nouveau compte')
  await fieldLabel('Nom', 'Echo deux')
  await fieldLabel('URL', 'https://httpbin.org/login')
  await fieldLabel('Mot de passe', SECOND_PASSWORD)
  await click('Enregistrer')
  await waitFor(rowExists('Echo deux'), 'le second compte')
  for (const [who, tok] of [['grok', GROK], ['claude', CLAUDE]]) {
    r = await agent(tok, '/http', { url: 'https://httpbin.org/anything', en_tetes: { 'X-S': '{{coffre:echo-deux.mdp}}' } })
    ok(r.statut === 200 && r.j.statut === 200 && !JSON.stringify(r.j).includes(SECOND_PASSWORD), `${who} s'en sert sans demander, masqué`)
  }
  r = await agent(GROK, '/http', { url: 'https://httpbin.org/anything', en_tetes: { 'X-S': '{{coffre:inconnu.mdp}}' } })
  ok(r.statut === 400 && /coffre_lister/.test(r.j.error), 'compte inconnu : refusé')
  const wrongKey = await js(`fetch('/api/coffre/cle-serveur', { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json', authorization: 'Bearer jeton-test' }, body: JSON.stringify({ cle: 'A'.repeat(43) }) }).then(r => r.status)`)
  ok(wrongKey === 400 && readSetting('cle_serveur') === serverCopy, 'une mauvaise clé du coffre est refusée')

  /* 6 bis. edit from the row, delete in two steps */
  await openRow('Echo deux')
  await waitFor('!!document.querySelector(".cofedit")', 'la fenetre de modification')
  await capture('5-modifier', 1280)
  await fieldLabel('Identifiant', 'deux@test')
  await click('Enregistrer')
  await waitFor(`${rowExists('Echo deux')} && document.querySelector('.cof').innerText.includes('deux@test')`, 'la modification')
  ok(comptes().find(x => x.slug === 'echo-deux')?.champs.identifiant === 'deux@test', 'modifié depuis la ligne, les agents voient la nouvelle valeur')
  await clickTitle('Nouveau compte')
  await fieldLabel('Nom', 'Jetable')
  await click('Enregistrer')
  await waitFor(rowExists('Jetable'), 'le compte jetable')
  await openRow('Jetable')
  await waitFor('!!document.querySelector(".cofedit")', 'la fenetre du jetable')
  await click('Supprimer')
  await click('Supprimer pour de bon')
  await waitFor('!document.querySelector(".cofedit") && document.querySelectorAll(".cofitem").length === 2', 'la suppression')
  ok(!comptes().some(x => x.slug === 'jetable'), 'supprimé en deux temps')

  /* 7. close, reopen with the passkey */
  await click('Fermer')
  await waitFor('!!document.querySelector(".cofgros")', 'le verrou')
  await capture('6-verrou-tel', 400)
  await js('document.querySelector(".cofgros").click()')
  await waitFor('document.querySelectorAll(".cofitem").length === 2', 'deux elements apres reouverture')
  ok(true, 'rouvert par la passkey (PRF), deux éléments déchiffrés')
  await capture('7-liste', 1280)

  /* 8. backup key */
  await click('Fermer')
  await waitFor('!!document.querySelector(".cofgros")', 'le verrou')
  await click("J'ai perdu mes passkeys")
  await click("J'ai la clé écrite")
  await typeInto('.cofcarte input.cofmono', backupKey.toLowerCase())
  await typeInto('.cofcarte input[inputmode=numeric]', totp(secret))
  await click('Ouvrir')
  await waitFor('document.querySelector(".rg")?.innerText.includes("Ajouter une passkey")', 'reglages apres secours')
  ok(true, 'rouvert par la clé de secours + code, les réglages s\'ouvrent')
  const toVault = () => clickTitle('Les mots de passe')

  /* 8 bis. recovery through the escrow: cancelled by a passkey, then carried through */
  process.env.COFFRE_DELAI_RECUP_H = '1'
  await toVault()
  await click('Fermer')
  await waitFor('!!document.querySelector(".cofgros")', 'le verrou')
  await click("J'ai perdu mes passkeys")
  await typeInto('.cofcarte input[inputmode=numeric]', totp(secret))
  await click('Demander')
  await waitFor('document.querySelector(".cof")?.innerText.includes("pourra s\'ouvrir")', 'la demande en attente')
  await capture('9-recuperation-attente-tel', 400)
  ok(!!readSetting('recuperation'), 'récupération demandée, en attente 1 h')
  await click('Retour')
  await js('document.querySelector(".cofgros").click()')
  await waitFor('document.querySelectorAll(".cofitem").length >= 2', 'reouverture par passkey')
  ok(!readSetting('recuperation'), 'une touche de passkey annule la récupération')
  process.env.COFFRE_DELAI_RECUP_H = '0'
  await click('Fermer')
  await waitFor('!!document.querySelector(".cofgros")', 'le verrou')
  await click("J'ai perdu mes passkeys")
  await typeInto('.cofcarte input[inputmode=numeric]', totp(secret))
  await click('Demander')
  await waitFor('document.querySelector(".cof")?.innerText.includes("attente est finie")', 'la recuperation prete')
  await typeInto('.cofcarte input[inputmode=numeric]', totp(secret))
  await click('Ouvrir le coffre')
  await waitFor('document.querySelector(".rg")?.innerText.includes("Ajouter une passkey")', 'coffre ouvert par recuperation')
  ok(!readSetting('recuperation'), 'récupération menée au bout : coffre ouvert sans passkey ni clé tapée')
  await capture('10-reglages-secours', 1280)
  await capture('10-reglages-tel', 400)

  /* 8 ter. a vault from before the escrow receives one all by itself */
  cdb.prepare("DELETE FROM reglages WHERE cle = 'sequestre'").run()
  const authBefore = readSetting('secours_auth')
  await toVault()
  await click('Fermer')
  await waitFor('!!document.querySelector(".cofgros")', 'le verrou')
  await js('document.querySelector(".cofgros").click()')
  await waitFor('document.querySelectorAll(".cofitem").length >= 2', 'reouverture')
  for (let i = 0; i < 40 && !readSetting('sequestre'); i++) await pause(150)
  ok(!!readSetting('sequestre') && readSetting('secours_auth') !== authBefore, 'coffre sans séquestre : clé neuve, gardée sur le serveur, sans rien demander')
  backupKey = ouvrir(readSetting('sequestre')).cle
  await clickTitle('Réglages')
  await waitFor('!!document.querySelector(".rg .cofimport")', 'les reglages du coffre')

  /* 9. Passky import */
  const passkyExport = join(tmp, 'passky_export.json')
  writeFileSync(passkyExport, JSON.stringify({ encrypted: false, passwords: [
    { website: 'ovh.com', username: 'gd123-ovh', password: 'ovh-mdp-1', message: 'compte principal' },
    { website: 'mail.google.com', username: 'x@gmail.com', password: 'g-mdp-2', message: '' },
    { website: 'httpbin.org', username: 'user@test', password: 'doublon', message: '' }
  ] }))
  const { root } = await send('DOM.getDocument')
  const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '.cofimport input' })
  await send('DOM.setFileInputFiles', { nodeId, files: [passkyExport] })
  await waitFor('document.querySelector(".rg")?.innerText.includes("importés")', 'le message d\'import')
  const msg = await js('document.querySelector(".rg").innerText')
  ok(/2 comptes importés, 1 déjà présent/.test(msg), 'import Passky : 2 neufs, 1 doublon écarté')
  ok(!JSON.stringify(cdb.prepare('SELECT * FROM elements').all()).includes('ovh-mdp-1'), 'import : rien en clair en base')
  await capture('8-reglages', 1280)

  /* 10. a passkey without PRF */
  await send('WebAuthn.setUserVerified', { authenticatorId: auth1, isUserVerified: true })
  await send('WebAuthn.removeVirtualAuthenticator', { authenticatorId: auth1 })
  await send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: false, automaticPresenceSimulation: true }
  })
  await js(`(() => { const l = [...document.querySelectorAll('.cofajout input')]; return true })()`)
  await typeInto('.cofajout input', 'Sans PRF', 0)
  await typeInto('.cofajout input', totp(secret), 1)
  await click('Ajouter', '.rg')
  await waitFor('document.querySelector(".rg")?.innerText.includes("Une moitié de la clé")', 'appareil enregistre', 12000)
  ok(cdb.prepare("SELECT COUNT(*) n FROM enveloppes WHERE type = 'appareil' AND ct != ''").get().n === 1, 'enveloppe appareil posée')

  /* 10 bis. the Journal in the settings: the agents' uses of the vault, never a value */
  await js(`(() => { [...document.querySelectorAll('.rg-nav .sitem')].find(b => b.textContent.includes('Journal')).click(); return true })()`)
  await click('Coffre', '.jl-filtres')
  await waitFor('document.querySelector(".rg-page")?.innerText.includes("Appel HTTP · echo-libre")', 'le journal du coffre')
  const journal = await js('document.querySelector(".rg-page").innerText')
  ok(/Appel HTTP · echo-libre/.test(journal) && /Passkey ajoutée/.test(journal), 'Journal : les appels des agents et les gestes du coffre, par jour')
  ok(!journal.includes(FREE_PASSWORD), 'Journal : aucune valeur')
  await capture('10-journal', 1280)
  await toVault()
  await click('Fermer')
  await waitFor('!!document.querySelector(".cofgros")', 'le verrou')
  await js('document.querySelector(".cofgros").click()')
  await waitFor('document.querySelectorAll(".cofitem").length === 4', 'quatre elements par la passkey sans PRF', 12000)
  ok(true, 'rouvert par une passkey sans PRF (moitié appareil + moitié serveur)')

  /* 11. a PC without the phone's passkey: it asks, the phone approves */
  // The isolated context (cookies, storage, separate authenticator) is created by
  // the BROWSER connection, not by a page one.
  const nav = new WebSocket((await (await fetch(`http://127.0.0.1:${DBG}/json/version`)).json()).webSocketDebuggerUrl)
  await new Promise((res, rej) => { nav.onopen = res; nav.onerror = rej })
  const navSend = (method, params = {}) => new Promise((res, rej) => {
    const id = Math.floor(Math.random() * 1e9)
    const h = m => { const d = JSON.parse(m.data); if (d.id === id) { nav.removeEventListener('message', h); d.error ? rej(new Error(d.error.message)) : res(d.result) } }
    nav.addEventListener('message', h)
    nav.send(JSON.stringify({ id, method, params }))
  })
  const { browserContextId } = await navSend('Target.createBrowserContext')
  const { targetId } = await navSend('Target.createTarget', { url: 'about:blank', browserContextId })
  const cdpTarget = (await (await fetch(`http://127.0.0.1:${DBG}/json/list`)).json()).find(t => t.id === targetId)
  const pc = new WebSocket(cdpTarget.webSocketDebuggerUrl)
  await new Promise((res, rej) => { pc.onopen = res; pc.onerror = rej })
  const pendingPc = new Map(); let nPc = 0
  pc.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pendingPc.has(d.id)) { pendingPc.get(d.id)(d); pendingPc.delete(d.id) } }
  const sendPc = (method, params = {}) => new Promise((res, rej) => {
    const id = ++nPc
    pendingPc.set(id, d => d.error ? rej(new Error(`${method}: ${d.error.message}`)) : res(d.result))
    pc.send(JSON.stringify({ id, method, params }))
  })
  const jsPc = async expr => {
    const r = await sendPc('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
    return r.result.value
  }
  const waitForPc = async (expr, what, ms = 12000) => {
    const t0 = Date.now()
    while (Date.now() - t0 < ms) { if (await jsPc(expr).catch(() => false)) return; await pause(200) }
    throw new Error(`PC, attendu en vain : ${what}`)
  }
  const clickPc = t => jsPc(`(() => { const b = [...document.querySelectorAll('.cof button')].find(x => x.textContent.trim().startsWith(${JSON.stringify(t)}) && !x.disabled); if (!b) throw new Error('PC, bouton absent : ' + ${JSON.stringify(t)}); b.click(); return true })()`)
  await sendPc('Page.enable'); await sendPc('Runtime.enable'); await sendPc('WebAuthn.enable')
  await sendPc('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: false, automaticPresenceSimulation: true }
  })
  await sendPc('Page.navigate', { url: `${ORIGIN}/?t=jeton-test&coffre=coffre` })
  await waitForPc('!!document.querySelector(".cofgros")', 'le verrou du PC')
  await clickPc('Pas de passkey ici')
  await waitForPc('/^[A-Z2-9X]{3}-[A-Z2-9X]{3}$/.test(document.querySelector(".cofsecours")?.textContent || "")', 'le code du PC')
  const codePc = await jsPc('document.querySelector(".cofsecours").textContent')
  await waitFor(`document.querySelector(".cofajouts")?.innerText.includes(${JSON.stringify(codePc)})`, 'la demande du PC sur le telephone')
  ok(true, 'le téléphone voit la demande avec le même code', codePc)
  await capture('11-approbation-tel', 400)
  await click('Approuver')
  await waitForPc('document.querySelector(".cof")?.innerText.includes("Approuvé")', 'l\'approbation cote PC')
  await clickPc('Créer la passkey de ce PC')
  await waitForPc('document.querySelectorAll(".cofitem").length === 4', 'le coffre ouvert sur le PC')
  ok(true, 'PC : clé reçue du téléphone, passkey créée, quatre éléments déchiffrés')
  const nPasskeys = cdb.prepare('SELECT COUNT(*) n FROM passkeys').get().n
  await clickPc('Fermer')
  await waitForPc('!!document.querySelector(".cofgros")', 'le verrou du PC')
  await jsPc('document.querySelector(".cofgros").click()')
  await waitForPc('document.querySelectorAll(".cofitem").length === 4', 'reouverture du PC par sa passkey')
  ok(nPasskeys === 3, 'PC : rouvert seul par sa propre passkey (sans PRF, moitié appareil)')
  pc.close(); nav.close()

  ok(cdb.prepare('SELECT COUNT(*) n FROM journal').get().n > 5, 'journal tenu', `${cdb.prepare('SELECT COUNT(*) n FROM journal').get().n} lignes`)
  const leak = JSON.stringify(cdb.prepare('SELECT * FROM journal').all())
  ok(![FREE_PASSWORD, SECOND_PASSWORD].some(m => leak.includes(m)), 'journal : aucune valeur')
} catch (e) {
  ko++
  console.log('  KO  ', e.message)
  try { await capture('erreur', 1280); console.log('       texte :', (await labelText()).slice(0, 400)) } catch {}
} finally {
  try { ws?.close() } catch {}
  chrome.kill('SIGKILL')
  console.log(`\n${ko ? `${ko} échec(s)` : 'tout passe'} · captures : ${SHOTS}`)
  process.exitCode = ko ? 1 : 0
  setTimeout(() => process.exit(process.exitCode), 300)
}
