/**
 * The user's vault, server side: /api/coffre/*, behind the agenda's token AND a
 * session opened by passkey.
 *
 * The server never sees one of the user's secrets in clear. It keeps:
 * - the passkeys (public key) and the TOTP of the authenticator app;
 * - the vault key WRAPPED (by the PRF output of a passkey, by the backup key, by a
 *   device): it knows how to open no envelope;
 * - the elements, encrypted in the browser.
 *
 * Only the shares to the agents are decryptable by the server (agents.js), and it
 * is the user who sets them one by one.
 *
 * Who protects what:
 * - opening the vault: a passkey touch (user verification required: fingerprint,
 *   face or device code);
 * - adding a passkey, removing one, using the backup key: the authenticator app's
 *   code in addition;
 * - granting an access to an agent: a NEW passkey touch, even within a session.
 */
import express from 'express'
import QRCode from 'qrcode'
import {
  generateRegistrationOptions, verifyRegistrationResponse,
  generateAuthenticationOptions, verifyAuthenticationResponse
} from '@simplewebauthn/server'
import { cdb, reglage, noter } from './db.js'
import { sceller, ouvrir, aleatoire, empreinte, egal, totpValide, nouveauSecretTotp } from './crypto.js'
import { decider, revoquer, listeDemandes, telegram } from './agents.js'
import { hkdfSync } from 'node:crypto'

export const RP_ID = process.env.COFFRE_RP_ID || 'localhost'
/* The origins allowed to use the passkeys: COFFRE_ORIGIN, comma-separated, the
   first one being the public address (the links sent by Telegram point there).
   A passkey is bound to RP_ID forever. An origin whose host is not RP_ID works
   through WebAuthn Related Origin Requests: the RP_ID host serves
   /.well-known/webauthn listing it (index.js). That is how the app moves to a new
   domain without anyone losing their passkeys. */
export const ORIGINES = (process.env.COFFRE_ORIGIN || `https://${RP_ID}`).split(',').map(s => s.trim()).filter(Boolean)
export const ORIGINE = ORIGINES[0]
// The user name for the passkeys (PB_USER_NAME) and the display name of the vault.
const USER_NAME = process.env.PB_USER_NAME || 'user'
const RP_NAME = process.env.COFFRE_RP_NAME || `Coffre ${USER_NAME}`
const SESSION_MS = 15 * 60 * 1000
const COOKIE = 'coffre_session'

/* ---------------------------- in-memory state ---------------------------- */

/* Sessions and challenges live in memory: a restart of the service asks for a
   passkey touch again, nothing more. */
const sessions = new Map()      // token -> { expire, via }
const challenges = new Map()    // challenge -> { usage, expire }
const failures = new Map()      // key -> [timestamps] (failed TOTP and backup codes)

function cleanup () {
  const now = Date.now()
  for (const [k, v] of sessions) if (v.expire < now) sessions.delete(k)
  for (const [k, v] of challenges) if (v.expire < now) challenges.delete(k)
}

function setChallenge (usage, challenge) {
  cleanup()
  challenges.set(challenge, { usage, expire: Date.now() + 5 * 60 * 1000 })
}

/** Consumes the challenge: it only serves once, and only for its usage. */
const challengeChecker = usage => challenge => {
  const d = challenges.get(challenge)
  if (!d || d.usage !== usage || d.expire < Date.now()) return false
  challenges.delete(challenge)
  return true
}

/** Five failed codes in fifteen minutes close the door for a quarter of an hour. */
function isBlocked (cle) {
  const now = Date.now()
  const l = (failures.get(cle) || []).filter(t => now - t < 15 * 60 * 1000)
  failures.set(cle, l)
  return l.length >= 5
}
const recordFailure = cle => failures.set(cle, [...(failures.get(cle) || []), Date.now()])

