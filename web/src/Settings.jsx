import { useEffect, useState } from 'react'
import { IconCadenas, IconPlus } from './Icons.jsx'
import {
  creerPasskey, toucher, envelopperPrf, appareilLocal, nouvelAppareil, envelopperAppareil, oublierAppareil, scellerElement
} from './vault-crypto.js'
import { c, useCoffre, hostOf, when, deviceName, passkeyError } from './vault-state.jsx'
import './vault.css'

/**
 * The settings of the app, one section per brick. The vault's section holds
 * what is not used every day: passkeys, this device, the backup key, the Passky
 * import. It needs the vault open (the key wraps the new envelopes and encrypts
 * the import); closed, it offers to open it.
 */
export default function Settings ({ visible, onCoffre }) {
  const { reloadState } = useCoffre()
  useEffect(() => { if (visible) reloadState() }, [visible, reloadState])
  if (!visible) return null
  return (
    <div className="reglages">
      <section>
        <h2>Coffre</h2>
        <SectionCoffre onCoffre={onCoffre} />
      </section>
    </div>
  )
}

function SectionCoffre ({ onCoffre }) {
  const { etat, open, elements, vk, occupe, erreur: unlockError, needsBackup, backupToShow, reloadState: onEtat, load: onCharger, keepBackup: onGarderSecours, unlock, onToast } = useCoffre()
  const [code, setCode] = useState('')
  const [nom, setNom] = useState(deviceName())
  const [erreur, setErreur] = useState('')
  const [device, setDevice] = useState(null)
  const [removeId, setRemoveId] = useState(null)
  const [imp, setImp] = useState('')
  useEffect(() => { appareilLocal().then(setDevice) }, [])

  const addPasskey = async () => {
    setErreur('')
    try {
      const o = await c('POST', '/passkeys/options', { code })
      const reponse = await creerPasskey(o)
      const { id } = await c('POST', '/passkeys', { reponse, nom })
      onToast?.('Passkey créée. Touche-la encore une fois pour lui donner la clé du coffre.')
      const oc = await c('POST', '/connexion/options')
      const t = await toucher(oc)
      await c('POST', '/connexion', { reponse: t.reponse })
      if (t.prf) await c('PUT', '/enveloppes', { type: 'passkey', ref: t.reponse.id, ...await envelopperPrf(vk.current, t.prf) })
      else {
        const a = (await appareilLocal()) || await nouvelAppareil()
        const { part } = await c('POST', `/appareil/${a.id}`)
        await c('PUT', '/enveloppes', { type: 'appareil', ref: a.id, ...await envelopperAppareil(vk.current, a, part) })
        setDevice(a)
      }
      if (t.reponse.id !== id) onToast?.('Tu as touché une autre passkey : la nouvelle recevra sa clé à sa première ouverture.')
      setCode(''); onEtat()
    } catch (e) { setErreur(passkeyError(e)) }
  }

  const importer = async importFile => {
    setImp(''); setErreur('')
    try {
      const j = JSON.parse(await importFile.text())
      if (j.encrypted !== false || !Array.isArray(j.passwords)) {
        throw new Error('Ce fichier n\'est pas un export Passky en clair. Dans Passky : Réglages, Export (pas Backup).')
      }
      const already = new Set(elements.map(e => `${hostOf(e.site)}|${e.identifiant}`))
      const fresh = j.passwords
        .map(p => ({ titre: hostOf(p.website) || p.website || '', site: p.website || '', identifiant: p.username || '', mdp: p.password || '' }))
        .filter(e => (e.site || e.mdp) && !already.has(`${hostOf(e.site)}|${e.identifiant}`))
      if (!fresh.length) { setImp('Rien de neuf : tout est déjà dans le coffre.'); return }
      const lot = []
      for (const e of fresh) lot.push(await scellerElement(vk.current, e))
      for (let i = 0; i < lot.length; i += 100) await c('POST', '/elements', { lot: lot.slice(i, i + 100) })
      await onCharger()
      setImp(`${fresh.length} compte${fresh.length > 1 ? 's' : ''} importé${fresh.length > 1 ? 's' : ''}, ${j.passwords.length - fresh.length} déjà présent${j.passwords.length - fresh.length > 1 ? 's' : ''}. Supprime le fichier d'export de ton ordinateur : il est en clair.`)
    } catch (e) { setErreur(e.message) }
  }

  if (!open) {
    return (
      <div className="cofpage">
        {needsBackup || backupToShow
          ? <p className="cofdim">L'ouverture du coffre attend une dernière étape. <button className="btn nu sm" onClick={onCoffre}>Aller au coffre</button></p>
          : <>
              <p className="cofdim">Le coffre est fermé. Ouvre-le pour gérer les passkeys, la clé de secours et l'import.</p>
              <div className="cofrang">
                <button className="btn" disabled={occupe || !etat?.initialise} onClick={unlock}><IconCadenas size={14} />{occupe ? 'Touche ta passkey…' : 'Ouvrir le coffre'}</button>
              </div>
              {unlockError ? <p className="coferr">{unlockError}</p> : null}
              {etat && !etat.initialise ? <p className="cofdim">Le coffre n'est pas encore en route : <button className="btn nu sm" onClick={onCoffre}>le mettre en route</button>.</p> : null}
            </>}
      </div>
    )
  }

  return (
    <div className="cofpage">
      <h3>Passkeys</h3>
      {(etat.passkeys || []).map(p => (
        <div key={p.id} className="cofligne">
          <b>{p.nom}</b> <span className="cofdim">créée {when(p.cree_le)}, utilisée {when(p.vu_le)}</span>
          <span className="cofesp" />
          {etat.passkeys.length > 1
            ? removeId === p.id
              ? <button className="btn danger sm" disabled={code.length !== 6} onClick={() => c('DELETE', `/passkeys/${p.id}`, { code }).then(() => { setRemoveId(null); setCode(''); onEtat() }, e => setErreur(e.message))}>Retirer (code ci-dessous)</button>
              : <button className="btn nu sm" onClick={() => setRemoveId(p.id)}>Retirer</button>
            : null}
        </div>
      ))}
      <div className="cofrang cofajout">
        <input className="champ" value={nom} onChange={e => setNom(e.target.value)} placeholder="Nom de l'appareil" />
        <input className="champ cofcourt" inputMode="numeric" placeholder="Code appli" value={code} onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} />
        <button className="btn" disabled={code.length !== 6} onClick={addPasskey}><IconPlus size={14} />Ajouter une passkey</button>
      </div>
      <p className="cofdim">Une passkey enregistrée dans le Gestionnaire de mots de passe de Google suit ton compte, du téléphone à Chrome sur le PC : la plupart du temps, une seule suffit.</p>
      {erreur ? <p className="coferr">{erreur}</p> : null}

      <h3>Cet appareil</h3>
      {device
        ? <div className="cofligne">Il garde une moitié de la clé du coffre (sa passkey ne fait pas de PRF ici).
            <span className="cofesp" />
            <button className="btn nu sm" onClick={async () => { await c('DELETE', `/appareil/${device.id}`).catch(() => {}); await oublierAppareil(); setDevice(null) }}>L'oublier</button>
          </div>
        : <p className="cofdim">La passkey ouvre le coffre directement, rien n'est gardé sur l'appareil.</p>}

      <h3>Clé de secours</h3>
      {etat.sequestre
        ? <p className="cofdim">Gardée sur le serveur depuis le {when(etat.sequestre)}, tu n'as rien à noter. Si tu perds toutes tes passkeys : écran du coffre, « J'ai perdu mes passkeys », ton code d'appli, {etat.delaiH ?? 24} h d'attente annoncées sur Telegram, ton code encore.</p>
        : <p className="coferr">Aucune clé de secours gardée sur le serveur.</p>}
      <button className="btn sm" onClick={() => onGarderSecours().catch(e => setErreur(e.message))}>{etat.sequestre ? 'Changer la clé de secours' : 'Garder une clé de secours sur le serveur'}</button>

      <h3>Importer depuis Passky</h3>
      <p className="cofdim">Sur vault.passky.org : Réglages, puis Export (le fichier JSON en clair). Il est déchiffré et rechiffré ici, dans ce navigateur : le serveur ne le voit jamais en clair.</p>
      <label className="btn sm cofimport">Choisir le fichier
        <input type="file" accept=".json,application/json" onChange={e => e.target.files?.[0] && importer(e.target.files[0])} />
      </label>
      {imp ? <p>{imp}</p> : null}
    </div>
  )
}
