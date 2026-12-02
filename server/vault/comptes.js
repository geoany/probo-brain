/**
 * The accounts of the vault, as the server sees them once it holds its copy of
 * the vault key.
 *
 * The browser encrypts every account with the vault key (web/src/vault-crypto.js)
 * and only ever sends ciphertext. The vault key itself is wrapped by the
 * passkeys, the backup key and the devices (human.js). On top of that, the server
 * keeps ONE more copy of it, sealed by the master key (setting `cle_serveur`): that
 * is what lets every agent use every account, and the browser extension fill a
 * login form, without the user being there.
 *
 * Why a copy rather than server-side encryption: the master key is never backed
 * up. If the server dies, coffre.db restored elsewhere still opens with a passkey,
 * and the page hands its key to the new server. The price, the same as the escrow
 * of the backup key: whoever has a root shell on the server reads every account.
 *
 * An account holds four things: `titre` (the name), `site` (the URL),
 * `identifiant`, `mdp`.
 */
import { cdb, reglage, noter } from './db.js'
import { sceller, ouvrir, ouvrirAvec, scellerAvec } from './crypto.js'

/* ------------------------------ the server copy ------------------------------ */

let cachedKey = null

/** The vault key as bytes, or null if the server has none (or cannot open it). */
export function cleServeur () {
  if (cachedKey) return cachedKey
  const v = reglage.lire('cle_serveur')
  if (!v) return null
  try {
    const k = Buffer.from(ouvrir(v).cle, 'base64url')
    if (k.length !== 32) return null
    cachedKey = k
    return k
  } catch { return null }
}

/** The page hands over the vault key it holds. Checked against an existing account
    when there is one: a wrong key would make every agent fail silently. */
export function poserCleServeur (b64) {
  const k = Buffer.from(String(b64 || ''), 'base64url')
  if (k.length !== 32) throw new Error('cle du coffre illisible')
  const one = cdb.prepare('SELECT iv, ct FROM elements ORDER BY id LIMIT 1').get()
  if (one) {
    try { ouvrirAvec(k, one) } catch { throw new Error('ce n\'est pas la cle de ce coffre') }
  }
  reglage.ecrire('cle_serveur', sceller({ cle: k.toString('base64url'), le: Date.now() }))
  cachedKey = k
  noter('user', null, 'cle serveur', 'copie de la cle du coffre posee sur le serveur')
}

/* ------------------------------ names and domains ------------------------------ */

export const slugOf = t => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 44)

export function hostOf (site) {
  const s = String(site || '').trim()
  if (!s) return ''
  try { return new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`).hostname.toLowerCase().replace(/^www\./, '') } catch { return '' }
}

/* The suffixes under which strangers own sites: an account on one of them is
   bound to its own subdomain, never to the whole suffix (a secret for
   moi.github.io must not leave for someone-else.github.io). Written by hand, short
   on purpose: an unknown two-part suffix only makes the domain narrower. */
const SHARED_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'com.au', 'net.au', 'org.au', 'co.nz', 'co.jp', 'co.za',
  'com.br', 'com.mx', 'com.tr', 'com.cn', 'co.in', 'gouv.fr', 'asso.fr', 'com.fr',
  'github.io', 'gitlab.io', 'pages.dev', 'workers.dev', 'vercel.app', 'netlify.app', 'herokuapp.com',
  'onrender.com', 'fly.dev', 'web.app', 'firebaseapp.com', 'appspot.com', 'blogspot.com', 'azurewebsites.net',
  'cloudfront.net', 'wixsite.com', 'webflow.io', 'myshopify.com', 'glitch.me', 'replit.app', 'ngrok.io', 'ngrok-free.app'
])

/** The domain an account's secrets may travel to (its subdomains included). */
export function domaineDe (site) {
  const h = hostOf(site)
  if (!h || /^[\d.]+$/.test(h) || h.includes(':') || !h.includes('.')) return h
  const parts = h.split('.')
  const two = parts.slice(-2).join('.')
  const n = SHARED_SUFFIXES.has(two) ? 3 : 2
  return parts.length <= n ? h : parts.slice(-n).join('.')
}

/* ---------------------------------- accounts ---------------------------------- */

const FIELDS = ['identifiant', 'mdp']

/**
 * Every readable account, with the name the agents use (`slug`, unique: a second
 * "OVH" becomes ovh-2, by order of creation) and its fields. Empty if the server
 * has no copy of the key yet.
 */
export function comptes () {
  const k = cleServeur()
  if (!k) return []
  const taken = new Set()
  const out = []
  for (const row of cdb.prepare('SELECT id, iv, ct, modifie_le FROM elements ORDER BY id').all()) {
    let e
    try { e = ouvrirAvec(k, row) } catch { continue }
    const titre = String(e.titre || '').trim() || hostOf(e.site)
    const base = slugOf(titre) || `compte-${row.id}`
    let slug = base
    for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`
    taken.add(slug)
    out.push({
      id: row.id,
      slug,
      titre,
      site: String(e.site || ''),
      hote: hostOf(e.site),
      domaine: domaineDe(e.site),
      champs: Object.fromEntries(FIELDS.filter(f => e[f]).map(f => [f, String(e[f])])),
      modifie_le: row.modifie_le
    })
  }
  return out
}

/** True if this account's secrets may be used on this host (its domain, subdomains included). */
export const sertA = (c, host) => !!c.domaine && (host === c.domaine || String(host).endsWith('.' + c.domaine))

export const compte = slug => comptes().find(c => c.slug === String(slug || '')) || null

/** Encrypts an account like the browser does, for writes that come from the server side. */
export function scellerCompte ({ titre, site, identifiant, mdp }) {
  const k = cleServeur()
  if (!k) throw new Error('le serveur n\'a pas encore la cle du coffre : ouvre le coffre une fois dans l\'appli')
  return scellerAvec(k, {
    titre: String(titre || ''), site: String(site || ''), identifiant: String(identifiant || ''), mdp: String(mdp || '')
  })
}
