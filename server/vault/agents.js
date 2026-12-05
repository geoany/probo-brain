/**
 * What the agents (a local Claude Code, any remote MCP client) can do with the
 * accounts of the vault: USE them, never read them. Every account is open to every
 * agent: none is private, and nothing asks the user first.
 *
 * Like `op run` at 1Password: the agent writes a reference
 * ({{coffre:ovh.mdp}}), the server replaces it at call time, and what comes
 * back to the agent has been through the mask. A value returned in clear to a model
 * would leave for the model provider, and would stay there in the logs.
 *
 * Three doors:
 * - the MCP (mcp.js): list, call a site with coffre_http;
 * - the /coffre-agents/* route over HTTP, for the same thing;
 * - /coffre-agents/valeur, for the `coffre run` command: local only, local client
 *   only. The secret leaves in the command's environment, not in the conversation.
 *
 * An account's secrets only travel to the domain of its URL (subdomains included,
 * comptes.js `domaineDe`). Every use is written to the journal, never a value.
 */
import express from 'express'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { noter } from './db.js'
import { egal } from './crypto.js'
import { comptes, compte, cleServeur } from './comptes.js'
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

/** The clients: <prefix><NOM> in the environment or ~/.env (COFFRE_TOKEN_ for the
    vault, PB_MCP_TOKEN_ for server/mcp-http.js). Re-read on every call. */
function clientDe (token, prefix = 'COFFRE_TOKEN_') {
  if (!token) return null
  for (const [k, v] of Object.entries(readEnv())) {
    const m = k.match(new RegExp(`^${prefix}([A-Z0-9_]+)$`))
    if (m && v && egal(v, token)) return m[1].toLowerCase()
  }
  return null
}

/** The clients that run ON the server and can receive a value for `coffre run`. */
const LOCAL_CLIENTS = () => (readEnv().COFFRE_CLIENTS_LOCAUX || 'claude').split(',').map(s => s.trim()).filter(Boolean)


/* --------------------------------- access --------------------------------- */

const USER_NAME = process.env.PB_USER_NAME || "l'utilisateur"

/** What an agent sees of the vault: names, fields, domain. No value. */
export function lister () {
  return comptes().map(c => ({
    secret: c.slug,
    titre: c.titre,
    champs: Object.keys(c.champs),
    hotes_permis: c.domaine ? [c.domaine] : []
  }))
}

function usable (slug) {
  const c = compte(slug)
  if (!c) {
    const why = cleServeur()
      ? `aucun compte « ${slug} » dans le coffre : coffre_lister donne les noms`
      : `le coffre n'est pas encore ouvert sur le serveur : ${USER_NAME} doit l'ouvrir une fois dans l'appli`
    return { ok: false, raison: why }
  }
  return { ok: true, c }
}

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
    const a = usable(slug)
    if (!a.ok) { noter(client, slug, 'http', `refusé : ${a.raison}`, false); throw new Error(a.raison) }
    if (!a.c.domaine || !hostAllowed(host, [a.c.domaine])) {
      noter(client, slug, 'http', `refusé : ${host} hors de ${a.c.domaine || '(pas de site)'}`, false)
      throw new Error(a.c.domaine
        ? `« ${slug} » ne peut partir que vers ${a.c.domaine} (le site du compte), pas vers ${host}`
        : `« ${slug} » n'a pas de site dans le coffre : coffre_http ne sait pas où il a le droit d'aller`)
    }
    if (!(champ in a.c.champs)) throw new Error(`« ${slug} » n'a pas de champ ${champ} (champs : ${Object.keys(a.c.champs).join(', ') || 'aucun'})`)
    replacements.set(ref, a.c.champs[champ])
    hiddenValues.push(...Object.values(a.c.champs))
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
agents.get('/secrets', w(() => ({ secrets: lister() })))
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
  const a = usable(secret)
  if (!a.ok) { noter(req.client, secret, 'valeur', `refusé : ${a.raison}`, false); throw new Error(a.raison) }
  const champs = a.c.champs
  if (!(champ in champs)) throw new Error(`« ${secret} » n'a pas de champ ${champ} (champs : ${Object.keys(champs).join(', ') || 'aucun'})`)
  // The command is journaled through the mask: it may contain the value itself.
  const commande = req.body?.commande ? ' : ' + masquer(String(req.body.commande).slice(0, 200), Object.values(champs)).slice(0, 120) : ''
  noter(req.client, secret, 'valeur', `coffre run, champ ${champ}${commande}`)
  return { valeur: champs[champ], masques: Object.values(champs) }
}))

export { clientDe }
