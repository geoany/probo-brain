import { useEffect, useRef, useState } from 'react'
import { jouer } from './fx.js'
import { Attente } from './Vault.jsx'
import { Groupe, Ligne } from './settings-ui.jsx'
import { IconCadenas, IconPlus, IconSearch, IconSun, IconLeft, IconRight, IconClose } from './Icons.jsx'
import {
  creerPasskey, toucher, envelopperPrf, appareilLocal, nouvelAppareil, envelopperAppareil, oublierAppareil, scellerElement
} from './vault-crypto.js'
import { c, useCoffre, hostOf, when, deviceName, passkeyError } from './vault-state.jsx'
import './vault.css'

/*
 * The settings of the app (DESIGN.md, "Settings"): a window over the app, like
 * a desktop application's. A column of sections on the left, with a search, the
 * chosen section's page on the right. A page is made of groups of rows
 * (settings-ui.jsx), nothing else. Escape, a click beside or the cross closes it.
 * On a phone the window takes the whole screen: the column first, then a
 * section over it, with a way back.
 *
 * A new section: one entry in SECTIONS, one component below, built from
 * <Groupe> and <Ligne>. Its `mots` are what the search finds it by, besides its
 * title: the words of its rows.
 */
export const SECTIONS = [
  { id: 'apparence', titre: 'Apparence', Icone: IconSun, mots: 'thème couleurs sombre clair graphite encre' },
  { id: 'coffre', titre: 'Coffre', Icone: IconCadenas, mots: 'passkeys cet appareil clé de secours importer passky extension du navigateur brave mots de passe' }
]

const plat = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

