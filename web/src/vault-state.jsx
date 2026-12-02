import { createContext, useCallback, useContext, useRef, useState } from 'react'
import { getToken } from './api.js'
import {
  toucher, cleCoffre, envelopperPrf, ouvrirPrf,
  nouvelleCleSecours, authSecours, envelopperSecours,
  appareilLocal, nouvelAppareil, envelopperAppareil, ouvrirAppareil,
  ouvrirElement, b64u
} from './vault-crypto.js'

/**
 * The state of the vault, shared by the vault screen and the settings: the
 * vault key in page memory, open or closed, the accounts.
 *
 * Once a passkey opens it, it stays open until "Fermer", a reload or a service
 * restart: the key lives in this page only, never in any storage.
 */

export async function c (method, path, body, httpHeaders = {}) {
  const r = await fetch(`/api/coffre${path}`, {
    method,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}), ...httpHeaders },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) { const e = new Error(j.error || r.statusText); e.status = r.status; throw e }
  return j
}

export const empty = { titre: '', site: '', identifiant: '', mdp: '' }
/* An account keeps four fields; anything older (TOTP, folder, note) falls at the next save. */
export const fourFields = ({ titre = '', site = '', identifiant = '', mdp = '' }) => ({ titre, site, identifiant, mdp })

export const hostOf = site => {
  const s = String(site || '').trim()
  if (!s) return ''
  try { return new URL(/^https?:\/\//.test(s) ? s : `https://${s}`).hostname.replace(/^www\./, '') } catch { return '' }
}
export const when = ts => ts ? new Date(ts).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'
export const deviceName = () => /Android/i.test(navigator.userAgent) ? 'Téléphone' : /Windows/i.test(navigator.userAgent) ? 'PC Windows' : 'Appareil'
export const passkeyError = e => e?.name === 'NotAllowedError' ? 'Passkey annulée.' : e?.name === 'InvalidStateError' ? 'Cette passkey est déjà enregistrée.' : (e?.message || String(e))

const Ctx = createContext(null)
export const useCoffre = () => useContext(Ctx)

export function CoffreProvider ({ onToast, children }) {
  const [etat, setEtat] = useState(null)
  const [open, setOpen] = useState(false)
  const [elements, setElements] = useState([])
  const [occupe, setOccupe] = useState(false)
  const [erreur, setErreur] = useState('')
  const [backupToShow, setBackupToShow] = useState('')
  const [needsBackup, setNeedsBackup] = useState(null)   // null | { passkeyId, prf }
  const vk = useRef(null)

  const reloadState = useCallback(() => c('GET', '/etat').then(setEtat).catch(e => setErreur(e.message)), [])

  const lock = useCallback(() => {
    vk.current = null
    setOpen(false); setElements([]); setBackupToShow(''); setNeedsBackup(null)
    c('POST', '/verrouiller').catch(() => {})
    reloadState()
  }, [reloadState])

  const load = useCallback(async () => {
    const { elements: list } = await c('GET', '/elements')
    const out = []
    for (const e of list) {
      try { out.push({ id: e.id, modifie_le: e.modifie_le, ...fourFields(await ouvrirElement(vk.current, e)) }) } catch { out.push({ id: e.id, ...empty, titre: '(illisible)', casse: true }) }
    }
    setElements(out)
  }, [])

  /** The key is in hand: we store whatever is still missing for next time, then we open. */
  const finishUnlock = useCallback(async (cle, { passkeyId, prf } = {}) => {
    vk.current = cle
    if (passkeyId && prf) {
      await c('PUT', '/enveloppes', { type: 'passkey', ref: passkeyId, ...await envelopperPrf(cle, prf) })
    } else if (passkeyId && !prf) {
      // Passkey without PRF in this browser: this device keeps its half of the key.
      const a = (await appareilLocal()) || await nouvelAppareil()
      const { part } = await c('POST', `/appareil/${a.id}`)
      await c('PUT', '/enveloppes', { type: 'appareil', ref: a.id, ...await envelopperAppareil(cle, a, part) })
    }
    // The server keeps its own sealed copy of the key: the agents use the accounts with it.
    if (!(await c('GET', '/etat')).cleServeur) await c('PUT', '/cle-serveur', { cle: b64u(cle.octets) })
    await load()
    setOpen(true); setNeedsBackup(null); setErreur('')
    reloadState()
  }, [load, reloadState])

  /* The backup key is born (or changes) and leaves at once for the server escrow:
     the user has nothing to write down. If the escrow refuses it, we show it, as a last resort. */
  const keepBackup = useCallback(async () => {
    const secours = nouvelleCleSecours()
    await c('PUT', '/enveloppes', { type: 'secours', ref: 'secours', remplacer: true, ...await envelopperSecours(vk.current, secours), auth: await authSecours(secours) })
    try {
      await c('PUT', '/sequestre', { cle: secours })
      onToast?.('Clé de secours gardée sur le serveur')
    } catch { setBackupToShow(secours) }
    reloadState()
  }, [onToast, reloadState])

  /* One passkey touch: the normal path. */
  const unlock = useCallback(async () => {
    setOccupe(true); setErreur('')
    try {
      const o = await c('POST', '/connexion/options')
      const { reponse, prf } = await toucher(o)
      const r = await c('POST', '/connexion', { reponse })
      let didOpen = false
      if (r.enveloppe && prf) {
        await finishUnlock(await ouvrirPrf(r.enveloppe, prf)); didOpen = true
      } else if (!r.coffreCree) {
        // First opening: the vault key is born here.
        await finishUnlock(await cleCoffre(), { passkeyId: r.passkey, prf }); didOpen = true
      } else {
        // The vault exists, but this passkey has no (yet) usable envelope here.
        const a = await appareilLocal()
        if (a) {
          const { enveloppe } = await c('GET', `/appareil/${a.id}`)
          if (enveloppe?.ct) {
            try { await finishUnlock(await ouvrirAppareil(enveloppe, a), prf ? { passkeyId: r.passkey, prf } : {}); didOpen = true } catch {}
          }
        }
      }
      if (didOpen) {
        // The backup key is born with the vault and goes to escrow; a vault
        // from before escrow (or a cut-off creation) receives a fresh one.
        if (!r.secours || !(await c('GET', '/etat')).sequestre) await keepBackup()
        return
      }
      setNeedsBackup({ passkeyId: r.passkey, prf })
    } catch (e) {
      setErreur(passkeyError(e))
    } finally { setOccupe(false) }
  }, [finishUnlock, keepBackup])

  const value = {
    etat, open, elements, occupe, erreur, backupToShow, needsBackup, vk,
    reloadState, lock, load, finishUnlock, keepBackup, unlock,
    setErreur, setBackupToShow, setNeedsBackup, onToast
  }
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
