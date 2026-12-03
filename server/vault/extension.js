/**
 * The browser extension (extension/ at the root of the repository), server side:
 * /coffre-ext/*, behind its own device token, never the app's.
 *
 * What it does, like a password manager's extension: on a login page, it offers
 * the accounts of that site and fills one; on a sign-up page, it generates a
 * password; after a login with an account the vault does not know, it offers to
 * save it.
 *
 * Who protects what:
 * - pairing an extension: a passkey touch AND the authenticator app's code, then
 *   a Telegram alert. The extension receives a device token (only its fingerprint
 *   is kept) and its origin (chrome-extension://<id>) is written down;
 * - listing the accounts of a site (name and login, never a password): the token;
 * - filling a password: a passkey touch EVERY time, made by the extension itself
 *   (Chrome lets an extension claim the RP ID of a site it has permissions on;
 *   the touch then carries the extension's origin, which must be the paired one),
 *   for that account, on a page of that account's domain. The touch is made in
 *   the extension's panel, a frame inside that page: it says so (crossOrigin, and
 *   the page as topOrigin), and that page must be of the site filled. The value
 *   goes out once;
 * - copying a password from the extension's popup: a touch too, any account;
 * - saving a new account: the token (it adds, it reads nothing);
 * - changing an existing account's password: a touch.
 *
 * The server opens and seals the accounts with its own copy of the vault key
 * (comptes.js). Every use is written to the journal, never a value.
 */
import express from 'express'
import { cdb, noter } from './db.js'
import { aleatoire, empreinte } from './crypto.js'
import { comptes, cleServeur, scellerCompte, sertA } from './comptes.js'
import { authenticationOptions, verifyTouch, checkCode, RP_ID } from './human.js'
import { telegram } from './agents.js'
import { icone, envoyerIcone, HOST } from './icones.js'
import { equivalent } from './domaines.js'

const EXTENSION_ORIGIN = /^chrome-extension:\/\/[a-p]{32}$/
const ACTIONS = ['remplir', 'maj', 'copier']

export const extension = express.Router()

const w = fn => async (req, res) => {
  try { await fn(req, res) } catch (e) {
    res.status(e.status || 400).json({ error: String(e.message || e) })
  }
}
const fail = (status, message) => Object.assign(new Error(message), { status })

/** What a touch says of where it was made (signed by the authenticator with the rest). */
function clientData (reponse) {
  try { return JSON.parse(Buffer.from(String(reponse?.response?.clientDataJSON || ''), 'base64url').toString('utf8')) || {} } catch { return {} }
}
const originOf = reponse => clientData(reponse).origin || ''

const cleanHost = h => String(h || '').trim().toLowerCase().replace(/^www\./, '')

/**
 * A touch of this extension, for this usage. Made in its panel inside a page, it
 * names that page (topOrigin): with `host`, the page must be of that site; a
 * touch made for github.com on another page is refused. Made in a page of the
 * extension itself (a tab, when a site forbids the panel the passkey), it names
 * none.
 */
async function touchOf (req, usage, host) {
  const r = req.body?.reponse
  const { crossOrigin, topOrigin } = clientData(r)
  if (crossOrigin && !topOrigin) throw fail(403, 'touche faite dans une page inconnue')
  if (topOrigin) {
    let page = null
    try { page = new URL(topOrigin) } catch {}
    if (!page || !/^https?:$/.test(page.protocol)) throw fail(403, 'touche faite dans une page inconnue')
    if (host && cleanHost(page.hostname) !== host) throw fail(403, `touche faite sur ${cleanHost(page.hostname)}, pas sur ${host}`)
  }
  return verifyTouch(r, usage, [req.ext.origine], topOrigin ? [topOrigin] : undefined)
}

/* ------------------------------ pairing ------------------------------ */

extension.post('/appairage/options', w(async (req, res) => {
  res.json({ ...await authenticationOptions('ext-appairage'), rpId: RP_ID })
}))

extension.post('/appairage', w(async (req, res) => {
  const { reponse, code } = req.body || {}
  const origine = originOf(reponse)
  if (!EXTENSION_ORIGIN.test(origine)) throw new Error('cette touche ne vient pas d\'une extension')
  const err = checkCode(req, code)
  if (err) throw new Error(err)
  await verifyTouch(reponse, 'ext-appairage', [origine])
  const nom = String(req.body?.nom || 'Extension').trim().slice(0, 40) || 'Extension'
  const id = aleatoire(9)
  const jeton = aleatoire(32)
  cdb.prepare('INSERT INTO extensions (id, nom, origine, jeton, cree_le) VALUES (?, ?, ?, ?, ?)')
    .run(id, nom, origine, empreinte(jeton), Date.now())
  noter('user', null, 'extension connectee', nom)
  telegram(`🔐 L'extension « ${nom} » est connectée à ton coffre. Pas toi ? Retire-la dans Réglages, section Coffre.`)
  res.json({ id, jeton, nom, rpId: RP_ID, coffre: !!cleServeur() })
}))

/* ------------------------------ the device token ------------------------------ */

extension.use((req, res, next) => {
  const token = (req.get('authorization') || '').replace(/^Bearer\s+/i, '')
  const ext = token && cdb.prepare('SELECT * FROM extensions WHERE jeton = ?').get(empreinte(token))
  if (!ext) return res.status(401).json({ error: 'extension inconnue : reconnecte-la' })
  cdb.prepare('UPDATE extensions SET vu_le = ? WHERE id = ?').run(Date.now(), ext.id)
  req.ext = ext
  req.client = `extension:${ext.nom}`
  next()
})

extension.get('/etat', w((req, res) => res.json({ nom: req.ext.nom, rpId: RP_ID, coffre: !!cleServeur() })))

