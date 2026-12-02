/**
 * The extension's background: the only part that talks to the vault for the
 * content script (which runs inside web pages and never sees the device token).
 *
 * The host a request is about is always read from the tab that sent it, never
 * taken from the page: a page only ever gets the accounts of its own site.
 */
import { config, api, cleanHost, motDePasse } from './commun.js'

chrome.runtime.onInstalled.addListener(({ reason }) => { if (reason === 'install') chrome.runtime.openOptionsPage() })
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage())

const icons = new Map()
const FRESH_MS = 3 * 60 * 1000      // a login sent more than three minutes ago is not offered anymore

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  handle(m, sender).then(r => reply({ ok: true, ...r }), e => reply({ ok: false, erreur: e.message, statut: e.status }))
  return true
})

const hostOfTab = tab => { try { return cleanHost(new URL(tab.url).hostname) } catch { return '' } }

async function handle (m, sender) {
  const tab = sender.tab
  const host = tab ? hostOfTab(tab) : ''
  switch (m.t) {
    case 'etat': {
      const c = await config()
      let serveurHote = ''
      try { serveurHote = new URL(c.serveur).host } catch {}
      return { connecte: !!c.jeton, serveurHote }
    }
    case 'comptes':
      return { hote: host, comptes: (await api(`/comptes?hote=${encodeURIComponent(host)}`)).comptes }
    case 'icone':
      return { url: await iconOf(m.hote) }
    case 'generer':
      return { mdp: motDePasse() }
    case 'remplir':
      await openWindow(tab, { action: 'remplir', compte: m.compte, hote: host, titre: m.titre, identifiant: m.identifiant })
      return {}
    case 'retenir':
      if (!m.mdp) return {}
      await chrome.storage.session.set({ [`att:${tab.id}`]: { hote: host, identifiant: String(m.identifiant || ''), mdp: String(m.mdp), le: Date.now() } })
      return {}
    case 'proposer':
      return { ouvert: await offer(tab) }
    default:
      throw new Error(`message inconnu : ${m.t}`)
  }
}

/**
 * The login kept for this tab, once its page says the login is over: if the vault
 * does not know it (or knows another password), the window offers to save it.
 * Taken out of storage before asking, so two pages of the tab never offer it twice.
 */
const offering = new Set()
async function offer (tab) {
  if (offering.has(tab.id)) return false
  offering.add(tab.id)
  try {
    const key = `att:${tab.id}`
    const att = (await chrome.storage.session.get(key))[key]
    if (!att) return false
    await chrome.storage.session.remove(key)
    if (Date.now() - att.le > FRESH_MS) return false
    const v = await api('/verifier', { method: 'POST', body: { hote: att.hote, identifiant: att.identifiant, mdp: att.mdp } })
    if (v.etat !== 'nouveau' && v.etat !== 'different') return false
    await openWindow(tab, { action: 'proposer', etat: v.etat, compte: v.compte, titre: v.titre, hote: att.hote, identifiant: att.identifiant, mdp: att.mdp })
    return true
  } finally { offering.delete(tab.id) }
}

/**
 * The extension's window, top left of the browser window, just under its
 * toolbar. Whatever must outlive a page change happens there: a passkey touch,
 * an offer to save. It sizes itself to what it shows and does the rest itself.
 */
async function openWindow (tab, demande) {
  const id = crypto.randomUUID()
  await chrome.storage.session.set({ [`req:${id}`]: { ...demande, tab: tab.id } })
  let place = {}
  try {
    const w = await chrome.windows.get(tab.windowId)
    place = { left: w.left + 12, top: w.top + 84 }
  } catch {}
  await chrome.windows.create({ url: chrome.runtime.getURL(`fenetre.html#${id}`), type: 'popup', width: 380, height: 250, focused: true, ...place })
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
