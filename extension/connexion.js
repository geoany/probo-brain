/**
 * Connecting the extension to the vault, once: the vault's address, the
 * authenticator app's code, then a passkey touch made by the extension itself.
 * The vault answers with a device token, kept in chrome.storage.local.
 */
import { config, api, toucher, passkeyError } from './commun.js'

const $ = s => document.getElementById(s)

async function draw () {
  const c = await config()
  $('connecte').hidden = !c.jeton
  $('form').hidden = !!c.jeton
  if (!c.jeton) {
    $('serveur').value = c.serveur || ''
    $('nom').value = c.nom || (/Windows/i.test(navigator.userAgent) ? 'Brave sur PC' : 'Navigateur')
    return
  }
  $('statut').textContent = `Connectée à ${new URL(c.serveur).host} sous « ${c.nom} ».`
  try {
    const e = await api('/etat')
    $('avert').hidden = e.coffre
    $('avert').textContent = 'Le serveur n\'a pas encore la clé du coffre : ouvre le coffre une fois dans Probo Brain.'
  } catch (e) {
    $('avert').hidden = false
    $('avert').textContent = e.status === 401 ? 'Le coffre ne connaît plus cette extension (retirée dans Réglages ?). Déconnecte-la puis reconnecte-la.' : `Coffre injoignable : ${e.message}`
  }
}

$('form').onsubmit = async ev => {
  ev.preventDefault()
  $('err').hidden = true; $('go').disabled = true
  try {
    const serveur = $('serveur').value.trim().replace(/\/+$/, '')
    if (!/^https?:\/\/[^/]+$/.test(serveur)) throw new Error('adresse illisible : l\'adresse de ton Probo Brain, ex. https://probo-brain.exemple.fr')
    // The address kept is the one the vault really answers on, after any redirect.
    let final = serveur
    const post = async (path, body) => {
      const r = await fetch(`${final}/coffre-ext${path}`, { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) })
      if (r.redirected) final = new URL(r.url).origin
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j.error || r.statusText)
      return j
    }
    const o = await post('/appairage/options')
    const reponse = await toucher(o)
    const r = await post('/appairage', { reponse, code: $('code').value.replace(/\D/g, ''), nom: $('nom').value.trim() })
    await chrome.storage.local.set({ serveur: final, jeton: r.jeton, nom: r.nom, rpId: r.rpId })
    draw()
  } catch (e) {
    // Windows offering nothing ends the same way as a cancel: the likely cause is a PC without its own passkey.
    $('err').textContent = e?.name === 'NotAllowedError' ? 'Aucune passkey touchée. Si Windows ne proposait rien, ce PC n\'a pas encore la sienne : voir plus haut.' : passkeyError(e)
    $('err').hidden = false
  } finally { $('go').disabled = false }
}

$('deconnecter').onclick = async () => {
  await chrome.storage.local.remove(['jeton', 'nom', 'rpId'])
  draw()
}

draw()
