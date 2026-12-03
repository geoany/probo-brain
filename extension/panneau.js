/**
 * The extension's panel: a page of the extension that content.js shows in a
 * frame, top right of the page, where the extension's button sits. It does what
 * needs the person, never in the page itself:
 *
 * - a fill: one passkey touch for one account, then the values go straight to the
 *   content script of the tab that asked (the background holds nothing meanwhile);
 * - an offer to save a login after a form was sent: a new account is saved without
 *   a touch, a changed password asks for one;
 * - a copy asked in the popup: one touch, then the password goes to the clipboard.
 *
 * The browser opens its passkey dialog over the whole tab, the panel's frame
 * being part of it. A site may forbid passkeys to the frames of its pages
 * (Permissions-Policy): the panel then moves to a tab of its own, the same page
 * framed in the middle, which goes back to the site's tab once done.
 *
 * What to do is left by the background in session storage under the id in the
 * address; the page that shows the frame never sees it.
 */
import { api, toucher, passkeyError } from './commun.js'

const id = location.hash.slice(1)
const inPage = window.top !== window
const $ = s => document.getElementById(s)
let d = null
let busy = false

if (!inPage) document.documentElement.classList.add('onglet')

/* The content script of the tab that asked: it fills, sizes and closes the frame. */
const toPage = m => d?.tab != null ? chrome.tabs.sendMessage(d.tab, { ...m, panneau: id }).catch(() => null) : Promise.resolve(null)

const STATES = ['etat', 'fait', 'err', 'question', 'boutons']
function show (...ids) {
  for (const k of STATES) $(k).hidden = !ids.includes(k)
  fit()
}

/* In a page, the frame takes the height of what the panel shows. Not after an
   animation frame: the browser gives none to a frame still hidden, and the frame
   shows only once it has its height. */
async function fit () {
  if (!inPage) return
  await new Promise(r => setTimeout(r, 0))
  toPage({ t: 'panneau', h: $('page').getBoundingClientRect().height + 2 })
}

async function close () {
  if (inPage) return toPage({ t: 'panneau', fermer: true })
  // A tab of its own: back to the site's tab, then gone.
  if (d?.tab != null) await chrome.tabs.update(d.tab, { active: true }).catch(() => {})
  const me = await chrome.tabs.getCurrent().catch(() => null)
  if (me) chrome.tabs.remove(me.id)
  else window.close()
}

async function start () {
  const key = `req:${id}`
  d = (await chrome.storage.session.get(key))[key]
  await chrome.storage.session.remove(key)
  if (!d) {
    $('compte').hidden = true
    $('reessayer').hidden = true
    return fail(new Error('Demande expirée : recommence depuis la page.'))
  }
  $('titre').textContent = d.titre || d.hote
  $('ident').textContent = d.identifiant || 'sans identifiant'
  $('fav').textContent = (d.titre || d.hote || '?').slice(0, 1).toUpperCase()
  if (d.hote) {
    chrome.runtime.sendMessage({ t: 'icone', hote: d.hote }).then(r => {
      if (r?.url) { $('fav').textContent = ''; const i = document.createElement('img'); i.src = r.url; i.alt = ''; $('fav').appendChild(i) }
    }).catch(() => {})
  }
  document.fonts?.ready.then(fit)

  if (d.action === 'remplir' || d.action === 'copier') {
    // A no-break space before : and ?, so the sign never starts a line alone.
    $('quoi').textContent = d.action === 'remplir' ? `Pour remplir ce compte sur ${d.hote} :` : 'Pour copier le mot de passe de ce compte :'
    // Asked from the popup: the popup closes first, and the page must have the
    // focus back before the browser lets the panel ask for a passkey.
    if (inPage && d.depuis === 'popup') await new Promise(r => setTimeout(r, 300))
    return go()
  }
  const nouveau = d.etat === 'nouveau'
  $('quoi').textContent = nouveau ? `Enregistrer ce compte de ${d.hote} dans le coffre ?` : 'Nouveau mot de passe pour ce compte. Mettre à jour le coffre ?'
  $('oui').textContent = nouveau ? 'Enregistrer' : 'Mettre à jour'
  $('compte').classList.add('arrive')
  if (nouveau) {
    // The name it will carry in the vault, ready to be corrected. Not focused in
    // a page: the person may be typing there (a code on the next screen).
    $('titre').hidden = true
    $('nom').hidden = false
    $('nom').value = d.titre || d.hote
  }
  show('question')
  if (!inPage) (nouveau ? $('nom') : $('oui')).focus()
}