function readCookie (req) {
  for (const part of (req.get('cookie') || '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0 && part.slice(0, i).trim() === COOKIE) return decodeURIComponent(part.slice(i + 1).trim())
  }
  return null
}

function openSession (res, via) {
  const token = aleatoire(32)
  sessions.set(token, { expire: Date.now() + SESSION_MS, via })
  const secure = ORIGINE.startsWith('https:') ? '; Secure' : ''
  res.append('set-cookie', `${COOKIE}=${token}; Path=/api/coffre; HttpOnly; SameSite=Strict${secure}`)
  return token
}

function sessionFor (req) {
  const j = readCookie(req)
  const s = j && sessions.get(j)
  if (!s || s.expire < Date.now()) return null
  s.expire = Date.now() + SESSION_MS    // sliding
  return s
}

function requireSession (req, res, next) {
  if (!sessionFor(req)) return res.status(401).json({ error: 'coffre verrouille' })
  next()
}

/* ------------------------------ passkeys ------------------------------ */

const initialise = () => !!reglage.lire('totp')
const readPasskeys = () => cdb.prepare('SELECT * FROM passkeys ORDER BY cree_le').all()
const passkey = id => cdb.prepare('SELECT * FROM passkeys WHERE id = ?').get(id)

function selPrf () {
  let s = reglage.lire('sel_prf')
  if (!s) { s = aleatoire(32); reglage.ecrire('sel_prf', s) }
  return s
}

function totpSecret () {
  const s = reglage.lire('totp')
  return s ? ouvrir(s).secret : null
}

function checkCode (req, code) {
  const cle = `totp:${req.ip}`
  if (isBlocked(cle)) return 'trop d\'essais, reessaie dans un quart d\'heure'
  if (!totpValide(totpSecret(), code)) { recordFailure(cle); return 'code de l\'appli faux' }
  return null
}

async function registrationOptions (usage) {
  const opts = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID: RP_ID,
    userName: USER_NAME,
    userDisplayName: USER_NAME,
    userID: new TextEncoder().encode(USER_NAME),
    attestationType: 'none',
    excludeCredentials: readPasskeys().map(p => ({ id: p.id, transports: JSON.parse(p.transports) })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    extensions: { prf: {} }
  })
  setChallenge(usage, opts.challenge)
  return opts
}

async function registerPasskey (reponse, usage, nom) {
  const v = await verifyRegistrationResponse({
    response: reponse,
    expectedChallenge: challengeChecker(usage),
    expectedOrigin: ORIGINES,
    expectedRPID: RP_ID,
    requireUserVerification: true
  })
  if (!v.verified) throw new Error('passkey refusee')
  const c = v.registrationInfo.credential
  cdb.prepare(`INSERT INTO passkeys (id, cle_pub, compteur, transports, nom, cree_le)
               VALUES (?, ?, ?, ?, ?, ?)`)
    .run(c.id, Buffer.from(c.publicKey), c.counter, JSON.stringify(c.transports || []),
      String(nom || '').slice(0, 60) || 'passkey', Date.now())
  return c.id
}

async function authenticationOptions (usage) {
  const opts = await generateAuthenticationOptions({
    rpID: RP_ID,
    userVerification: 'required',
    allowCredentials: readPasskeys().map(p => ({ id: p.id, transports: JSON.parse(p.transports) }))
  })
  setChallenge(usage, opts.challenge)
  // The PRF is requested browser-side (it needs bytes, not JSON): we give it the
  // common input to pass.
  return { ...opts, selPrf: selPrf() }
}

/** Verifies a passkey touch. Returns the recognized passkey. */
async function verifyTouch (reponse, usage) {
  const p = passkey(reponse?.id)
  if (!p) throw new Error('passkey inconnue de ce coffre')
  const v = await verifyAuthenticationResponse({
    response: reponse,
    expectedChallenge: challengeChecker(usage),
    expectedOrigin: ORIGINES,
    expectedRPID: RP_ID,
    requireUserVerification: true,
    credential: { id: p.id, publicKey: new Uint8Array(p.cle_pub), counter: p.compteur, transports: JSON.parse(p.transports) }
  })
  if (!v.verified) throw new Error('touche refusee')
  cdb.prepare('UPDATE passkeys SET compteur = ?, vu_le = ? WHERE id = ?')
    .run(v.authenticationInfo.newCounter, Date.now(), p.id)
  return p
}

/* ------------------------------ envelopes ------------------------------ */

const enveloppe = (type, ref) => cdb.prepare('SELECT type, ref, sel, iv, ct, part FROM enveloppes WHERE type = ? AND ref = ?').get(type, ref) || null
/* The vault exists as soon as an envelope exists: its key is born. The backup key is
   tracked separately, to set it again if its creation was interrupted. */