/* A page of the account's own domain, or of an equivalent one (a Microsoft
   account on login.live.com): see domaines.js, which only this door reads. */
const servesOn = (c, host) => sertA(c, host) || (!!c.domaine && equivalent(c.domaine, host))

/** The accounts of a site, its own domain first: names and logins, never a password. */
function accountsFor (host) {
  const all = comptes().filter(c => servesOn(c, host))
  return [...all.filter(c => sertA(c, host)), ...all.filter(c => !sertA(c, host))]
}

function accountById (id) {
  const c = comptes().find(x => x.id === Number(id))
  if (!c) throw fail(404, 'compte introuvable')
  return c
}

function accountFor (id, host) {
  const c = accountById(id)
  if (!servesOn(c, host)) throw fail(403, `ce compte ne sert pas sur ${host}`)
  return c
}

extension.get('/comptes', w((req, res) => {
  const host = cleanHost(req.query.hote)
  if (!HOST.test(host)) return res.json({ comptes: [] })
  if (!cleServeur()) throw fail(409, 'le coffre n\'est pas encore ouvert sur le serveur : ouvre-le une fois dans l\'appli')
  res.json({ comptes: accountsFor(host).map(c => ({ id: c.id, titre: c.titre, identifiant: c.champs.identifiant || '', site: c.site })) })
}))

/** Every account, for the extension's popup: names, logins and sites, never a password. */
extension.get('/tous', w((req, res) => {
  if (!cleServeur()) throw fail(409, 'le coffre n\'est pas encore ouvert sur le serveur : ouvre-le une fois dans l\'appli')
  res.json({ comptes: comptes().map(c => ({ id: c.id, titre: c.titre, identifiant: c.champs.identifiant || '', site: c.site || '' })) })
}))

extension.get('/icone/:hote', w(async (req, res) => envoyerIcone(res, await icone(req.params.hote))))

/* ------------------------------ a touch for every password ------------------------------ */

extension.post('/options', w(async (req, res) => {
  const { action, compte, hote } = req.body || {}
  if (!ACTIONS.includes(action)) throw new Error('action inconnue')
  if (action === 'copier') accountById(compte)
  else accountFor(compte, cleanHost(hote))
  res.json({ ...await authenticationOptions(`ext:${req.ext.id}:${action}:${Number(compte)}`), rpId: RP_ID })
}))

extension.post('/remplir', w(async (req, res) => {
  const host = cleanHost(req.body?.hote)
  const c = accountFor(req.body?.compte, host)
  await touchOf(req, `ext:${req.ext.id}:remplir:${c.id}`, host)
  noter(req.client, c.slug, 'remplir', host)
  res.json({ identifiant: c.champs.identifiant || '', mdp: c.champs.mdp || '' })
}))

/* Copied from the popup, for a login outside the browser: any account, after a touch. */
extension.post('/copier', w(async (req, res) => {
  const c = accountById(req.body?.compte)
  await touchOf(req, `ext:${req.ext.id}:copier:${c.id}`)
  noter(req.client, c.slug, 'copier', '')
  res.json({ mdp: c.champs.mdp || '' })
}))

/* ------------------------------ saving ------------------------------ */

/** What the vault knows of this login on this site: nothing, the same password, another one. */
extension.post('/verifier', w((req, res) => {
  const host = cleanHost(req.body?.hote)
  const login = String(req.body?.identifiant || '').trim()
  const mdp = String(req.body?.mdp || '')
  if (!HOST.test(host) || !mdp) return res.json({ etat: 'rien' })
  const same = accountsFor(host).find(c => (c.champs.identifiant || '').trim().toLowerCase() === login.toLowerCase())
  if (!same) return res.json({ etat: 'nouveau' })
  res.json({ etat: same.champs.mdp === mdp ? 'identique' : 'different', compte: same.id, titre: same.titre })
}))

/* A new account adds and reads nothing: the token is enough. */
extension.post('/comptes', w((req, res) => {
  const host = cleanHost(req.body?.hote)
  if (!HOST.test(host)) throw new Error('site illisible')
  const identifiant = String(req.body?.identifiant || '').trim()
  const mdp = String(req.body?.mdp || '')
  if (!mdp) throw new Error('mot de passe vide')
  if (accountsFor(host).some(c => (c.champs.identifiant || '').trim().toLowerCase() === identifiant.toLowerCase())) {
    throw fail(409, 'ce compte existe déjà : change son mot de passe')
  }
  const titre = String(req.body?.titre || '').trim().slice(0, 100) || host
  const sealed = scellerCompte({ titre, site: `https://${host}`, identifiant, mdp })
  const now = Date.now()
  const id = Number(cdb.prepare('INSERT INTO elements (iv, ct, cree_le, modifie_le) VALUES (?, ?, ?, ?)').run(sealed.iv, sealed.ct, now, now).lastInsertRowid)
  noter(req.client, null, 'compte ajoute', `${titre}, ${host}`)
  res.json({ ok: true, id })
}))

/* Changing a password overwrites one: a touch. */
extension.post('/maj', w(async (req, res) => {
  const host = cleanHost(req.body?.hote)
  const c = accountFor(req.body?.compte, host)
  const mdp = String(req.body?.mdp || '')
  if (!mdp) throw new Error('mot de passe vide')
  await touchOf(req, `ext:${req.ext.id}:maj:${c.id}`, host)
  const sealed = scellerCompte({ titre: c.titre, site: c.site || `https://${host}`, identifiant: c.champs.identifiant || '', mdp })
  cdb.prepare('UPDATE elements SET iv = ?, ct = ?, modifie_le = ? WHERE id = ?').run(sealed.iv, sealed.ct, Date.now(), c.id)
  noter(req.client, c.slug, 'mot de passe change', host)
  res.json({ ok: true })
}))

