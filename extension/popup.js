/**
 * The extension's popup, under its button in the toolbar: the vault at hand.
 *
 * - The accounts of the site of the current tab first, with « Remplir »: the
 *   page's own panel then asks for the passkey touch and fills, as from the
 *   elephant in a field.
 * - Every account below, searched by name, login or site. Opened, an account
 *   offers its login to copy (not a secret: the menu shows it), its password to
 *   copy (a touch, made in the panel of the current page, or in a tab when the
 *   page has no panel: a new tab, the browser's own pages), its site to open.
 * - A password generator, the address of the full vault in Probo Brain, and the
 *   extension's connection.
 *
 * It never holds a password: the touch and the copy happen in the panel. The
 * popup closes as soon as the panel takes over, the passkey dialog needs the page.
 */
import { config, api, cleanHost, motDePasse } from './commun.js'

const $ = s => document.getElementById(s)
let all = []                 // every account: { id, titre, identifiant, site }
let here = new Set()         // ids of the accounts of the current tab's site
let tab = null               // the current tab
let host = ''                // its site, when it is a web page
let open = null              // the id of the opened account

const SVG = {
  remplir: '<path d="M4.5 12h10M11 8l4 4-4 4M19.5 5v14"/>',
  ident: '<circle cx="12" cy="9" r="3.5"/><path d="M5.5 19.5c1.2-3.2 3.6-4.8 6.5-4.8s5.3 1.6 6.5 4.8"/>',
  cle: '<circle cx="8.5" cy="15.5" r="3.5"/><path d="m11 13 8-8M16 8l2.5 2.5M14 10l2 2"/>',
  site: '<path d="M14 4.5h5.5V10M19.5 4.5 11 13M18 14v4.5a1 1 0 0 1-1 1H5.5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1H10"/>'
}
const icon = name => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: 15, height: 15, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v)
  s.innerHTML = SVG[name]
  return s
}
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e }
const siteHost = c => { try { return cleanHost(new URL(/^https?:\/\//.test(c.site) ? c.site : `https://${c.site}`).hostname) } catch { return '' } }

let toastTimer = null
function toast (text) {
  $('toast').textContent = text
  $('toast').classList.add('vu')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => $('toast').classList.remove('vu'), 2200)
}

function info (text, button) {
  $('coffre').hidden = true
  $('info').hidden = false
  $('infoTexte').textContent = text
  $('connecter').hidden = !button
  if (button) $('connecter').textContent = button
}

async function start () {
  const c = await config()
  if (!c.jeton) return info('Connecte l\'extension à ton coffre, une fois : l\'adresse de Probo Brain, le code de l\'appli d\'authentification, une touche de passkey.', 'Connecter l\'extension')
  $('pied').hidden = false
  $('appareil').textContent = c.nom || ''
  $('app').hidden = false
  ;[tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  try { if (/^https?:$/.test(new URL(tab?.url || '').protocol)) host = cleanHost(new URL(tab.url).hostname) } catch {}
  try {
    const [tous, ici] = await Promise.all([api('/tous'), host ? api(`/comptes?hote=${encodeURIComponent(host)}`) : { comptes: [] }])
    all = tous.comptes.sort((a, b) => a.titre.localeCompare(b.titre, 'fr', { sensitivity: 'base' }))
    // In the order the site's menu gives them: the site's own domain first.
    here = new Set(ici.comptes.map(x => x.id))
    all = [...ici.comptes.map(x => all.find(a => a.id === x.id)).filter(Boolean), ...all.filter(a => !here.has(a.id))]
  } catch (e) {
    if (e.status === 401) return info('Le coffre ne connaît plus cette extension (retirée dans Réglages ?). Reconnecte-la.', 'Reconnecter')
    return info(e.status === 409 ? 'Le coffre n\'est pas encore ouvert sur le serveur : ouvre-le une fois dans Probo Brain.' : `Coffre injoignable : ${e.message}`)
  }
  $('coffre').hidden = false
  document.body.classList.add('ouvert')
  draw()
  $('q').focus()
}

/* ------------------------------ the list ------------------------------ */

function matches (c, q) {
  if (!q) return true
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const text = `${c.titre} ${c.identifiant} ${siteHost(c)}`.toLowerCase()
  return words.every(w => text.includes(w))
}

function draw () {
  const q = $('q').value.trim()
  const list = $('liste')
  list.replaceChildren()
  const mine = all.filter(c => here.has(c.id) && matches(c, q))
  const rest = all.filter(c => !here.has(c.id) && matches(c, q))
  if (mine.length) {
    const s = el('div', 'sec'); s.append(el('span', null, `Sur ${host}`))
    list.append(s, ...mine.map(c => row(c, true)))
  }
  if (rest.length) {
    const s = el('div', 'sec'); s.append(el('span', null, mine.length || q ? 'Autres comptes' : 'Tous les comptes'), el('b', null, `· ${rest.length}`))
    list.append(s, ...rest.map(c => row(c, false)))
  }
  if (!mine.length && !rest.length) list.append(el('div', 'vide', q ? `Aucun compte pour « ${q} ».` : 'Le coffre est vide.'))
}

const icons = new Map()
function favicon (c) {
  const f = el('span', 'fav', (c.titre || '?').slice(0, 1).toUpperCase())
  const h = siteHost(c)
  if (!h) return f
  const put = url => { if (!url) return; f.textContent = ''; const i = el('img'); i.src = url; i.alt = ''; f.appendChild(i) }
  if (icons.has(h)) put(icons.get(h))
  else chrome.runtime.sendMessage({ t: 'icone', hote: h }).then(r => { icons.set(h, r?.url || null); put(r?.url) }).catch(() => {})
  return f
}

function row (c, onSite) {
  const box = el('div', `compte${open === c.id ? ' ouvert' : ''}`)
  box.setAttribute('role', 'listitem')
  const line = el('button', 'ligne'); line.type = 'button'
  line.dataset.id = c.id
  const tx = el('span', 'tx'); tx.append(el('b', null, c.titre), el('small', null, c.identifiant || siteHost(c) || 'sans identifiant'))
  line.append(favicon(c), tx)
  line.setAttribute('aria-expanded', String(open === c.id))
  line.onclick = () => { open = open === c.id ? null : c.id; draw(); focusRow(c.id) }
  const top = el('div', 'rangee'); top.append(line)
  if (onSite) {
    const b = el('button', 'remplir', 'Remplir'); b.type = 'button'
    b.title = `Remplir la page avec ce compte (une touche de passkey)`
    b.onclick = () => fill(c)
    top.append(b)
  }
  box.append(top)
  if (open === c.id) {
    const acts = el('div', 'actions')
    const act = (name, text, fn, title) => { const b = el('button', 'act'); b.type = 'button'; b.append(icon(name), el('span', null, text)); b.onclick = fn; if (title) b.title = title; return b }
    if (c.identifiant) acts.append(act('ident', 'Identifiant', () => copyLogin(c), `Copier ${c.identifiant}`))
    acts.append(act('cle', 'Mot de passe', () => copyPassword(c), 'Copier le mot de passe (une touche de passkey)'))
    if (siteHost(c)) acts.append(act('site', 'Ouvrir le site', () => openSite(c), c.site))
    box.append(acts)
  }
  return box
}

const rows = () => [...document.querySelectorAll('.ligne')]
const focusRow = id => rows().find(b => b.dataset.id === String(id))?.focus()

/* ------------------------------ the gestures ------------------------------ */

async function copyLogin (c) {
  await navigator.clipboard.writeText(c.identifiant)
  toast('Identifiant copié.')
}

function openSite (c) {
  chrome.tabs.create({ url: /^https?:\/\//.test(c.site) ? c.site : `https://${c.site}` })
  window.close()
}

/* « Remplir »: the page's content script finds its login form and opens its panel. */
async function fill (c) {
  const r = await chrome.tabs.sendMessage(tab.id, { t: 'remplir-compte', compte: { id: c.id, titre: c.titre, identifiant: c.identifiant } }).catch(() => null)
  if (r?.ok) return window.close()
  toast(r ? 'Pas de champ de connexion sur cette page.' : 'Recharge la page : l\'extension ne la voit pas encore.')
}

/* The password: a touch in the panel of the current page, else in a tab. */
async function copyPassword (c) {
  const id = crypto.randomUUID()
  await chrome.storage.session.set({ [`req:${id}`]: { action: 'copier', compte: c.id, titre: c.titre, identifiant: c.identifiant, hote: siteHost(c), depuis: 'popup', tab: tab?.id ?? null } })
  const shown = host && await chrome.tabs.sendMessage(tab.id, { t: 'ouvrir-panneau', id }).then(r => !!r?.ok, () => false)
  if (!shown) await chrome.tabs.create({ url: chrome.runtime.getURL(`panneau.html#${id}`), ...(tab ? { index: tab.index + 1, openerTabId: tab.id } : {}) })
  window.close()
}

let generated = ''
function generate () {
  generated = motDePasse()
  $('gen').textContent = generated
  $('gen').hidden = false
  $('appareil').hidden = true
  $('copierGen').hidden = false
  $('genTexte').textContent = 'Un autre'
}

/* ------------------------------ wiring ------------------------------ */

$('q').addEventListener('input', () => { open = null; draw() })
$('generer').onclick = generate
$('copierGen').onclick = async () => { await navigator.clipboard.writeText(generated); toast('Mot de passe généré copié.') }
$('reglages').onclick = () => { chrome.runtime.openOptionsPage(); window.close() }
$('connecter').onclick = () => { chrome.runtime.openOptionsPage(); window.close() }
$('app').onclick = async () => {
  const c = await config()
  chrome.tabs.create({ url: `${c.serveur}/?coffre=coffre` })
  window.close()
}
document.addEventListener('keydown', ev => {
  const list = rows()
  const i = list.indexOf(document.activeElement)
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
    ev.preventDefault()
    const next = ev.key === 'ArrowDown' ? (i < 0 ? 0 : Math.min(i + 1, list.length - 1)) : (i <= 0 ? -1 : i - 1)
    return next < 0 ? $('q').focus() : list[next]?.focus()
  }
  if (ev.key === 'Enter' && document.activeElement === $('q') && list.length) {
    // Enter in the search: the first account, filled if it is of this site, else opened.
    ev.preventDefault()
    const c = all.find(a => String(a.id) === list[0].dataset.id)
    if (c && here.has(c.id)) return fill(c)
    return list[0].click()
  }
  if (ev.key === 'Escape' && $('q').value) { ev.preventDefault(); $('q').value = ''; open = null; draw(); $('q').focus() }
})
start()
