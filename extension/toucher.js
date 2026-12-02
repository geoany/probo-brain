/**
 * The passkey window: one touch for one password. It asks the vault for a
 * challenge, makes the touch itself, then hands the result straight to the tab
 * that asked (the background holds nothing while it waits) and closes.
 */
import { api, toucher, passkeyError } from './commun.js'

const id = location.hash.slice(1)
const $ = s => document.getElementById(s)
let d = null

async function start () {
  const key = `req:${id}`
  d = (await chrome.storage.session.get(key))[key]
  await chrome.storage.session.remove(key)
  if (!d) { fail(new Error('demande expirée, recommence depuis la page')); $('reessayer').hidden = true; return }
  $('quoi').textContent = d.action === 'maj' ? `Changer le mot de passe de ce compte sur ${d.hote} ?` : `Remplir ce compte sur ${d.hote} ?`
  $('titre').textContent = d.titre || d.hote
  $('ident').textContent = d.identifiant || ''
  $('fav').textContent = (d.titre || d.hote || '?').slice(0, 1).toUpperCase()
  chrome.runtime.sendMessage({ t: 'icone', hote: d.hote }).then(r => {
    if (r?.url) { $('fav').textContent = ''; const i = document.createElement('img'); i.src = r.url; i.alt = ''; $('fav').appendChild(i) }
  }).catch(() => {})
  if (d.action === 'maj') {
    const k = `maj:${d.maj}`
    d.nouveau = (await chrome.storage.session.get(k))[k]
    await chrome.storage.session.remove(k)
  }
  go()
}

async function go () {
  $('err').hidden = true; $('boutons').hidden = true; $('etat').hidden = false
  try {
    const o = await api('/options', { method: 'POST', body: { action: d.action, compte: d.compte, hote: d.hote } })
    const reponse = await toucher(o)
    if (d.action === 'remplir') {
      const r = await api('/remplir', { method: 'POST', body: { compte: d.compte, hote: d.hote, reponse } })
      await chrome.tabs.sendMessage(d.tab, { t: 'rempli', identifiant: r.identifiant, mdp: r.mdp })
    } else {
      if (!d.nouveau?.mdp) throw new Error('plus de mot de passe à enregistrer')
      await api('/maj', { method: 'POST', body: { compte: d.compte, hote: d.hote, mdp: d.nouveau.mdp, reponse } })
      await chrome.tabs.sendMessage(d.tab, { t: 'enregistre', texte: `Mot de passe de ${d.titre || d.hote} mis à jour.` })
    }
    window.close()
  } catch (e) { fail(e) }
}

function fail (e) {
  $('etat').hidden = true
  $('err').textContent = passkeyError(e)
  $('err').hidden = false
  $('boutons').hidden = false
}

$('reessayer').onclick = go
$('annuler').onclick = () => window.close()
start()
