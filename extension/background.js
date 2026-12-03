/**
 * The extension's background: the only part that talks to the vault for the
 * content script (which runs inside web pages and never sees the device token).
 *
 * The host a request is about is always read from the tab that sent it, never
 * taken from the page: a page only ever gets the accounts of its own site.
 */
import { config, api, cleanHost, motDePasse } from './commun.js'

// The toolbar button opens the popup (popup.html, the manifest's default_popup).
chrome.runtime.onInstalled.addListener(({ reason }) => { if (reason === 'install') chrome.runtime.openOptionsPage() })

const icons = new Map()
const FRESH_MS = 3 * 60 * 1000      // a login sent more than three minutes ago is not offered anymore
const GENERATED_MS = 30 * 60 * 1000 // a generated password waits longer: a sign-up form takes time
const STEP_MS = 10 * 60 * 1000      // what the first step of a login in two leaves for the second

/* What this tab left in session storage (gone with the browser), if it is about this
   site and still fresh. */
async function kept (prefix, tab, host, ms) {
  const key = `${prefix}:${tab.id}`
  const v = (await chrome.storage.session.get(key))[key]
  return v && v.hote === host && Date.now() - v.le < ms ? v : null
}

/* A name for an account saved from this site, when the page does not say it:
   the domain's own label, « deezer » for account.deezer.com. */
function nameOf (host) {
  const parts = cleanHost(host).split('.')
  let label = parts.length >= 2 ? parts[parts.length - 2] : parts[0]
  if (parts.length >= 3 && /^(co|com|org|net|gouv|ac|asso)$/.test(label)) label = parts[parts.length - 3]
  return label ? label[0].toUpperCase() + label.slice(1) : host
}
const refusal = (host, login) => `refus:${host}|${String(login || '').trim().toLowerCase()}`

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  handle(m, sender).then(r => reply({ ok: true, ...r }), e => reply({ ok: false, erreur: e.message, statut: e.status }))
  return true
})

const hostOfTab = tab => { try { return cleanHost(new URL(tab.url).hostname) } catch { return '' } }

async function handle (m, sender) {
  const tab = sender.tab
  const host = tab ? hostOfTab(tab) : ''
  if (!tab && !['etat', 'icone', 'generer', 'refus', 'copier'].includes(m.t)) throw new Error('message sans onglet')
  switch (m.t) {
    case 'etat': {
      const c = await config()
      let serveurHote = ''
      try { serveurHote = new URL(c.serveur).host } catch {}
      return { connecte: !!c.jeton, serveurHote }
    }
    case 'comptes': {
      const choix = await kept('choix', tab, host, STEP_MS)
      return { hote: host, comptes: (await api(`/comptes?hote=${encodeURIComponent(host)}`)).comptes, choisi: choix?.compte ?? null }
    }
    case 'choisir':
      // The first step of a login in two: the account picked, for the password on
      // the next screen, and its login, for an offer at the end.
      await chrome.storage.session.set({
        [`choix:${tab.id}`]: { hote: host, compte: m.compte, le: Date.now() },
        [`ident:${tab.id}`]: { hote: host, identifiant: String(m.identifiant || ''), le: Date.now() }
      })
      return {}
    case 'identifiant':
      if (m.identifiant) await chrome.storage.session.set({ [`ident:${tab.id}`]: { hote: host, identifiant: String(m.identifiant), le: Date.now() } })
      return {}
    case 'icone':
      return { url: await iconOf(m.hote) }
    case 'generer':
      return { mdp: motDePasse() }
    case 'remplir':
      return { id: await request(tab, { action: 'remplir', compte: m.compte, hote: host, titre: m.titre, identifiant: m.identifiant, depuis: m.depuis || '' }) }
    case 'retenir': {
      if (!m.mdp) return {}
      const before = await kept('att', tab, host, GENERATED_MS)
      const ident = m.identifiant ? null : await kept('ident', tab, host, STEP_MS)
      await chrome.storage.session.set({
        [`att:${tab.id}`]: {
          hote: host,
          identifiant: String(m.identifiant || ident?.identifiant || ''),
          mdp: String(m.mdp),
          nom: String(m.nom || before?.nom || ''),
          // Generated here: sent or not, it is offered once the sign-up is over.
          genere: !!m.genere || (!!before?.genere && before.mdp === m.mdp),
          le: Date.now()
        }
      })
      return {}
    }
    case 'refus':
      // « Pas maintenant »: this login on this site is not offered again until the browser closes.
      await chrome.storage.session.set({ [refusal(cleanHost(m.hote), m.identifiant)]: Date.now() })
      return {}
    case 'proposer':
      return { id: await offer(tab) }
    case 'copier':
      // A password the panel got after a touch: only the extension's own pages copy.
      if (!sender.url?.startsWith(chrome.runtime.getURL(''))) throw new Error('copie refusée')
      await copy(String(m.texte || ''))
      return {}
    default:
      throw new Error(`message inconnu : ${m.t}`)
  }
}

