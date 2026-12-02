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
const FRESH_MS = 3 * 60 * 1000      // a login typed more than three minutes ago is not offered anymore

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
      await openTouch(tab, { action: 'remplir', compte: m.compte, hote: host, titre: m.titre, identifiant: m.identifiant })
      return {}
    case 'retenir':
      if (!m.mdp) return {}
      await chrome.storage.session.set({ [`att:${tab.id}`]: { hote: host, identifiant: String(m.identifiant || ''), mdp: String(m.mdp), le: Date.now() } })
      return {}
    case 'aProposer': {
      const key = `att:${tab.id}`
      const att = (await chrome.storage.session.get(key))[key]
      if (!att || Date.now() - att.le > FRESH_MS) { await chrome.storage.session.remove(key); return { proposer: false } }
      const v = await api('/verifier', { method: 'POST', body: att })
      if (v.etat !== 'nouveau' && v.etat !== 'different') { await chrome.storage.session.remove(key); return { proposer: false } }
      return { proposer: true, etat: v.etat, compte: v.compte, titre: v.titre, hote: att.hote, identifiant: att.identifiant }
    }
    case 'enregistrer': {
      const key = `att:${tab.id}`
      const att = (await chrome.storage.session.get(key))[key]
      if (!att) throw new Error('plus rien à enregistrer')
      if (m.etat === 'nouveau') {
        await api('/comptes', { method: 'POST', body: att })
        await chrome.storage.session.remove(key)
        return { fait: true }
      }
      // Changing a password overwrites one: a touch, in the passkey window.
      const id = crypto.randomUUID()
      await chrome.storage.session.set({ [`maj:${id}`]: { compte: m.compte, hote: att.hote, mdp: att.mdp } })
      await chrome.storage.session.remove(key)
      await openTouch(tab, { action: 'maj', compte: m.compte, hote: att.hote, titre: m.titre, identifiant: att.identifiant, maj: id })
      return {}
    }
    case 'oublier':
      await chrome.storage.session.remove(`att:${tab.id}`)
      return {}
    default:
      throw new Error(`message inconnu : ${m.t}`)
  }
}

/** The small passkey window, centred on the browser window. It does the rest itself. */
async function openTouch (tab, demande) {
  const id = crypto.randomUUID()
  await chrome.storage.session.set({ [`req:${id}`]: { ...demande, tab: tab.id } })
  const width = 400; const height = 340
  let place = {}
  try {
    const w = await chrome.windows.get(tab.windowId)
    place = { left: Math.round(w.left + (w.width - width) / 2), top: Math.round(w.top + Math.max(60, (w.height - height) / 3)) }
  } catch {}
  await chrome.windows.create({ url: chrome.runtime.getURL(`toucher.html#${id}`), type: 'popup', width, height, focused: true, ...place })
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
