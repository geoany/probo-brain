/**
 * The extension on REAL login pages, in a real browser (Brave or Chromium,
 * headless), with a throwaway vault holding one fake account per site
 * (scripts/lib/extension-harness.mjs). For each page: are the elephants there,
 * does the menu offer the site's account, does choosing it fill the fields (the
 * login at once on the first screen of a login in two, login and password after
 * a touch otherwise)? Nothing is ever sent to a site.
 *
 *   E2E_BROWSER=~/.local/share/brave-essai/app/brave node scripts/real-sites-extension.mjs
 *   node scripts/real-sites-extension.mjs github reddit     # some sites only
 *   E2E_CAPTURES=<dir>    a capture of each page once filled
 *
 * The sites of one installation's own accounts go in data/real-sites.json (not
 * in git), lines of the same shape as SITES, the button as a string:
 *   [["mybank", "https://www.mybank.example/login", "", "^se connecter$"]]
 *
 * Sites change: a line that fails is first a page to look at (a bot check, a
 * button to click first, a redesign), then maybe a fix in extension/content.js.
 */
import { writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startHarness, pause } from './lib/extension-harness.mjs'

/* name, login page, the domain of the account in the vault (when it is not the
   page's: an equivalent domain), the text of a button to click first. */
const SITES = [
  ['github', 'https://github.com/login'],
  ['linkedin', 'https://www.linkedin.com/login/fr'],
  ['instagram', 'https://www.instagram.com/accounts/login/'],
  ['facebook', 'https://www.facebook.com/login'],
  ['x', 'https://x.com/i/flow/login'],
  ['microsoft', 'https://login.live.com/', 'microsoft.com'],
  ['google', 'https://accounts.google.com/'],
  ['proton', 'https://account.proton.me/login', 'protonmail.com'],
  ['coinbase', 'https://login.coinbase.com/signin'],
  ['reddit', 'https://www.reddit.com/login/'],
  ['deezer', 'https://account.deezer.com/fr/login/'],
  ['steam', 'https://store.steampowered.com/login/'],
  ['tiktok', 'https://www.tiktok.com/login/phone-or-email/email'],
  ['epic', 'https://www.epicgames.com/id/login/epic'],
  ['grok', 'https://accounts.x.ai/sign-in', 'grok.com', /login with email/i],
  ['openai', 'https://auth.openai.com/log-in', '', /^log in$/i],
  ['bluesky', 'https://bsky.app/', '', /^sign in$/i]
]

const own = join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'real-sites.json')
if (existsSync(own)) for (const [n, u, d, b] of JSON.parse(readFileSync(own, 'utf8'))) SITES.push([n, u, d || '', b ? new RegExp(b, 'i') : undefined])

const only = process.argv.slice(2)
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'
const H = await startHarness({ browserArgs: [`--user-agent=${UA}`, '--lang=fr-FR'] })
const { send, js, waitFor, shadowText, shadowCount, shadowClick, openTab, openVault, pair, touches } = H

const domainOf = url => new URL(url).hostname.split('.').slice(-2).join('.')
const LOGIN = 'essai@probo.test'
const PASS = 'Faux-Mdp-Probo-0042'

/* In the page: the field the person would click first (a password if one shows,
   else the login), and the values of the fields. Open shadow roots included. */
const FIELDS = `(() => {
  const all = []; const walk = r => { for (const e of r.querySelectorAll('*')) { if (e.tagName === 'INPUT') all.push(e); if (e.shadowRoot) walk(e.shadowRoot) } }
  walk(document)
  const vis = i => { const b = i.getBoundingClientRect(); const s = getComputedStyle(i); return b.width > 40 && b.height > 14 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05 }
  const shown = all.filter(i => vis(i) && !i.disabled)
  const pass = shown.find(i => i.type === 'password')
  const login = shown.find(i => /^(text|email|tel)$/.test(i.type) && /username|email/.test(i.getAttribute('autocomplete') || '')) ||
    shown.find(i => i.type === 'email') || shown.find(i => /^(text|tel)$/.test(i.type) && !/search|recherche/i.test(i.name + i.placeholder))
  return { pass, login }
})()`

const rows = []
try {
  const { secret } = await openVault()
  const { token } = await pair({ secret, name: 'Brave essai' })
  for (const [name, url, domain] of SITES) {
    await H.door(token, '/comptes', { method: 'POST', body: { hote: domain || domainOf(url), identifiant: LOGIN, mdp: PASS, titre: `Essai ${name}` } })
  }

  const tab = await openTab()
  for (const [name, url, , click] of SITES) {
    if (only.length && !only.includes(name)) continue
    const r = { site: name, badges: 0, menu: false, rempli: '', note: '' }
    try {
      await send('Page.bringToFront', {}, tab)
      await send('Page.navigate', { url }, tab)
      await waitFor(() => js(tab, 'document.readyState === "complete"'), 'la page', 20000).catch(() => {})
      await pause(3500)
      if (click) {
        // The last match: a welcome dialog sits after the page it covers (Bluesky).
        await js(tab, `(() => { const b = [...document.querySelectorAll('button, a, [role=button]')].filter(b => ${click}.test(b.textContent.trim())).pop(); b?.click(); return !!b })()`)
        await pause(3500)
      }
      r.badges = await shadowCount(tab, 'badge')
      const page = await js(tab, `(() => { const f = ${FIELDS}; return { pass: !!f.pass, login: !!f.login, title: document.title } })()`)
      if (!page.pass && !page.login) { r.note = `aucun champ (${page.title.slice(0, 40)})`; rows.push(r); continue }
      await js(tab, `(() => { const f = ${FIELDS}; (f.pass || f.login).focus(); return true })()`)
      r.menu = await waitFor(async () => (await shadowText(tab)).includes(LOGIN), 'le menu', 6000).catch(() => false)
      if (!r.menu) { rows.push(r); continue }
      const before = touches.length
      await shadowClick(tab, 'row', LOGIN)
      const filled = async () => js(tab, `(() => { const f = ${FIELDS}; return { pass: f.pass ? f.pass.value : null, login: f.login ? f.login.value : null } })()`)
      await waitFor(async () => { const v = await filled(); return v.pass === PASS || (!page.pass && v.login === LOGIN) }, 'les champs remplis', 15000).catch(() => {})
      const v = await filled()
      r.rempli = page.pass
        ? `${v.login === LOGIN ? 'identifiant + ' : v.login === null ? '' : 'PAS l\'identifiant + '}${v.pass === PASS ? 'mot de passe' : 'PAS le mot de passe'}${touches.length > before ? ' (touche)' : ''}`
        : v.login === LOGIN ? `identifiant seul, 1er écran${touches.length > before ? ' (touche ?!)' : ''}` : 'rien'
      if (process.env.E2E_CAPTURES) {
        const { data } = await send('Page.captureScreenshot', {}, tab)
        writeFileSync(join(process.env.E2E_CAPTURES, `${name}.png`), Buffer.from(data, 'base64'))
      }
    } catch (e) { r.note = e.message.slice(0, 60) }
    rows.push(r)
  }
} finally {
  H.close()
  console.log('\nsite        éléphants  menu  rempli')
  for (const r of rows) console.log(`${r.site.padEnd(12)}${String(r.badges).padEnd(11)}${(r.menu ? 'oui' : 'non').padEnd(6)}${r.rempli}${r.note ? `  ${r.note}` : ''}`)
  setTimeout(() => process.exit(0), 300)
}
