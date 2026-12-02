/**
 * The extension's window, top left of the browser window. Everything that must
 * outlive a page change happens here, never in the page:
 *
 * - a fill: one passkey touch for one account, then the values go straight to the
 *   tab that asked (the background holds nothing while it waits);
 * - an offer to save a login after a form was sent: a new account is saved without
 *   a touch, a changed password asks for one.
 *
 * It talks to the vault itself and needs the tab only to fill it. It sizes itself
 * to what it shows, and closes once done.
 */
import { api, toucher, passkeyError } from './commun.js'

const id = location.hash.slice(1)
const $ = s => document.getElementById(s)
let d = null
let busy = false

const STATES = ['etat', 'fait', 'err', 'question', 'boutons']
function show (...ids) {
  for (const k of STATES) $(k).hidden = !ids.includes(k)
  fit()
}

/* The window takes the height of what it shows: a touch, a question, an error. */
async function fit () {
  await new Promise(r => requestAnimationFrame(r))
  try {
    const w = await chrome.windows.getCurrent()
    const want = Math.ceil(document.querySelector('.page').getBoundingClientRect().height) + Math.max(0, outerHeight - innerHeight)
    if (Math.abs(want - w.height) > 2) await chrome.windows.update(w.id, { height: want })
  } catch {}
}

async function start () {
  const key = `req:${id}`
  d = (await chrome.storage.session.get(key))[key]
  await chrome.storage.session.remove(key)
  if (!d) {
    $('compte').hidden = true
    $('reessayer').hidden = true
    return fail(new Error('demande expirée, recommence depuis la page'))
  }
  $('titre').textContent = d.titre || d.hote
  $('ident').textContent = d.identifiant || 'sans identifiant'
  $('fav').textContent = (d.titre || d.hote || '?').slice(0, 1).toUpperCase()
  chrome.runtime.sendMessage({ t: 'icone', hote: d.hote }).then(r => {
    if (r?.url) { $('fav').textContent = ''; const i = document.createElement('img'); i.src = r.url; i.alt = ''; $('fav').appendChild(i) }
  }).catch(() => {})
  document.fonts?.ready.then(fit)

  if (d.action === 'remplir') {
    $('quoi').textContent = `Remplir ce compte sur ${d.hote} ?`
    return go()
  }
  const nouveau = d.etat === 'nouveau'
  $('quoi').textContent = nouveau ? `Enregistrer ce compte de ${d.hote} dans le coffre ?` : `Nouveau mot de passe pour ce compte. Mettre à jour le coffre ?`
  $('oui').textContent = nouveau ? 'Enregistrer' : 'Mettre à jour'
  $('compte').classList.add('arrive')
  show('question')
  $('oui').focus()
}

async function go () {
  if (busy) return
  busy = true
  try {
    if (d.action === 'remplir') {
      show('etat')
      const reponse = await toucher(await api('/options', { method: 'POST', body: { action: 'remplir', compte: d.compte, hote: d.hote } }))
      const r = await api('/remplir', { method: 'POST', body: { compte: d.compte, hote: d.hote, reponse } })
      const sent = await chrome.tabs.sendMessage(d.tab, { t: 'rempli', identifiant: r.identifiant, mdp: r.mdp }).catch(() => null)
      if (!sent?.rempli) throw new Error('La page a changé entre-temps : recommence depuis le champ de connexion.')
      return window.close()
    }
    if (d.etat === 'nouveau') {
      $('oui').disabled = true
      await api('/comptes', { method: 'POST', body: { hote: d.hote, identifiant: d.identifiant, mdp: d.mdp } })
      return done(`${d.hote} est dans le coffre.`)
    }
    show('etat')
    const reponse = await toucher(await api('/options', { method: 'POST', body: { action: 'maj', compte: d.compte, hote: d.hote } }))
    await api('/maj', { method: 'POST', body: { compte: d.compte, hote: d.hote, mdp: d.mdp, reponse } })
    done('Mot de passe mis à jour dans le coffre.')
  } catch (e) {
    fail(e)
  } finally {
    busy = false
    $('oui').disabled = false
  }
}

function done (texte) {
  $('faitTexte').textContent = texte
  show('fait')
  setTimeout(() => window.close(), 1400)
}

function fail (e) {
  $('err').textContent = passkeyError(e)
  show('err', 'boutons')
}

$('oui').onclick = go
$('reessayer').onclick = go
$('non').onclick = () => window.close()
$('annuler').onclick = () => window.close()
start()