export default function Settings ({ open, section, direct, onSection, onClose, onCoffre, theme, onTheme }) {
  const { reloadState } = useCoffre()
  const [q, setQ] = useState('')
  // On a phone: the column of sections (true), or one section's page.
  const [liste, setListe] = useState(true)
  const page = useRef(null)
  const found = SECTIONS.filter(s => plat(`${s.titre} ${s.mots}`).includes(plat(q.trim())))
  const cur = SECTIONS.find(s => s.id === section) || SECTIONS[0]

  // Each opening starts afresh: no search, and on a phone the column of
  // sections, unless the window was opened on a given section.
  useEffect(() => { if (open) { reloadState(); setListe(!direct); setQ('') } }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  // Searching moves to the first section found, when the current one is not.
  useEffect(() => { if (found.length && !found.includes(cur)) onSection(found[0].id) }, [q]) // eslint-disable-line react-hooks/exhaustive-deps
  // A section's blocks come in from the right, one after the other.
  useEffect(() => { if (open) { try { jouer(page.current, 1, '.rg-page > *') } catch {} } }, [open, cur.id, liste])
  // Escape closes, before the app's own shortcuts see it.
  useEffect(() => {
    if (!open) return
    const esc = e => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    window.addEventListener('keydown', esc, true)
    return () => window.removeEventListener('keydown', esc, true)
  }, [open, onClose])

  if (!open) return null
  const ouvrir = id => { onSection(id); setListe(false) }
  const fermer = <button className="btn ico nu rg-fermer" onClick={onClose} title="Fermer (Échap)"><IconClose size={16} /></button>
  return (
    <div className="voile rg-voile" onPointerDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className={`rg${liste ? ' liste' : ''}`} role="dialog" aria-modal="true" aria-label="Réglages">
        <nav className="rg-nav">
          <div className="rg-tete rg-navtete"><h2 className="rg-titre">Réglages</h2>{fermer}</div>
          <div className="coffind rg-find">
            <IconSearch size={15} />
            <input className="champ" placeholder="Rechercher" value={q} onChange={e => setQ(e.target.value)} />
          </div>
          {found.map(s => (
            <button key={s.id} className={`sitem${s.id === cur.id ? ' on' : ''}`} onClick={() => ouvrir(s.id)}>
              <span className="i"><s.Icone size={16} /></span><span className="lb">{s.titre}</span>
              <span className="rg-chev"><IconRight size={14} /></span>
            </button>
          ))}
          {!found.length ? <p className="cofdim rg-rien">Aucun réglage ne parle de « {q.trim()} ».</p> : null}
        </nav>
        <div className="rg-page" ref={page}>
          <div className="rg-tete">
            <button className="btn ico nu rg-retour" onClick={() => setListe(true)} title="Toutes les sections"><IconLeft size={16} /></button>
            <h2 className="rg-titre">{cur.titre}</h2>
            {fermer}
          </div>
          {cur.id === 'apparence' ? <SectionApparence theme={theme} onTheme={onTheme} /> : null}
          {cur.id === 'coffre' ? <SectionCoffre onCoffre={onCoffre} /> : null}
        </div>
      </div>
    </div>
  )
}

function SectionApparence ({ theme, onTheme }) {
  return (
    <Groupe titre="Thème" note="Sur un ordinateur, le soleil et la lune de la barre du haut font la même chose.">
      <Ligne titre="Couleurs" desc="Graphite, le sombre, ou Encre claire, un papier teinté de bleu. Mêmes formes, même repère bleu.">
        <div className="seg">
          <button className={theme === 'dark' ? 'on' : ''} onClick={() => onTheme('dark')}>Graphite</button>
          <button className={theme === 'light' ? 'on' : ''} onClick={() => onTheme('light')}>Encre claire</button>
        </div>
      </Ligne>
    </Groupe>
  )
}

/*
 * The vault's section holds what is not used every day: passkeys, this
 * device, the backup key, the Passky import, the browser extension. It needs
 * the vault open (the key wraps the new envelopes and encrypts the import);
 * closed, it offers to open it.
 */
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
      <Groupe note={unlockError ? <span className="coferr">{unlockError}</span> : null}>
        {needsBackup || backupToShow
          ? <Ligne devant={<IconCadenas size={16} />} titre="Une dernière étape" desc="L'ouverture du coffre attend une dernière étape, sur l'écran du coffre.">
              <button className="btn sm" onClick={onCoffre}>Aller au coffre</button>
            </Ligne>
          : etat && !etat.initialise
            ? <Ligne devant={<IconCadenas size={16} />} titre="Le coffre n'est pas en route" desc="Une passkey et une appli d'authentification, une seule fois.">
                <button className="btn sm" onClick={onCoffre}>Le mettre en route</button>
              </Ligne>
            : <Ligne devant={<IconCadenas size={16} />} titre="Le coffre est fermé" desc="Ouvre-le pour gérer les passkeys, la clé de secours, l'import et l'extension.">
                <button className="btn sm" disabled={occupe || !etat?.initialise} onClick={unlock}>{occupe ? <Attente /> : 'Ouvrir le coffre'}</button>
              </Ligne>}
      </Groupe>
    )
  }

  return (
    <>
      <Groupe titre="Passkeys" note="Une passkey enregistrée dans le Gestionnaire de mots de passe de Google suit ton compte, du téléphone à Chrome sur le PC : la plupart du temps, une seule suffit.">
        {(etat.passkeys || []).map(p => (
          <Ligne key={p.id} titre={p.nom} desc={`Créée ${when(p.cree_le)}, utilisée ${when(p.vu_le)}`}>
            {etat.passkeys.length > 1
              ? removeId === p.id
                ? <button className="btn danger sm" disabled={code.length !== 6} onClick={() => c('DELETE', `/passkeys/${p.id}`, { code }).then(() => { setRemoveId(null); setCode(''); onEtat() }, e => setErreur(e.message))}>Retirer (code ci-dessous)</button>
                : <button className="btn nu sm" onClick={() => setRemoveId(p.id)}>Retirer</button>
              : null}
          </Ligne>
        ))}
        <Ligne pile titre="Ajouter une passkey" desc="Le code à six chiffres de ton appli d'authentification, puis deux touches de passkey.">
          <div className="cofrang cofajout">
            <input className="champ" value={nom} onChange={e => setNom(e.target.value)} placeholder="Nom de l'appareil" />
            <input className="champ cofcourt" inputMode="numeric" placeholder="Code appli" value={code} onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} />
            <button className="btn" disabled={code.length !== 6} onClick={addPasskey}><IconPlus size={14} />Ajouter</button>
          </div>
        </Ligne>
      </Groupe>
      {erreur ? <p className="coferr rg-erreur">{erreur}</p> : null}

      <Groupe titre="Cet appareil">
        {device
          ? <Ligne titre="Une moitié de la clé est gardée ici" desc="Sa passkey ne fait pas de PRF sur cet appareil : il garde une moitié de la clé du coffre, le serveur l'autre.">
              <button className="btn nu sm" onClick={async () => { await c('DELETE', `/appareil/${device.id}`).catch(() => {}); await oublierAppareil(); setDevice(null) }}>L'oublier</button>
            </Ligne>
          : <Ligne titre="Rien n'est gardé ici" desc="La passkey ouvre le coffre directement." />}
      </Groupe>

      <Groupe titre="Clé de secours">
        {etat.sequestre
          ? <Ligne titre="Gardée sur le serveur" desc={`Depuis le ${when(etat.sequestre)}, tu n'as rien à noter. Si tu perds toutes tes passkeys : écran du coffre, « J'ai perdu mes passkeys », ton code d'appli, ${etat.delaiH ?? 24} h d'attente annoncées sur Telegram, ton code encore.`}>
              <button className="btn sm" onClick={() => onGarderSecours().catch(e => setErreur(e.message))}>Changer</button>
            </Ligne>
          : <Ligne titre={<span className="coferr">Aucune clé de secours</span>} desc="Si tu perds toutes tes passkeys, rien ne rouvrira le coffre.">
              <button className="btn sm prim" onClick={() => onGarderSecours().catch(e => setErreur(e.message))}>En garder une</button>
            </Ligne>}
      </Groupe>

      <Groupe titre="Importer" note={imp || null}>
        <Ligne titre="Depuis Passky" desc="Sur vault.passky.org : Réglages, puis Export (le fichier JSON en clair). Il est déchiffré et rechiffré dans ce navigateur : le serveur ne le voit jamais en clair.">
          <label className="btn sm cofimport">Choisir le fichier
            <input type="file" accept=".json,application/json" onChange={e => e.target.files?.[0] && importer(e.target.files[0])} />
          </label>
        </Ligne>
      </Groupe>

      <Extensions onToast={onToast} />
    </>
  )
}

