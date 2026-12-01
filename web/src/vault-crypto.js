/**
 * The vault crypto, in the browser. Everything that touches a plaintext secret
 * of the user lives here, and nothing in this file sends plaintext to the server.
 *
 * - The vault key (32 random bytes) encrypts each item with AES-GCM.
 * - It only exists on the server WRAPPED:
 *   * by a passkey: the wrapping key comes out of the PRF extension (WebAuthn),
 *     computed by the passkey itself on each touch, never stored;
 *   * by the backup key, printed at creation;
 *   * by a device whose passkey does not do PRF: a key that is not
 *     exportable, in the device's IndexedDB, mixed with a half kept
 *     by the server.
 * - The passkey is not only for authenticating: it is what opens.
 */

const enc = new TextEncoder()
const dec = new TextDecoder()

export const b64u = buf => {
  const b = new Uint8Array(buf); let s = ''
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i])
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
export const deB64u = s => {
  const t = String(s).replace(/-/g, '+').replace(/_/g, '/')
  const bin = atob(t + '='.repeat((4 - t.length % 4) % 4))
  return Uint8Array.from(bin, c => c.charCodeAt(0))
}
const randomBytes = n => crypto.getRandomValues(new Uint8Array(n))

/* ------------------------------ WebAuthn + PRF ------------------------------ */

export const webauthnDispo = () => !!(window.PublicKeyCredential && navigator.credentials?.create)

/** Creates a passkey from the server's JSON options. Returns the response to verify. */
export async function creerPasskey (o) {
  const cred = await navigator.credentials.create({
    publicKey: {
      ...o,
      challenge: deB64u(o.challenge),
      user: { ...o.user, id: deB64u(o.user.id) },
      excludeCredentials: (o.excludeCredentials || []).map(c => ({ ...c, id: deB64u(c.id) })),
      extensions: { prf: {} }
    }
  })
  const r = cred.response
  return {
    id: cred.id,
    rawId: b64u(cred.rawId),
    type: cred.type,
    authenticatorAttachment: cred.authenticatorAttachment || undefined,
    // Extension results NEVER leave for the server: the PRF ones are the key itself.
    clientExtensionResults: {},
    response: {
      clientDataJSON: b64u(r.clientDataJSON),
      attestationObject: b64u(r.attestationObject),
      transports: r.getTransports ? r.getTransports() : []
    },
    prfActive: !!cred.getClientExtensionResults?.().prf?.enabled
  }
}

/** One passkey touch. Returns { reponse (for the server), prf (bytes or null, for us) }. */
export async function toucher (o) {
  const cred = await navigator.credentials.get({
    publicKey: {
      challenge: deB64u(o.challenge),
      rpId: o.rpId,
      timeout: o.timeout,
      userVerification: o.userVerification || 'required',
      allowCredentials: (o.allowCredentials || []).map(c => ({ ...c, id: deB64u(c.id) })),
      extensions: o.selPrf ? { prf: { eval: { first: deB64u(o.selPrf) } } } : undefined
    }
  })
  const r = cred.response
  const prf = cred.getClientExtensionResults?.().prf?.results?.first
  return {
    reponse: {
      id: cred.id,
      rawId: b64u(cred.rawId),
      type: cred.type,
      authenticatorAttachment: cred.authenticatorAttachment || undefined,
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64u(r.clientDataJSON),
        authenticatorData: b64u(r.authenticatorData),
        signature: b64u(r.signature),
        userHandle: r.userHandle ? b64u(r.userHandle) : undefined
      }
    },
    prf: prf ? new Uint8Array(prf) : null
  }
}

/* ------------------------------ envelopes ------------------------------ */

async function derivedKey (material, sel, info) {
  const base = await crypto.subtle.importKey('raw', material, 'HKDF', false, ['deriveKey', 'deriveBits'])
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: sel, info: enc.encode(info) },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}

async function encryptBytes (cle, octets) {
  const iv = randomBytes(12)
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, cle, octets)
  return { iv: b64u(iv), ct: b64u(ct) }
}
const decryptBytes = async (cle, { iv, ct }) =>
  new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: deB64u(iv) }, cle, deB64u(ct)))

/** The vault key: the bytes (to wrap it again) and the AES key (for the items). */
export async function cleCoffre (octets = randomBytes(32)) {
  const aes = await crypto.subtle.importKey('raw', octets, 'AES-GCM', false, ['encrypt', 'decrypt'])
  return { octets, aes }
}

export async function envelopperPrf (vk, prf) {
  const sel = randomBytes(16)
  return { sel: b64u(sel), ...await encryptBytes(await derivedKey(prf, sel, 'coffre-geoany/passkey'), vk.octets) }
}
export async function ouvrirPrf (env, prf) {
  return cleCoffre(await decryptBytes(await derivedKey(prf, deB64u(env.sel), 'coffre-geoany/passkey'), env))
}

/* The backup key: 20 bytes, written as 8 groups of 4 letters. */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
function base32 (b) {
  let bits = 0; let v = 0; let s = ''
  for (const x of b) { v = (v << 8) | x; bits += 8; while (bits >= 5) { s += B32[(v >>> (bits - 5)) & 31]; bits -= 5 } }
  if (bits) s += B32[(v << (5 - bits)) & 31]
  return s
}
function fromBase32 (s) {
  const c = String(s).toUpperCase().replace(/[^A-Z2-7]/g, '')
  let bits = 0; let v = 0; const o = []
  for (const ch of c) { v = (v << 5) | B32.indexOf(ch); bits += 5; if (bits >= 8) { o.push((v >>> (bits - 8)) & 255); bits -= 8 } }
  return new Uint8Array(o)
}