/* The page cannot lend the passkey to the panel: its policy forbids it to frames,
   or the site already has a passkey request pending (conditional autofill). */
const needsTab = e => (e?.name === 'NotAllowedError' && /publickey-credentials-get|permissions policy/i.test(e.message || '')) ||
  /request is already pending/i.test(e?.message || '')

/** The same request, in a tab of its own next to the site's. */
async function moveToTab () {
  const next = crypto.randomUUID()
  await chrome.storage.session.set({ [`req:${next}`]: { ...d, depuis: '' } })
  const site = await chrome.tabs.get(d.tab).catch(() => null)
  await chrome.tabs.create({ url: chrome.runtime.getURL(`panneau.html#${next}`), ...(site ? { index: site.index + 1, openerTabId: site.id, windowId: site.windowId } : {}) })
  toPage({ t: 'panneau', fermer: true })
}

async function touch (action) {
  return toucher(await api('/options', { method: 'POST', body: { action, compte: d.compte, hote: d.hote } }))
}

async function go () {
  if (busy) return
  busy = true
  try {
    if (d.action === 'remplir') {
      show('etat')
      const reponse = await touch('remplir')
      const r = await api('/remplir', { method: 'POST', body: { compte: d.compte, hote: d.hote, reponse } })
      const sent = await toPage({ t: 'rempli', identifiant: r.identifiant, mdp: r.mdp })
      if (!sent?.rempli) throw new Error('La page a changé entre-temps : recommence depuis le champ de connexion.')
      // In a page, the content script closed the frame as it filled.
      if (!inPage) close()
      return
    }
    if (d.action === 'copier') {
      show('etat')
      const reponse = await touch('copier')
      const r = await api('/copier', { method: 'POST', body: { compte: d.compte, reponse } })
      const copied = await chrome.runtime.sendMessage({ t: 'copier', texte: r.mdp })
      if (!copied?.ok) throw new Error(copied?.erreur || 'Copie impossible.')
      return done('Mot de passe copié.')
    }
    if (d.etat === 'nouveau') {
      $('oui').disabled = true
      const titre = $('nom').value.trim() || d.titre || d.hote
      $('nom').disabled = true
      await api('/comptes', { method: 'POST', body: { hote: d.hote, identifiant: d.identifiant, mdp: d.mdp, titre } })
      await answered()
      // Saved: the name is a title again, nothing left to correct.
      $('titre').textContent = titre
      $('titre').hidden = false
      $('nom').hidden = true
      return done(`${titre} est dans le coffre.`)
    }
    show('etat')
    const reponse = await touch('maj')
    await api('/maj', { method: 'POST', body: { compte: d.compte, hote: d.hote, mdp: d.mdp, reponse } })
    await answered()
    done('Mot de passe mis à jour dans le coffre.')
  } catch (e) {
    if (inPage && needsTab(e)) return moveToTab()
    fail(e)
  } finally {
    busy = false
    $('oui').disabled = false
    $('nom').disabled = false
  }
}

/* An offer answered is not shown again on the next page. */
const answered = () => d?.offre ? chrome.storage.session.remove(d.offre) : Promise.resolve()

function done (texte) {
  $('nom').blur()
  $('faitTexte').textContent = texte
  show('fait')
  setTimeout(close, 1400)
}

function fail (e) {
  $('err').textContent = e?.name === 'NotAllowedError' && /focus/i.test(e.message || '') ? 'La page n\'avait pas la main : réessaie.' : passkeyError(e)
  show('err', 'boutons')
}

/* « Pas maintenant », or the panel closed on an offer: not offered again for
   this login on this site until the browser closes (the background keeps it). */
async function later () {
  if (d?.action === 'proposer') {
    await answered()
    await chrome.runtime.sendMessage({ t: 'refus', hote: d.hote, identifiant: d.identifiant }).catch(() => {})
  }
  close()
}

$('oui').onclick = go
$('reessayer').onclick = go
$('non').onclick = later
$('fermer').onclick = later
$('annuler').onclick = close
document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape') { ev.preventDefault(); return later() }
  if (ev.key !== 'Enter' || busy || ev.target?.tagName === 'BUTTON') return
  if (!$('question').hidden || (!$('boutons').hidden && !$('reessayer').hidden)) { ev.preventDefault(); go() }
})
start()