/* The browser extensions paired with the vault (extension/ in the repository).
   Removing one cuts it off at once: its token no longer opens anything. */
function Extensions ({ onToast }) {
  const [list, setList] = useState(null)
  const [removeId, setRemoveId] = useState(null)
  const reload = () => c('GET', '/extensions').then(r => setList(r.extensions)).catch(() => setList([]))
  useEffect(() => { reload() }, [])
  return (
    <Groupe titre="Extension du navigateur">
      {list && list.length
        ? list.map(e => (
          <Ligne key={e.id} titre={e.nom} desc={`Connectée ${when(e.cree_le)}, utilisée ${when(e.vu_le)}`}>
            {removeId === e.id
              ? <button className="btn danger sm" onClick={() => c('DELETE', `/extensions/${e.id}`).then(() => { setRemoveId(null); onToast?.(`${e.nom} retirée`); reload() })}>Retirer pour de bon</button>
              : <button className="btn nu sm" onClick={() => setRemoveId(e.id)}>Retirer</button>}
          </Ligne>
        ))
        : <Ligne titre="Aucune" desc={<>L'extension (dossier <code>extension/</code> du dépôt) remplit tes connexions dans Brave après une touche de passkey, génère les mots de passe et propose d'enregistrer les nouveaux comptes. Dans Brave : brave://extensions, mode développeur, « Charger l'extension non empaquetée », puis ce dossier.</>} />}
    </Groupe>
  )
}
