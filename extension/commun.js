/**
 * What the extension's pages and its background share: the connection to the
 * vault, the passkey touch, the password generator.
 *
 * The device token lives in chrome.storage.local, which only the extension's own
 * pages and background can read (never a web page, never the content script).
 */

export const config = () => chrome.storage.local.get(['serveur', 'jeton', 'nom', 'rpId'])

export const cleanHost = h => String(h || '').trim().toLowerCase().replace(/^www\./, '')

/** A call to the vault's door for extensions, with the device token. */
export async function api (path, { method = 'GET', body, raw = false } = {}) {
  const c = await config()
  if (!c.serveur || !c.jeton) throw new Error('extension pas connectée')
  // Never from the browser cache: a cached redirect would replay without asking.
  const init = {
    method,
    cache: 'no-store',
    headers: { authorization: `Bearer ${c.jeton}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  }
  let r = await fetch(`${c.serveur}/coffre-ext${path}`, init)
  // An address that redirects to another host (a short domain) loses the token on
  // the way: the browser drops Authorization. Keep the final address and ask again.
  if (r.redirected) {
    const final = new URL(r.url).origin
    if (final !== c.serveur) {
      await chrome.storage.local.set({ serveur: final })
      r = await fetch(`${final}/coffre-ext${path}`, init)
    }
  }
  if (raw) return r
  const j = await r.json().catch(() => ({}))
  if (!r.ok) { const e = new Error(j.error || r.statusText); e.status = r.status; throw e }
  return j
}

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

/**
 * One passkey touch, made by the extension itself: Chrome lets an extension claim
 * the RP ID of a site it has permissions on. The touch carries the extension's
 * origin, which the server checks against the paired one.
 */
export async function toucher (o) {
  const cred = await navigator.credentials.get({
    publicKey: {
      challenge: deB64u(o.challenge),
      rpId: o.rpId,
      timeout: o.timeout,
      userVerification: 'required',
      allowCredentials: (o.allowCredentials || []).map(c => ({ ...c, id: deB64u(c.id) }))
    }
  })
  const r = cred.response
  return {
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
  }
}

export const passkeyError = e => e?.name === 'NotAllowedError' ? 'Passkey annulée ou trop lente.' : e?.name === 'SecurityError' ? 'Ce navigateur refuse la passkey du coffre à une extension.' : (e?.message || String(e))

/** The same rule as the app's generator (web/src/vault-crypto.js): 20 characters, no ambiguous ones. */
export function motDePasse (n = 20) {
  const alphabet = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789-_.!@#%+='
  const out = []
  while (out.length < n) {
    const x = crypto.getRandomValues(new Uint8Array(1))[0]
    if (x < Math.floor(256 / alphabet.length) * alphabet.length) out.push(alphabet[x % alphabet.length])
  }
  return out.join('')
}
