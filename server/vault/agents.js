/**
 * What the agents (a local Claude Code, any remote MCP client) can do with the secrets
 * the user has entrusted to them: USE them, never read them.
 *
 * Like `op run` at 1Password: the agent writes a reference
 * ({{coffre:ovh-api.mdp}}), the server replaces it at call time, and what comes
 * back to the agent has been through the mask. A value returned in clear to a model
 * would leave for the model provider, and would stay there in the logs.
 *
 * Three doors, a single access logic (`accesOuvert`):
 * - the MCP (mcp.js): list, request, call a site with coffre_http;
 * - the /coffre-agents/* route over HTTP, for the same thing;
 * - /coffre-agents/valeur, for the `coffre run` command: local only, local client
 *   only. The secret leaves in the command's environment, not in the conversation.
 *
 * Each entrusted secret carries its mode: `libre` (without asking, journaled) or
 * `accord` (a passkey touch from the user, for fifteen minutes by default).
 */
import express from 'express'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { cdb, noter } from './db.js'
import { ouvrir, egal } from './crypto.js'
import { routeMcp } from './mcp.js'

/* ------------------------------ configuration ------------------------------ */

function readEnv () {
  const out = {}
  try {
    for (const l of readFileSync(join(homedir(), '.env'), 'utf8').split('\n')) {
      const m = l.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
      if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
    }
  } catch {}
  return { ...out, ...process.env }
}

/** The clients: COFFRE_TOKEN_<NOM> in the environment or ~/.env. Re-read on every call. */
function clientDe (token) {
  if (!token) return null
  for (const [k, v] of Object.entries(readEnv())) {
    const m = k.match(/^COFFRE_TOKEN_([A-Z0-9_]+)$/)
    if (m && v && egal(v, token)) return m[1].toLowerCase()
  }
  return null
}

/** The clients that run ON the server and can receive a value for `coffre run`. */
const LOCAL_CLIENTS = () => (readEnv().COFFRE_CLIENTS_LOCAUX || 'claude').split(',').map(s => s.trim()).filter(Boolean)

// The public address: the first of COFFRE_ORIGIN (see human.js).
const ORIGIN = () => (process.env.COFFRE_ORIGIN || `https://${process.env.COFFRE_RP_ID || 'localhost'}`).split(',')[0].trim()
const USER_NAME = process.env.PB_USER_NAME || "l'utilisateur"
const DEFAULT_MINUTES = 15
const MAX_MINUTES = 12 * 60

/* --------------------------------- access --------------------------------- */

export const partage = slug => cdb.prepare('SELECT * FROM partages WHERE slug = ?').get(String(slug || ''))

function activeGrant (slug, client) {
  return cdb.prepare(`SELECT * FROM demandes WHERE slug = ? AND client = ? AND etat = 'accorde' AND expire_le > ?
                      ORDER BY expire_le DESC LIMIT 1`).get(slug, client, Date.now()) || null
}

export function accesOuvert (slug, client) {
  const p = partage(slug)
  if (!p) return { ok: false, raison: `aucun secret « ${slug} » confié aux agents` }
  if (p.mode === 'libre') return { ok: true, p }
  const a = activeGrant(slug, client)
  if (a) return { ok: true, p, jusqua: a.expire_le }
  return { ok: false, p, raison: `« ${slug} » demande l'accord de ${USER_NAME} : appelle coffre_demander d'abord` }
}

export function lister (client) {
  return cdb.prepare('SELECT slug, titre, mode, hotes, noms_champs FROM partages ORDER BY slug').all().map(p => {
    const a = p.mode === 'accord' ? activeGrant(p.slug, client) : null
    return {
      secret: p.slug,
      titre: p.titre,
      mode: p.mode,
      champs: JSON.parse(p.noms_champs),
      hotes_permis: JSON.parse(p.hotes),
      acces: p.mode === 'libre' ? 'ouvert' : a ? `accordé jusqu'à ${clockTime(a.expire_le)}` : 'à demander'
    }
  })
}