export const nouvelleCleSecours = () => base32(randomBytes(20)).match(/.{4}/g).join('-')
const backupBytes = text => {
  const o = fromBase32(text)
  if (o.length !== 20) throw new Error('cle de secours incomplete (32 lettres attendues)')
  return o
}

/** What the server keeps to recognise the backup key: a derivation, never the key. */
export async function authSecours (text) {
  const base = await crypto.subtle.importKey('raw', backupBytes(text), 'HKDF', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc.encode('coffre-geoany/auth') }, base, 256)
  return b64u(bits)
}
export async function envelopperSecours (vk, text) {
  const sel = randomBytes(16)
  return { sel: b64u(sel), ...await encryptBytes(await derivedKey(backupBytes(text), sel, 'coffre-geoany/secours'), vk.octets) }
}
export async function ouvrirSecours (env, text) {
  return cleCoffre(await decryptBytes(await derivedKey(backupBytes(text), deB64u(env.sel), 'coffre-geoany/secours'), env))
}

/* ------------------------- device without PRF (IndexedDB) ------------------------- */

function idb () {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('coffre', 1)
    r.onupgradeneeded = () => r.result.createObjectStore('appareil')
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
}
async function idbRead () {
  const db = await idb()
  return new Promise((resolve, reject) => {
    const q = db.transaction('appareil').objectStore('appareil').get('moi')
    q.onsuccess = () => resolve(q.result || null); q.onerror = () => reject(q.error)
  })
}
async function idbWrite (v) {
  const db = await idb()
  return new Promise((resolve, reject) => {
    const t = db.transaction('appareil', 'readwrite')
    v ? t.objectStore('appareil').put(v, 'moi') : t.objectStore('appareil').delete('moi')
    t.oncomplete = () => resolve(); t.onerror = () => reject(t.error)
  })
}

export async function appareilLocal () { try { return await idbRead() } catch { return null } }
export async function oublierAppareil () { try { await idbWrite(null) } catch {} }

const xor = (a, b) => a.map((x, i) => x ^ b[i])

/** Prepares this device: a local, non-exportable key that never leaves the browser. */
export async function nouvelAppareil () {
  const cle = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  const id = b64u(randomBytes(12))
  await idbWrite({ id, cle })
  return { id, cle }
}
export async function envelopperAppareil (vk, device, part) {
  return { sel: '-', ...await encryptBytes(device.cle, xor(vk.octets, deB64u(part))) }
}
export async function ouvrirAppareil (env, device) {
  return cleCoffre(xor(await decryptBytes(device.cle, env), deB64u(env.part)))
}

/* ------------------- adding a device from the phone ------------------- */

/* The asking PC: an ECDH pair whose private key does not leave the page. */
export async function paireAjout () {
  const k = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])
  return { prive: k.privateKey, pub: b64u(await crypto.subtle.exportKey('raw', k.publicKey)) }
}

/* The code to compare on both sides, computed LOCALLY on each side from
   the public key: a server slipping in its own key would change the code. */
export async function codeAjout (pub) {
  const h = b64u(await crypto.subtle.digest('SHA-256', enc.encode(pub)))
  return h.replace(/[^A-Z2-9]/g, '').slice(0, 6).padEnd(6, 'X')
}

async function exchangeKey (prive, pubB64) {
  const pub = await crypto.subtle.importKey('raw', deB64u(pubB64), { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, prive, 256)
  return derivedKey(new Uint8Array(bits), new Uint8Array(0), 'coffre-geoany/ajout')
}

/** Phone side: the vault key, encrypted for the PC's public key. */
export async function envelopperPourAppareil (vk, pubAppareil) {
  const eph = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  const cle = await exchangeKey(eph.privateKey, pubAppareil)
  return { eph: b64u(await crypto.subtle.exportKey('raw', eph.publicKey)), ...await encryptBytes(cle, vk.octets) }
}

/** PC side: the vault key sent by the phone. */
export async function ouvrirDepuisTelephone (env, prive) {
  return cleCoffre(await decryptBytes(await exchangeKey(prive, env.eph), env))
}

/* ------------------------------ items ------------------------------ */

export const scellerElement = async (vk, obj) => encryptBytes(vk.aes, enc.encode(JSON.stringify(obj)))
export const ouvrirElement = async (vk, e) => JSON.parse(dec.decode(await decryptBytes(vk.aes, e)))

/* ------------------------------ tools ------------------------------ */

/** The 6-digit code of an account that has a TOTP secret (or an otpauth:// URI). */
export async function codeTotp (secret, t = Date.now()) {
  let s = String(secret || '').trim(); let period = 30; let digits = 6
  if (s.startsWith('otpauth://')) {
    const u = new URL(s)
    s = u.searchParams.get('secret') || ''
    period = Number(u.searchParams.get('period')) || 30
    digits = Number(u.searchParams.get('digits')) || 6
  }
  const cle = fromBase32(s)
  if (!cle.length) return null
  const msg = new DataView(new ArrayBuffer(8))
  msg.setUint32(4, Math.floor(t / 1000 / period))
  const k = await crypto.subtle.importKey('raw', cle, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign'])
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', k, msg.buffer))
  const o = h[h.length - 1] & 15
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]
  return { code: String(n % 10 ** digits).padStart(digits, '0'), reste: period - Math.floor(t / 1000) % period }
}

export function motDePasse (n = 20) {
  const alphabet = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789-_.!@#%+='
  const out = []
  while (out.length < n) {
    const x = randomBytes(1)[0]
    if (x < Math.floor(256 / alphabet.length) * alphabet.length) out.push(alphabet[x % alphabet.length])
  }
  return out.join('')
}