/**
 * The login kept for this tab, once its page says the login is over: if the vault
 * does not know it (or knows another password), the panel offers to save it.
 * The offer then waits (offre:<tab>) until the panel answers it: a page that
 * changes before that shows it again on the next one, while it is fresh.
 */
const offering = new Set()
async function offer (tab) {
  if (offering.has(tab.id)) return null
  offering.add(tab.id)
  try {
    const waiting = `offre:${tab.id}`
    const o = (await chrome.storage.session.get(waiting))[waiting]
    if (o && Date.now() - o.le < (o.demande.genere ? GENERATED_MS : FRESH_MS)) return request(tab, o.demande)
    const key = `att:${tab.id}`
    const att = (await chrome.storage.session.get(key))[key]
    if (!att) return null
    await chrome.storage.session.remove(key)
    if (Date.now() - att.le > (att.genere ? GENERATED_MS : FRESH_MS)) return null
    const refused = refusal(att.hote, att.identifiant)
    if ((await chrome.storage.session.get(refused))[refused]) return null
    const v = await api('/verifier', { method: 'POST', body: { hote: att.hote, identifiant: att.identifiant, mdp: att.mdp } })
    if (v.etat !== 'nouveau' && v.etat !== 'different') return null
    const titre = v.etat === 'nouveau' ? (att.nom || nameOf(att.hote)) : v.titre
    const demande = { action: 'proposer', etat: v.etat, compte: v.compte, titre, hote: att.hote, identifiant: att.identifiant, mdp: att.mdp, genere: att.genere, offre: waiting }
    await chrome.storage.session.set({ [waiting]: { demande, le: Date.now() } })
    return request(tab, demande)
  } finally { offering.delete(tab.id) }
}

/**
 * What the panel is to do, left for it in session storage (the page that shows
 * the panel never sees it). Returns its id, the panel's address.
 */
async function request (tab, demande) {
  const id = crypto.randomUUID()
  await chrome.storage.session.set({ [`req:${id}`]: { ...demande, tab: tab.id } })
  return id
}

/* A copy to the clipboard without a focused page: an offscreen document does it
   (a service worker has no clipboard). */
async function copy (text) {
  const url = chrome.runtime.getURL('presse-papiers.html')
  const open = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url] })
  if (!open.length) await chrome.offscreen.createDocument({ url, reasons: ['CLIPBOARD'], justification: 'Copier un mot de passe demandé dans le popup.' })
  const r = await chrome.runtime.sendMessage({ t: 'presse-papiers', texte: text })
  if (!r?.ok) throw new Error('copie impossible')
}

async function iconOf (host) {
  host = cleanHost(host)
  if (icons.has(host)) return icons.get(host)
  let url = null
  try {
    const r = await api(`/icone/${encodeURIComponent(host)}`, { raw: true })
    if (r.ok) {
      const bytes = new Uint8Array(await r.arrayBuffer())
      let s = ''
      for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i])
      url = `data:${r.headers.get('content-type') || 'image/png'};base64,${btoa(s)}`
    }
  } catch {}
  icons.set(host, url)
  return url
}
