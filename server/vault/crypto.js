/**
 * The server-side crypto of the vault:
 * - the master key, which seals the server copy of the vault key, the escrowed
 *   backup key and the TOTP secret;
 * - the accounts, in the browser's own format (AES-GCM under the vault key), for
 *   the agents and the extension (comptes.js);
 * - the TOTP of the authenticator app (RFC 6238);
 * - the session tokens.
 *
 * The master key lives in ~/.config/coffre/cle-maitre (0600): outside the
 * workspace, outside ~/.env, outside any backup. If lost, the server copy of the
 * vault key is lost with it; the page hands it over again at the next opening.
 */
import { createCipheriv, createDecipheriv, randomBytes, createHmac, timingSafeEqual, createHash } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync, existsSync, chmodSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'

const MASTER_KEY_FILE = process.env.COFFRE_CLE_MAITRE || join(homedir(), '.config/coffre/cle-maitre')

let cachedMasterKey = null
function masterKey () {
  if (cachedMasterKey) return cachedMasterKey
  if (!existsSync(MASTER_KEY_FILE)) {
    mkdirSync(dirname(MASTER_KEY_FILE), { recursive: true, mode: 0o700 })
    writeFileSync(MASTER_KEY_FILE, randomBytes(32).toString('base64') + '\n', { mode: 0o600 })
  }
  chmodSync(MASTER_KEY_FILE, 0o600)
  const k = Buffer.from(readFileSync(MASTER_KEY_FILE, 'utf8').trim(), 'base64')
  if (k.length !== 32) throw new Error(`cle maitre invalide dans ${MASTER_KEY_FILE}`)
  cachedMasterKey = k
  return k
}

/** Encrypts a JSON object under the master key: "iv.tag.ct" in base64url. */
export function sceller (obj) {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', masterKey(), iv)
  const ct = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()])
  return [iv, c.getAuthTag(), ct].map(b => b.toString('base64url')).join('.')
}

export function ouvrir (sealed) {
  const [iv, tag, ct] = String(sealed).split('.').map(s => Buffer.from(s, 'base64url'))
  const d = createDecipheriv('aes-256-gcm', masterKey(), iv)
  d.setAuthTag(tag)
  return JSON.parse(Buffer.concat([d.update(ct), d.final()]).toString('utf8'))
}

/* The accounts, in the format of web/src/vault-crypto.js: { iv, ct } in base64url,
   the 16-byte GCM tag at the end of ct, no additional data. */
export function ouvrirAvec (key, { iv, ct }) {
  const raw = Buffer.from(String(ct), 'base64url')
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(String(iv), 'base64url'))
  d.setAuthTag(raw.subarray(raw.length - 16))
  return JSON.parse(Buffer.concat([d.update(raw.subarray(0, raw.length - 16)), d.final()]).toString('utf8'))
}

export function scellerAvec (key, obj) {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key, iv)
  const ct = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final(), c.getAuthTag()])
  return { iv: iv.toString('base64url'), ct: ct.toString('base64url') }
}

export const aleatoire = (n = 32) => randomBytes(n).toString('base64url')
export const empreinte = s => createHash('sha256').update(String(s)).digest('base64url')

export function egal (a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b))
  return x.length === y.length && timingSafeEqual(x, y)
}

/* ------------------------------ TOTP ------------------------------ */

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export function base32 (buf) {
  let bits = 0; let val = 0; let out = ''
  for (const b of buf) {
    val = (val << 8) | b; bits += 8
    while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5 }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31]
  return out
}

export function deBase32 (s) {
  const clean = String(s).toUpperCase().replace(/[^A-Z2-7]/g, '')
  let bits = 0; let val = 0; const out = []
  for (const ch of clean) {
    val = (val << 5) | B32.indexOf(ch); bits += 5
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8 }
  }
  return Buffer.from(out)
}

export function totp (secretB32, t = Date.now(), step = 30) {
  const counter = Math.floor(t / 1000 / step)
  const msg = Buffer.alloc(8)
  msg.writeBigUInt64BE(BigInt(counter))
  const h = createHmac('sha1', deBase32(secretB32)).update(msg).digest()
  const o = h[h.length - 1] & 15
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]
  return String(n % 1e6).padStart(6, '0')
}

/** True if the code is valid for the current window or its neighbours (+/- 30 s). */
export function totpValide (secretB32, code) {
  const c = String(code || '').replace(/\s/g, '')
  if (!/^\d{6}$/.test(c)) return false
  const now = Date.now()
  return [-1, 0, 1].some(d => egal(totp(secretB32, now + d * 30000), c))
}

export const nouveauSecretTotp = () => base32(randomBytes(20))