const clockTime = ts => new Date(ts).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' })

/** A message to the user on Telegram (health bot). False if nobody could be warned. */
export async function telegram (msg) {
  const env = readEnv()
  if (env.COFFRE_TG === 'off') return false     // the tests do not write to the user
  const bot = env.COFFRE_TG_BOT_TOKEN || env.HEALTH_TG_BOT_TOKEN
  const chat = env.COFFRE_TG_CHAT_ID || env.HEALTH_TG_CHAT_ID
  if (!bot || !chat) return false
  try {
    const r = await fetch(`https://api.telegram.org/bot${bot}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text: msg, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10000)
    })
    return r.ok
  } catch { return false }
}

function notify (d, p) {
  return telegram(`🔐 ${d.client} demande « ${p.titre || p.slug} » pour ${d.minutes} min` +
    (d.raison ? `\nPourquoi : ${d.raison}` : '') +
    `\n\nAccorder ou refuser : ${ORIGIN()}/?coffre=demandes`)
}

export async function demander (client, slug, raison, minutes) {
  const p = partage(slug)
  if (!p) return { etat: 'inconnu', message: `Aucun secret « ${slug} » n'est confié aux agents. coffre_lister donne ceux qui existent.` }
  if (p.mode === 'libre') return { etat: 'accorde', message: `« ${slug} » est en accès libre, pas besoin d'accord.` }
  const a = activeGrant(slug, client)
  if (a) return { etat: 'accorde', jusqua: clockTime(a.expire_le), message: `Accès déjà accordé jusqu'à ${clockTime(a.expire_le)}.` }
  const pending = cdb.prepare("SELECT * FROM demandes WHERE slug = ? AND client = ? AND etat = 'attente' AND cree_le > ?")
    .get(slug, client, Date.now() - 60 * 60 * 1000)
  if (pending) return { etat: 'attente', demande: pending.id, message: `Une demande attend déjà la réponse de ${USER_NAME}. Rappelle coffre_demander pour savoir où elle en est.` }
  const m = Math.min(MAX_MINUTES, Math.max(1, Number(minutes) || DEFAULT_MINUTES))
  const id = Number(cdb.prepare('INSERT INTO demandes (slug, client, raison, minutes, cree_le) VALUES (?, ?, ?, ?, ?)')
    .run(slug, client, String(raison || '').slice(0, 300), m, Date.now()).lastInsertRowid)
  const d = cdb.prepare('SELECT * FROM demandes WHERE id = ?').get(id)
  const notified = await notify(d, p)
  noter(client, slug, 'demande', `${m} min${raison ? ', ' + raison : ''}${notified ? '' : ' (Telegram injoignable)'}`)
  return {
    etat: 'attente',
    demande: id,
    message: notified
      ? `Demande envoyée à ${USER_NAME} sur Telegram, validée avec sa passkey ; rappelle coffre_demander pour savoir où elle en est.`
      : `Demande posée, mais Telegram n'a pas répondu : ${USER_NAME} la verra dans le coffre de l'application.`
  }
}

export function decider (id, granted, minutes) {
  const d = cdb.prepare('SELECT * FROM demandes WHERE id = ?').get(id)
  if (!d) throw new Error('demande introuvable')
  if (d.etat !== 'attente') throw new Error(`demande deja ${d.etat}`)
  const now = Date.now()
  if (granted) {
    const m = Math.min(MAX_MINUTES, Math.max(1, Number(minutes) || d.minutes))
    cdb.prepare("UPDATE demandes SET etat = 'accorde', minutes = ?, decide_le = ?, expire_le = ? WHERE id = ?")
      .run(m, now, now + m * 60000, id)
    noter('user', d.slug, 'accord', `${d.client}, ${m} min`)
  } else {
    cdb.prepare("UPDATE demandes SET etat = 'refuse', decide_le = ? WHERE id = ?").run(now, id)
    noter('user', d.slug, 'refus', d.client)
  }
  return { ok: true }
}

export function revoquer (slug) {
  const now = Date.now()
  const q = slug
    ? cdb.prepare("UPDATE demandes SET etat = 'expire', expire_le = ? WHERE slug = ? AND etat IN ('accorde', 'attente')").run(now, slug)
    : cdb.prepare("UPDATE demandes SET etat = 'expire', expire_le = ? WHERE etat IN ('accorde', 'attente')").run(now)
  return q.changes
}

export function listeDemandes () {
  const now = Date.now()
  cdb.prepare("UPDATE demandes SET etat = 'expire' WHERE etat = 'attente' AND cree_le < ?").run(now - 24 * 60 * 60 * 1000)
  return cdb.prepare(`SELECT d.*, p.titre FROM demandes d LEFT JOIN partages p ON p.slug = d.slug
                      ORDER BY (d.etat = 'attente') DESC, d.id DESC LIMIT 50`).all()
    .map(d => ({ ...d, actif: d.etat === 'accorde' && d.expire_le > now }))
}

/* ------------------------------ coffre_http ------------------------------ */

const REF = /\{\{coffre:([a-z0-9][a-z0-9-]{0,47})\.([a-z][a-z0-9_]{0,23})\}\}/g

function references (...texts) {
  const out = new Map()
  for (const t of texts) for (const m of String(t || '').matchAll(REF)) out.set(m[0], { slug: m[1], champ: m[2] })
  return out
}

const hostAllowed = (host, allowedList) => allowedList.some(h => host === h || host.endsWith('.' + h))

/** All the shapes under which a value can come back in a response. */
function shapes (v) {
  const s = String(v)
  const f = new Set([s, encodeURIComponent(s), Buffer.from(s).toString('base64'), JSON.stringify(s).slice(1, -1)])
  return [...f].filter(x => x.length >= 4).sort((a, b) => b.length - a.length)
}

export function masquer (msg, hiddenValues) {
  let t = String(msg ?? '')
  for (const v of hiddenValues) for (const f of shapes(v)) t = t.split(f).join('[coffre:masqué]')
  return t
}

export async function appelHttp (client, { methode = 'GET', url, en_tetes: headerMap = {}, corps } = {}) {
  const verb = String(methode).toUpperCase()
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(verb)) throw new Error('méthode refusée')
  const payloadText = corps == null ? null : typeof corps === 'string' ? corps : JSON.stringify(corps)
  const headerEntries = Object.fromEntries(Object.entries(headerMap || {}).map(([k, v]) => [String(k), String(v)]))
  const refs = references(url, payloadText, ...Object.values(headerEntries), ...Object.keys(headerEntries))
  if (!refs.size) throw new Error('aucune référence {{coffre:secret.champ}} dans la requête : coffre_http ne sert qu\'à ça')

  // The host is read BEFORE substitution, and a reference may not enter it:
  // otherwise the secret would choose itself where it goes.
  let target
  try { target = new URL(String(url).replace(REF, 'x')) } catch { throw new Error('URL illisible') }
  if (target.protocol !== 'https:') throw new Error('https seulement')
  const host = target.hostname.toLowerCase()
  if (String(url).split('/').slice(0, 3).join('/').match(REF)) throw new Error('une référence ne peut pas être dans le nom du site')

  const hiddenValues = []
  const replacements = new Map()
  const sharedSlugs = new Set()
  for (const [ref, { slug, champ }] of refs) {
    const a = accesOuvert(slug, client)
    if (!a.ok) { noter(client, slug, 'http', `refusé : ${a.raison}`, false); throw new Error(a.raison) }
    const hotes = JSON.parse(a.p.hotes)
    if (!hostAllowed(host, hotes)) {
      noter(client, slug, 'http', `refusé : ${host} hors des hôtes permis`, false)
      throw new Error(`« ${slug} » ne peut partir que vers ${hotes.join(', ') || '(aucun hôte permis, à régler par ${NOM})'}, pas vers ${host}`)
    }
    const champs = ouvrir(a.p.champs)
    if (!(champ in champs)) throw new Error(`« ${slug} » n'a pas de champ ${champ} (champs : ${Object.keys(champs).join(', ')})`)
    replacements.set(ref, champs[champ])
    hiddenValues.push(...Object.values(champs))
    sharedSlugs.add(slug)
  }
  const sub = t => { let s = String(t); for (const [r, v] of replacements) s = s.split(r).join(v); return s }

  let r
  try {
    r = await fetch(sub(url), {
      method: verb,
      headers: Object.fromEntries(Object.entries(headerEntries).map(([k, v]) => [sub(k), sub(v)])),
      body: payloadText == null || verb === 'GET' || verb === 'HEAD' ? undefined : sub(payloadText),
      redirect: 'manual',
      signal: AbortSignal.timeout(30000)
    })
  } catch (e) {
    for (const slug of sharedSlugs) noter(client, slug, 'http', `${verb} ${host} : échec réseau`, false)
    throw new Error(`échec réseau : ${masquer(e.cause?.message || e.message, hiddenValues)}`)
  }
  const raw = await r.text()
  const LIMIT = 200000
  for (const slug of sharedSlugs) noter(client, slug, 'http', `${verb} ${host}${target.pathname} -> ${r.status}`, r.ok)
  return {
    statut: r.status,
    en_tetes: masquer(JSON.stringify(Object.fromEntries(
      [...r.headers].filter(([k]) => !/^(set-cookie|authorization)$/i.test(k))
    )), hiddenValues),
    corps: masquer(raw.length > LIMIT ? raw.slice(0, LIMIT) + '\n[tronqué]' : raw, hiddenValues)
  }
}

/* -------------------------------- routes -------------------------------- */

export const agents = express.Router()

agents.use((req, res, next) => {
  const client = clientDe((req.get('authorization') || '').replace(/^Bearer\s+/i, ''))
  if (!client) return res.status(401).json({ error: 'jeton du coffre inconnu' })
  req.client = client
  next()
})

const w = fn => async (req, res) => {
  try { res.json(await fn(req, res)) } catch (e) { res.status(400).json({ error: String(e.message || e) }) }
}

agents.all('/mcp', (req, res) => routeMcp(req, res))
agents.get('/secrets', w(req => ({ secrets: lister(req.client) })))
agents.post('/demandes', w(req => demander(req.client, req.body?.secret, req.body?.raison, req.body?.minutes)))
agents.post('/http', w(req => appelHttp(req.client, req.body || {})))

/* The value itself, for `coffre run`. Three locks: a local client, a connection
   coming from the server itself (no Traefik, hence no X-Forwarded-For header, and an
   address of the machine), the access open on this secret. */
const HOST_ADDR = process.env.HOST || '127.0.0.1'
const LOCAL_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1', HOST_ADDR, `::ffff:${HOST_ADDR}`])

agents.post('/valeur', w(req => {
  const local = LOCAL_ADDRESSES.has(req.socket.remoteAddress) && !req.get('x-forwarded-for') && !req.get('x-real-ip')
  if (!local || !LOCAL_CLIENTS().includes(req.client)) {
    noter(req.client, req.body?.secret, 'valeur', 'refusé : hors du serveur', false)
    throw new Error('la valeur ne sort que vers une commande sur le serveur')
  }
  const { secret, champ } = req.body || {}
  const a = accesOuvert(secret, req.client)
  if (!a.ok) { noter(req.client, secret, 'valeur', `refusé : ${a.raison}`, false); throw new Error(a.raison) }
  const champs = ouvrir(a.p.champs)
  if (!(champ in champs)) throw new Error(`« ${secret} » n'a pas de champ ${champ} (champs : ${Object.keys(champs).join(', ')})`)
  // The command is journaled through the mask: it may contain the value itself.
  const commande = req.body?.commande ? ' : ' + masquer(String(req.body.commande).slice(0, 200), Object.values(champs)).slice(0, 120) : ''
  noter(req.client, secret, 'valeur', `coffre run, champ ${champ}${commande}`)
  return { valeur: champs[champ], masques: Object.values(champs) }
}))

export { clientDe }