const coffreCree = () => !!cdb.prepare("SELECT 1 FROM enveloppes WHERE ct != ''").get()
const backupCreated = () => !!cdb.prepare("SELECT 1 FROM enveloppes WHERE type = 'secours'").get()

/* -------------------------------- routes -------------------------------- */

export const coffre = express.Router()

const w = fn => async (req, res) => {
  try { await fn(req, res) } catch (e) {
    console.error('coffre :', e.message)
    res.status(400).json({ error: String(e.message || e) })
  }
}

coffre.get('/etat', w((req, res) => {
  const s = sessionFor(req)
  res.json({
    initialise: initialise(),
    coffreCree: coffreCree(),
    session: !!s,
    rpId: RP_ID,
    sequestre: escrowDate(),
    delaiH: recoveryDelay() / 3600000,
    recuperation: recuperation(),
    ...(s ? {
      passkeys: readPasskeys().map(p => ({ id: p.id, nom: p.nom, cree_le: p.cree_le, vu_le: p.vu_le })),
      enAttente: cdb.prepare("SELECT COUNT(*) n FROM demandes WHERE etat = 'attente'").get().n
    } : {})
  })
}))

/* --- first setup: the authenticator app, then the passkey --- */

coffre.post('/init/debut', w(async (req, res) => {
  if (initialise()) throw new Error('le coffre est deja initialise')
  const secret = nouveauSecretTotp()
  reglage.ecrire('totp_attente', sceller({ secret }))
  const uri = `otpauth://totp/${encodeURIComponent(RP_NAME)}?secret=${secret}&issuer=${encodeURIComponent(RP_NAME)}`
  const qr = await QRCode.toString(uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' })
  res.json({ secret, uri, qr })
}))

/* The passkey options are requested at the moment of creating it, not with the QR:
   by the time one scans, a five-minute challenge would already have expired. */
coffre.post('/init/options', w(async (req, res) => {
  if (initialise()) throw new Error('le coffre est deja initialise')
  res.json(await registrationOptions('init'))
}))

coffre.post('/init/fin', w(async (req, res) => {
  if (initialise()) throw new Error('le coffre est deja initialise')
  const pending = reglage.lire('totp_attente')
  if (!pending) throw new Error('recommence la mise en route')
  const { secret } = ouvrir(pending)
  if (isBlocked(`init:${req.ip}`)) throw new Error('trop d\'essais, reessaie dans un quart d\'heure')
  if (!totpValide(secret, req.body?.code)) { recordFailure(`init:${req.ip}`); throw new Error('code de l\'appli faux') }
  await registerPasskey(req.body?.reponse, 'init', req.body?.nom)
  reglage.ecrire('totp', sceller({ secret }))
  cdb.prepare("DELETE FROM reglages WHERE cle = 'totp_attente'").run()
  noter('user', null, 'mise en route', 'passkey et appli d\'authentification')
  res.json({ ok: true })
}))

/* --- open the vault --- */

coffre.post('/connexion/options', w(async (req, res) => {
  if (!initialise()) throw new Error('coffre pas encore initialise')
  res.json(await authenticationOptions('connexion'))
}))

coffre.post('/connexion', w(async (req, res) => {
  const p = await verifyTouch(req.body?.reponse, 'connexion')
  openSession(res, `passkey:${p.id}`)
  // A passkey that answers proves the user has not lost them: a recovery in
  // progress no longer has a reason to exist, and it may be a thief.
  if (recuperation()) cancelRecovery('une passkey a ouvert le coffre')
  res.json({ ok: true, passkey: p.id, enveloppe: enveloppe('passkey', p.id), coffreCree: coffreCree(), secours: backupCreated() })
}))

/* The backup key (printed at creation) plus the app code: it is the door when no
   passkey answers. The browser sends a fingerprint drawn from the key, never the
   key itself. */
coffre.post('/secours', w((req, res) => {
  const cle = `secours:${req.ip}`
  if (isBlocked(cle)) throw new Error('trop d\'essais, reessaie dans un quart d\'heure')
  const attendu = reglage.lire('secours_auth')
  if (!attendu || !egal(empreinte(req.body?.auth || ''), attendu) || !totpValide(totpSecret(), req.body?.code)) {
    recordFailure(cle)
    noter('user', null, 'secours', 'essai rate', false)
    throw new Error('cle de secours ou code faux')
  }
  openSession(res, 'secours')
  noter('user', null, 'secours', 'coffre ouvert par la cle de secours')
  res.json({ ok: true, enveloppe: enveloppe('secours', 'secours') })
}))

coffre.post('/verrouiller', (req, res) => {
  const j = readCookie(req)
  if (j) sessions.delete(j)
  res.json({ ok: true })
})

/* ------------------------------ escrow ------------------------------ */

/*
 * The backup key kept ON THE SERVER, so the user has nothing to write down.
 *
 * It is sealed by the master key (~/.config/coffre/, never backed up), and only
 * comes out through a single, slow and loud door:
 *   1. the authenticator app code requests the recovery;
 *   2. COFFRE_DELAI_RECUP_H hours of waiting (24 by default), announced on Telegram
 *      at the start and at the end;
 *   3. the app code, again, returns the key and opens the vault.
 * Any passkey touch during the wait cancels the request: whoever still has a
 * passkey has lost nothing, and a phone thief (authenticator app without lock) is
 * stopped by the wait.
 *
 * What this changes: someone who holds the server (a shell is enough, debian has sudo)
 * can read the key. They could already serve a rigged page at the next unlock; now
 * they no longer even need to wait. That is the price of "nothing to keep", chosen
 * by the user on 27/11.
 */
const recoveryDelay = () => Number(process.env.COFFRE_DELAI_RECUP_H ?? 24) * 3600 * 1000

function escrowDate () {
  const v = reglage.lire('sequestre')
  if (!v) return null
  try { return ouvrir(v).le } catch { return null }
}

function recuperation () {
  const v = reglage.lire('recuperation')
  return v ? JSON.parse(v) : null
}

function cancelRecovery (reason) {
  cdb.prepare("DELETE FROM reglages WHERE cle = 'recuperation'").run()
  noter('user', null, 'recuperation annulee', reason)
  telegram(`🔐 Récupération du coffre annulée : ${reason}.`)
}

const parisDate = ts => new Date(ts).toLocaleString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' })

/** The authentication fingerprint of a backup key, computed like the browser. */
function authForKey (text) {
  const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = 0; let v = 0; const o = []
  for (const ch of String(text).toUpperCase().replace(/[^A-Z2-7]/g, '')) {
    v = (v << 5) | B32.indexOf(ch); bits += 5
    if (bits >= 8) { o.push((v >>> (bits - 8)) & 255); bits -= 8 }
  }
  if (o.length !== 20) throw new Error('cle de secours incomplete')
  return Buffer.from(hkdfSync('sha256', Buffer.from(o), Buffer.alloc(0), 'coffre-geoany/auth' /* fixed protocol label: changing it would make existing vaults unreadable */, 32)).toString('base64url')
}

coffre.post('/recuperation/demande', w(async (req, res) => {
  if (!reglage.lire('sequestre')) throw new Error('aucune cle de secours gardee sur le serveur')
  const err = checkCode(req, req.body?.code)
  if (err) throw new Error(err)
  let r = recuperation()
  if (!r) {
    r = { demande_le: Date.now(), pret_le: Date.now() + recoveryDelay() }
    reglage.ecrire('recuperation', JSON.stringify(r))
    noter('user', null, 'recuperation demandee', `prete ${parisDate(r.pret_le)}`)
    await telegram(`🔐 Quelqu'un a demandé à rouvrir ton coffre sans passkey (code de l'appli d'authentification donné).\n\nLe coffre s'ouvrira ${parisDate(r.pret_le)}.\n\nPas toi ? Ouvre le coffre avec ta passkey : la demande s'annule toute seule.\n${ORIGINE}/?coffre=coffre`)
  }
  res.json({ recuperation: r })
}))

coffre.post('/recuperation/annuler', w((req, res) => {
  if (recuperation()) cancelRecovery('annulée depuis l\'écran du coffre')
  res.json({ ok: true })
}))

coffre.post('/recuperation/fin', w((req, res) => {
  const r = recuperation()
  if (!r) throw new Error('aucune recuperation en cours')
  if (Date.now() < r.pret_le) throw new Error(`pas avant ${parisDate(r.pret_le)}`)
  const err = checkCode(req, req.body?.code)
  if (err) throw new Error(err)
  const { cle } = ouvrir(reglage.lire('sequestre'))
  cdb.prepare("DELETE FROM reglages WHERE cle = 'recuperation'").run()
  openSession(res, 'secours')
  noter('user', null, 'recuperation', 'coffre ouvert par la cle gardee sur le serveur')
  telegram('🔐 Ton coffre vient d\'être rouvert par la récupération. Ajoute une passkey dans Réglages.')
  res.json({ ok: true, cle, enveloppe: enveloppe('secours', 'secours') })
}))

/* --------------------- add a device from the phone --------------------- */

/*
 * A PC that does not have the phone's passkey (Brave does not sync Google Password
 * Manager, and a PC without Bluetooth cannot ask the phone): it requests to join
 * the vault.
 *   1. it creates an ECDH key pair (the private one does not leave its page) and
 *      places its request; it displays a code drawn from its public key;
 *   2. the phone, vault open, sees the same code, approves with a NEW passkey touch,
 *      and encrypts the vault key for that public key;
 *   3. the PC decrypts it, then creates its own passkey (Windows Hello).
 * The server only sees public keys and ciphertext. A request lives ten minutes.
 */
const JOIN_MS = 10 * 60 * 1000
const recentJoin = id => cdb.prepare('SELECT * FROM ajouts WHERE id = ? AND cree_le > ?').get(String(id), Date.now() - JOIN_MS)

function joinOfRequester (req) {
  const a = recentJoin(req.params.id)
  if (!a || !egal(empreinte(req.get('x-ajout') || ''), a.secret)) throw new Error('demande inconnue ou expiree, recommence')
  return a
}

coffre.post('/ajouts', w(async (req, res) => {
  if (!initialise()) throw new Error('coffre pas encore initialise')
  const pub = String(req.body?.pub || '')
  if (!/^[A-Za-z0-9_-]{80,100}$/.test(pub)) throw new Error('cle publique illisible')
  cdb.prepare('DELETE FROM ajouts WHERE cree_le < ?').run(Date.now() - JOIN_MS)
  if (cdb.prepare("SELECT COUNT(*) n FROM ajouts WHERE etat = 'attente'").get().n >= 3) throw new Error('trop de demandes en attente')
  const id = aleatoire(12)
  const secret = aleatoire(32)
  const code = empreinte(pub).replace(/[^A-Z2-9]/g, '').slice(0, 6).padEnd(6, 'X')
  const nom = String(req.body?.nom || 'Appareil').slice(0, 40)
  cdb.prepare('INSERT INTO ajouts (id, nom, pub, code, secret, cree_le) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, nom, pub, code, empreinte(secret), Date.now())
  noter('user', null, 'appareil demande', `${nom}, code ${code}`)
  telegram(`🔐 « ${nom} » demande à rejoindre ton coffre, code ${code.slice(0, 3)}-${code.slice(3)}.\n\nOuvre le coffre sur ton téléphone pour approuver :\n${ORIGINE}/?coffre=coffre`)
  res.json({ id, secret, code })
}))

/* The PC follows its request. Approved, it opens it a session (the phone has just
   touched its passkey for it) and returns the envelope encrypted for its key. */
coffre.get('/ajouts/:id', w((req, res) => {
  const a = joinOfRequester(req)
  if (a.etat === 'approuve' && !sessionFor(req)) openSession(res, `appareil:${a.id}`)
  res.json({ etat: a.etat, enveloppe: a.etat === 'approuve' ? JSON.parse(a.enveloppe) : undefined })
}))

coffre.post('/ajouts/:id/passkey-options', w(async (req, res) => {
  const a = joinOfRequester(req)
  if (a.etat !== 'approuve') throw new Error('pas encore approuvee')
  res.json(await registrationOptions(`ajout-app:${a.id}`))
}))

coffre.post('/ajouts/:id/passkey', w(async (req, res) => {
  const a = joinOfRequester(req)
  if (a.etat !== 'approuve') throw new Error('pas encore approuvee')
  const id = await registerPasskey(req.body?.reponse, `ajout-app:${a.id}`, a.nom)
  cdb.prepare("UPDATE ajouts SET etat = 'fini', enveloppe = NULL WHERE id = ?").run(a.id)
  noter('user', null, 'passkey ajoutee', `${a.nom}, approuvee depuis un autre appareil`)
  res.json({ ok: true, id })
}))

/* ------------------------- everything below: session ------------------------- */

const s = express.Router()
s.use(requireSession)
coffre.use(s)

/* The browser deposits an envelope: the vault key encrypted for a passkey, for the
   backup key (with its authentication fingerprint) or for a device (with the half
   the server keeps). */
s.put('/enveloppes', w((req, res) => {
  const { type, ref, sel, iv, ct, auth } = req.body || {}
  if (!['passkey', 'secours', 'appareil'].includes(type)) throw new Error('type d\'enveloppe inconnu')
  if (![sel, iv, ct].every(x => typeof x === 'string' && x.length < 400)) throw new Error('enveloppe illisible')
  if (type === 'passkey' && !passkey(ref)) throw new Error('passkey inconnue')
  if (type === 'secours') {
    if (backupCreated() && sessionFor(req).via !== 'secours' && !req.body?.remplacer) throw new Error('la cle de secours existe deja')
    if (typeof auth !== 'string' || auth.length < 20) throw new Error('empreinte de secours manquante')
    reglage.ecrire('secours_auth', empreinte(auth))
  }
  const refOk = type === 'secours' ? 'secours' : String(ref || '').slice(0, 100)
  if (type === 'appareil' && !enveloppe('appareil', refOk)?.part) throw new Error('appareil inconnu, demande sa moitie d\'abord')
  cdb.prepare(`INSERT INTO enveloppes (type, ref, sel, iv, ct, part, cree_le) VALUES (?, ?, ?, ?, ?, NULL, ?)
               ON CONFLICT(type, ref) DO UPDATE SET sel = excluded.sel, iv = excluded.iv, ct = excluded.ct,
               cree_le = excluded.cree_le`)
    .run(type, refOk, sel, iv, ct, Date.now())
  res.json({ ok: true })
}))

/* A device whose passkey cannot do PRF: the vault key is kept there encrypted by a
   device key (non-exportable), mixed with a half the server keeps and only returns
   after a passkey touch. The stolen phone without the passkey has only the half; the
   server alone, the other. */
s.post('/appareil/:id', w((req, res) => {
  const ref = String(req.params.id).slice(0, 100)
  const existing = enveloppe('appareil', ref)
  if (!existing) {
    cdb.prepare("INSERT INTO enveloppes (type, ref, sel, iv, ct, part, cree_le) VALUES ('appareil', ?, '', '', '', ?, ?)")
      .run(ref, aleatoire(32), Date.now())
    noter('user', null, 'appareil ajoute', ref.slice(0, 8))
  }
  res.json({ part: enveloppe('appareil', ref).part })
}))

/* The backup envelope, in session: a new passkey that does not yet have its envelope
   opens itself a first time with the backup key, without an extra code (the passkey
   touch has just been made). */
/* The browser entrusts the backup key to the escrow, right after creating it. It must
   be the key IN SERVICE: otherwise the recovery would return a dead key. */
s.put('/sequestre', w((req, res) => {
  const cle = String(req.body?.cle || '')
  const attendu = reglage.lire('secours_auth')
  if (!attendu || !egal(empreinte(authForKey(cle)), attendu)) throw new Error('ce n\'est pas la cle de secours en service')
  reglage.ecrire('sequestre', sceller({ cle, le: Date.now() }))
  noter('user', null, 'sequestre', 'cle de secours gardee sur le serveur')
  res.json({ ok: true })
}))

s.get('/enveloppe/secours', w((req, res) => res.json({ enveloppe: enveloppe('secours', 'secours') })))

s.get('/appareil/:id', w((req, res) => {
  res.json({ enveloppe: enveloppe('appareil', req.params.id) })
}))

s.delete('/appareil/:id', w((req, res) => {
  cdb.prepare("DELETE FROM enveloppes WHERE type = 'appareil' AND ref = ?").run(req.params.id)
  res.json({ ok: true })
}))

/* --- add or remove a passkey: app code required --- */

s.post('/passkeys/options', w(async (req, res) => {
  const err = checkCode(req, req.body?.code)
  if (err) throw new Error(err)
  res.json(await registrationOptions('ajout'))
}))

s.post('/passkeys', w(async (req, res) => {
  const id = await registerPasskey(req.body?.reponse, 'ajout', req.body?.nom)
  noter('user', null, 'passkey ajoutee', req.body?.nom || '')
  res.json({ ok: true, id })
}))

s.delete('/passkeys/:id', w((req, res) => {
  const err = checkCode(req, req.body?.code)
  if (err) throw new Error(err)
  if (readPasskeys().length <= 1) throw new Error('c\'est la derniere passkey, ajoute-en une autre avant')
  cdb.prepare('DELETE FROM passkeys WHERE id = ?').run(req.params.id)
  cdb.prepare("DELETE FROM enveloppes WHERE type = 'passkey' AND ref = ?").run(req.params.id)
  noter('user', null, 'passkey retiree', req.params.id.slice(0, 8))
  res.json({ ok: true })
}))

/* --- the elements, encrypted by the browser --- */

const isValidElement = e => e && typeof e.iv === 'string' && typeof e.ct === 'string' && e.iv.length < 64 && e.ct.length < 200000

s.get('/elements', w((req, res) => {
  res.json({ elements: cdb.prepare('SELECT id, iv, ct, modifie_le FROM elements ORDER BY id').all() })
}))

s.post('/elements', w((req, res) => {
  const lot = Array.isArray(req.body?.lot) ? req.body.lot : [req.body]
  if (!lot.length || !lot.every(isValidElement)) throw new Error('element illisible')
  const now = Date.now()
  const ins = cdb.prepare('INSERT INTO elements (iv, ct, cree_le, modifie_le) VALUES (?, ?, ?, ?)')
  const ids = cdb.transaction(() => lot.map(e => Number(ins.run(e.iv, e.ct, now, now).lastInsertRowid)))()
  if (lot.length > 1) noter('user', null, 'import', `${lot.length} elements`)
  res.json({ ok: true, ids })
}))

s.put('/elements/:id', w((req, res) => {
  if (!isValidElement(req.body)) throw new Error('element illisible')
  const r = cdb.prepare('UPDATE elements SET iv = ?, ct = ?, modifie_le = ? WHERE id = ?')
    .run(req.body.iv, req.body.ct, Date.now(), Number(req.params.id))
  if (!r.changes) throw new Error('element introuvable')
  res.json({ ok: true })
}))

s.delete('/elements/:id', w((req, res) => {
  const id = Number(req.params.id)
  const slugs = cdb.prepare('SELECT slug FROM partages WHERE element_id = ?').all(id).map(r => r.slug)
  cdb.prepare('DELETE FROM elements WHERE id = ?').run(id)
  for (const slug of slugs) noter('user', slug, 'partage retire', 'element supprime')
  res.json({ ok: true })
}))

/* --- what is entrusted to the agents --- */

const SLUG = /^[a-z0-9][a-z0-9-]{0,47}$/

function cleanHosts (hotes) {
  const l = (Array.isArray(hotes) ? hotes : String(hotes || '').split(/[\s,]+/))
    .map(h => String(h).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
    .filter(Boolean)
  for (const h of l) if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(h)) throw new Error(`hote invalide : ${h}`)
  return [...new Set(l)]
}

s.get('/partages', w((req, res) => {
  const l = cdb.prepare('SELECT slug, element_id, titre, mode, hotes, noms_champs, modifie_le FROM partages ORDER BY slug').all()
  res.json({ partages: l.map(p => ({ ...p, hotes: JSON.parse(p.hotes), noms_champs: JSON.parse(p.noms_champs) })) })
}))

s.put('/partages/:slug', w((req, res) => {
  const slug = req.params.slug
  if (!SLUG.test(slug)) throw new Error('nom pour les agents : minuscules, chiffres et tirets')
  const { element_id: elementId, titre, mode, hotes, champs, ancien } = req.body || {}
  if (!['libre', 'accord'].includes(mode)) throw new Error('mode : libre ou accord')
  const cleanFields = {}
  for (const [k, v] of Object.entries(champs || {})) {
    if (!/^[a-z][a-z0-9_]{0,23}$/.test(k)) throw new Error(`nom de champ invalide : ${k}`)
    if (typeof v === 'string' && v) cleanFields[k] = v
  }
  if (!Object.keys(cleanFields).length) throw new Error('rien a confier')
  const h = cleanHosts(hotes)
  const existing = cdb.prepare('SELECT element_id FROM partages WHERE slug = ?').get(slug)
  if (existing && existing.element_id !== Number(elementId)) throw new Error(`le nom ${slug} est deja pris par un autre element`)
  cdb.transaction(() => {
    // Renaming an element's share: the old name disappears, and its grants with it.
    if (ancien && ancien !== slug) {
      cdb.prepare('DELETE FROM partages WHERE slug = ? AND element_id = ?').run(ancien, Number(elementId))
      revoquer(ancien)
    }
    cdb.prepare(`INSERT INTO partages (slug, element_id, titre, mode, hotes, noms_champs, champs, modifie_le)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(slug) DO UPDATE SET titre = excluded.titre, mode = excluded.mode, hotes = excluded.hotes,
                 noms_champs = excluded.noms_champs, champs = excluded.champs, modifie_le = excluded.modifie_le`)
      .run(slug, Number(elementId) || null, String(titre || '').slice(0, 100), mode, JSON.stringify(h),
        JSON.stringify(Object.keys(cleanFields)), sceller(cleanFields), Date.now())
  })()
  noter('user', slug, existing ? 'partage modifie' : 'partage cree', `${mode}, ${h.join(' ') || 'aucun hote'}`)
  res.json({ ok: true, hotes: h })
}))

s.delete('/partages/:slug', w((req, res) => {
  cdb.prepare('DELETE FROM partages WHERE slug = ?').run(req.params.slug)
  revoquer(req.params.slug)
  noter('user', req.params.slug, 'partage retire')
  res.json({ ok: true })
}))

/* --- a device that wants to join: approving requires a NEW touch --- */

s.get('/ajouts', w((req, res) => {
  res.json({ ajouts: cdb.prepare("SELECT id, nom, code, pub, cree_le FROM ajouts WHERE etat = 'attente' AND cree_le > ? ORDER BY cree_le")
    .all(Date.now() - JOIN_MS) })
}))

s.post('/ajouts/:id/options', w(async (req, res) => {
  if (!recentJoin(req.params.id)) throw new Error('demande expiree')
  res.json(await authenticationOptions(`approuver:${req.params.id}`))
}))

s.post('/ajouts/:id/approuver', w(async (req, res) => {
  const a = recentJoin(req.params.id)
  if (!a || a.etat !== 'attente') throw new Error('demande expiree ou deja traitee')
  await verifyTouch(req.body?.reponse, `approuver:${a.id}`)
  const { eph, iv, ct } = req.body || {}
  if (![eph, iv, ct].every(x => typeof x === 'string' && x.length < 300)) throw new Error('enveloppe illisible')
  cdb.prepare("UPDATE ajouts SET etat = 'approuve', enveloppe = ? WHERE id = ?").run(JSON.stringify({ eph, iv, ct }), a.id)
  noter('user', null, 'appareil approuve', `${a.nom}, code ${a.code}`)
  res.json({ ok: true })
}))

s.post('/ajouts/:id/refuser', w((req, res) => {
  cdb.prepare("UPDATE ajouts SET etat = 'refuse' WHERE id = ? AND etat = 'attente'").run(req.params.id)
  noter('user', null, 'appareil refuse', req.params.id.slice(0, 6))
  res.json({ ok: true })
}))

/* --- agent requests: granting requires a NEW touch --- */

s.get('/demandes', w((req, res) => res.json({ demandes: listeDemandes() })))

s.post('/demandes/:id/options', w(async (req, res) => {
  res.json(await authenticationOptions(`accord:${Number(req.params.id)}`))
}))

s.post('/demandes/:id/accord', w(async (req, res) => {
  const id = Number(req.params.id)
  await verifyTouch(req.body?.reponse, `accord:${id}`)
  res.json(decider(id, true, req.body?.minutes))
}))

s.post('/demandes/:id/refus', w((req, res) => res.json(decider(Number(req.params.id), false))))

s.post('/acces/revoquer', w((req, res) => {
  revoquer(req.body?.slug || null)
  noter('user', req.body?.slug || null, 'acces revoques')
  res.json({ ok: true })
}))

s.get('/journal', w((req, res) => {
  res.json({ journal: cdb.prepare('SELECT ts, client, slug, geste, detail, ok FROM journal ORDER BY id DESC LIMIT 300').all() })
}))
