import { useEffect, useMemo, useRef, useState } from 'react'
import {
  IconCadenas, IconCopie, IconOeil, IconDe, IconSearch, IconPlus, IconOuvrir, IconModifier, IconUtilisateur, IconCle
} from './Icons.jsx'
import { Pop } from './Pickers.jsx'
import { onde, arrivee, jouer } from './fx.js'
import {
  webauthnDispo, creerPasskey, toucher, authSecours, ouvrirSecours,
  scellerElement, motDePasse,
  paireAjout, codeAjout, envelopperPourAppareil, ouvrirDepuisTelephone
} from './vault-crypto.js'
import { c, useCoffre, empty, fourFields, hostOf, deviceName, passkeyError } from './vault-state.jsx'
import './vault.css'

/**
 * The vault screen: the user's accounts (name, URL, login, password).
 *
 * A passkey touch opens it, with no master password: the vault key comes
 * out of the passkey itself (PRF) and decryption happens here. The server
 * receives ciphertext, plus once its own sealed copy of the vault key, so that
 * every agent can use every account (see vault-crypto.js and server/vault/).
 * The authenticator app protects whatever opens one more door: adding a
 * passkey, removing one, the backup key (in the settings, Settings.jsx).
 *
 * The state (key, open or closed) lives in vault-state.jsx, shared with the
 * settings. Once open, the vault stays open until "Fermer", a reload or a
 * service restart.
 */

/** Waiting for a passkey: the three squares that beat, the app's one loop (DESIGN.md, Motion). */
export const Attente = ({ texte = 'Touche ta passkey' }) => <><span className="pense" aria-hidden="true"><i /><i /><i /></span>{texte}</>

/** The site's icon, fetched and kept by the server; the initial while it loads or if there is none. */
export function Favicon ({ site, nom }) {
  const host = hostOf(site)
  const [failed, setFailed] = useState(false)
  const initial = (nom || site || '?').slice(0, 1).toUpperCase()
  return (
    <span className="cofav" aria-hidden="true">
      {host && !failed
        ? <img src={`/api/coffre/icone/${encodeURIComponent(host)}`} alt="" loading="lazy" onError={() => setFailed(true)} />
        : initial}
    </span>
  )
}

export default function Coffre ({ visible, onToast, onReglages }) {
  const {
    etat, open, elements, occupe, erreur, backupToShow, needsBackup, vk,
    reloadState, lock, load, finishUnlock, unlock, setBackupToShow, setNeedsBackup
  } = useCoffre()
  useEffect(() => { if (visible) reloadState() }, [visible, reloadState])

  if (!visible) return null

  if (!webauthnDispo()) {
    return <div className="cof"><div className="cofcentre"><p>Ce navigateur ne sait pas utiliser de passkey.</p></div></div>
  }
  if (!etat) return <div className="cof"><div className="cofcentre"><p className="cofdim">{erreur || 'Chargement…'}</p></div></div>

  if (!etat.initialise) return <div className="cof"><MiseEnRoute onFini={() => { reloadState().then(unlock) }} /></div>

  if (backupToShow) {
    return (
      <div className="cof"><div className="cofcentre">
        <MontrerSecours cle={backupToShow} onFini={() => setBackupToShow('')} onToast={onToast} />
      </div></div>
    )
  }

  if (!open) {
    return (
      <div className="cof"><div className="cofcentre">
        {needsBackup
          ? <SaisieSecours
              session
              onAnnuler={() => setNeedsBackup(null)}
              onCle={async secretText => {
                const { enveloppe } = await c('GET', '/enveloppe/secours')
                const cle = await ouvrirSecours(enveloppe, secretText)
                await finishUnlock(cle, needsBackup)
              }}
              intro="Cette passkey n'a pas encore la clé de ce coffre. Tape la clé de secours une seule fois : ensuite, la passkey suffira." />
          : <Verrou occupe={occupe} erreur={erreur} onOuvrir={unlock} etat={etat} onEtat={reloadState}
              onRejoint={finishUnlock}
              onRecupere={async (cle, enveloppe) => {
                await finishUnlock(await ouvrirSecours(enveloppe, cle))
                onReglages?.()
                onToast?.('Coffre rouvert. Ajoute une passkey sur cet appareil.')
              }}
              onSecours={async (secretText, code) => {
                const r = await c('POST', '/secours', { auth: await authSecours(secretText), code })
                await finishUnlock(await ouvrirSecours(r.enveloppe, secretText))
                onReglages?.()
                onToast?.('Coffre ouvert par la clé de secours. Ajoute une passkey sur cet appareil.')
              }} />}
      </div></div>
    )
  }

  return (
    <div className="cof">
      <AjoutsEnAttente vk={vk} onToast={onToast} />
      <Liste elements={elements} vk={vk} onChange={load} onToast={onToast} onReglages={onReglages} onFermer={lock} />
    </div>
  )
}

/* ------------------------------ setup ------------------------------ */

function MiseEnRoute ({ onFini }) {
  const [totp, setTotp] = useState(null)
  const [code, setCode] = useState('')
  const [nom, setNom] = useState(deviceName())
  const [erreur, setErreur] = useState('')
  const [occupe, setOccupe] = useState(false)

  useEffect(() => { c('POST', '/init/debut').then(setTotp).catch(e => setErreur(e.message)) }, [])

  const create = async () => {
    setOccupe(true); setErreur('')
    try {
      const o = await c('POST', '/init/options')
      const reponse = await creerPasskey(o)
      await c('POST', '/init/fin', { reponse, code, nom })
      onFini()
    } catch (e) { setErreur(passkeyError(e)) } finally { setOccupe(false) }
  }

  return (
    <div className="cofcentre">
      <div className="cofcarte">
        <h2>Mettre le coffre en route</h2>
        <p className="cofdim">Deux choses, une seule fois : l'appli d'authentification, puis la passkey qui ouvrira le coffre.</p>
        <h3>1. L'appli d'authentification</h3>
        <p className="cofdim">Scanne ce code avec Google Authenticator, Aegis ou 2FAS. Sur le téléphone même, copie la clé à la main.</p>
        {totp
          ? <>
              <div className="cofqr" dangerouslySetInnerHTML={{ __html: totp.qr }} />
              <div className="cofmono">{totp.secret.match(/.{1,4}/g).join(' ')}</div>
            </>
          : <p className="cofdim">{erreur || 'Préparation…'}</p>}
        <label className="coflab">Le code à 6 chiffres affiché par l'appli
          <input className="champ" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} />
        </label>
        <h3>2. La passkey</h3>
        <label className="coflab">Nom de cet appareil
          <input className="champ" value={nom} onChange={e => setNom(e.target.value)} />
        </label>
        {erreur && totp ? <p className="coferr">{erreur}</p> : null}
        <button className="btn prim" disabled={occupe || code.length !== 6 || !totp} onClick={create}>
          {occupe ? <Attente /> : <><IconCadenas size={14} />Créer la passkey</>}
        </button>
        <p className="cofdim">Ensuite, une seconde touche ouvre le coffre pour la première fois. La clé de secours est gardée sur le serveur, tu n'as rien à noter.</p>
      </div>
    </div>
  )
}

function MontrerSecours ({ cle, onFini, onToast }) {
  const [note, setNote] = useState(false)
  return (
    <div className="cofcarte">
      <h2>Ta clé de secours</h2>
      <p>Si toutes tes passkeys disparaissent (téléphone perdu, compte Google fermé), c'est la seule façon de rouvrir le coffre, avec le code de l'appli d'authentification. Personne d'autre ne l'a : ni le serveur, ni moi.</p>
      <div className="cofsecours">{cle}</div>
      <button className="btn sm" onClick={() => navigator.clipboard?.writeText(cle).then(() => onToast?.('Clé copiée'))}><IconCopie size={13} />Copier</button>
      <p className="cofdim">Écris-la sur papier, ou range-la dans ton ancien Passky. Elle ne s'affichera plus.</p>
      <label className="cofcase"><input type="checkbox" checked={note} onChange={e => setNote(e.target.checked)} />Je l'ai mise à l'abri</label>
      <button className="btn prim" disabled={!note} onClick={onFini}>Ouvrir le coffre</button>
    </div>
  )
}

function Verrou ({ occupe, erreur, onOuvrir, onSecours, onRecupere, onRejoint, etat, onEtat }) {
  const [ecran, setEcran] = useState(null)        // null | 'perdu' (lost) | 'ecrite' (written) | 'telephone'
  if (ecran === 'telephone') return <Rejoindre onAnnuler={() => setEcran(null)} onFini={onRejoint} />
  if (ecran === 'ecrite') return <SaisieSecours onAnnuler={() => setEcran(null)} onCle={onSecours} intro="La clé de secours et le code de l'appli d'authentification ouvrent le coffre tout de suite." />
  if (ecran === 'perdu') return <Recuperation etat={etat} onEtat={onEtat} onRecupere={onRecupere} onAnnuler={() => setEcran(null)} onEcrite={() => setEcran('ecrite')} />
  const r = etat.recuperation
  return (
    <div className="cofverrou">
      <button className="cofgros" onClick={onOuvrir} disabled={occupe} autoFocus>
        <IconCadenas size={30} />
        <span>{occupe ? <Attente /> : 'Ouvrir le coffre'}</span>
      </button>
      {erreur ? <p className="coferr">{erreur}</p> : null}
      {r ? <p className="cofalerte">Récupération demandée, prête {longDate(r.pret_le)}. Ouvrir avec ta passkey l'annule.</p> : null}
      <button className="btn sm" onClick={() => setEcran('telephone')}>Pas de passkey ici ? Ouvrir avec mon téléphone</button>
      <button className="btn nu sm" onClick={() => setEcran('perdu')}>{r ? 'Voir la récupération' : "J'ai perdu mes passkeys"}</button>
    </div>
  )
}

/* This PC does not have the phone's passkey: it asks to join the vault, the
   phone approves, then this PC creates its own passkey (Windows Hello). */
function Rejoindre ({ onAnnuler, onFini }) {
  const [d, setD] = useState(null)          // { id, secret, code, prive } (private)
  const [step, setStep] = useState('attente')   // attente (waiting) | approuve (approved) | refuse (refused)
  const [erreur, setErreur] = useState('')
  const [occupe, setOccupe] = useState(false)
  const cle = useRef(null)

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const p = await paireAjout()
        const r = await c('POST', '/ajouts', { pub: p.pub, nom: deviceName() === 'Appareil' ? 'PC' : deviceName() })
        if (alive) setD({ ...r, code: await codeAjout(p.pub), prive: p.prive })
      } catch (e) { if (alive) setErreur(e.message) }
    })()
    return () => { alive = false }
  }, [])

  useEffect(() => {
    if (!d || step !== 'attente') return
    const t = setInterval(async () => {
      try {
        const r = await c('GET', `/ajouts/${d.id}`, undefined, { 'x-ajout': d.secret })
        if (r.etat === 'approuve' && r.enveloppe) { cle.current = await ouvrirDepuisTelephone(r.enveloppe, d.prive); setStep('approuve') }
        if (r.etat === 'refuse') setStep('refuse')
      } catch (e) { setErreur(e.message); clearInterval(t) }
    }, 2000)
    return () => clearInterval(t)
  }, [d, step])

  const passkeyHere = async () => {
    setOccupe(true); setErreur('')
    try {
      const o = await c('POST', `/ajouts/${d.id}/passkey-options`, undefined, { 'x-ajout': d.secret })
      const reponse = await creerPasskey(o)
      await c('POST', `/ajouts/${d.id}/passkey`, { reponse }, { 'x-ajout': d.secret })
      // One touch of the new passkey: it is the one that will open this PC next times.
      const oc = await c('POST', '/connexion/options')
      const t = await toucher(oc)
      const r = await c('POST', '/connexion', { reponse: t.reponse })
      await onFini(cle.current, { passkeyId: r.passkey, prf: t.prf })
    } catch (e) { setErreur(passkeyError(e)) } finally { setOccupe(false) }
  }

  return (
    <div className="cofcarte">
      <h2>Ouvrir avec mon téléphone</h2>
      {step === 'attente' && <>
        <p className="cofdim">Sur ton téléphone, ouvre le coffre : une demande apparaît en haut. Vérifie que le code est le même, puis approuve.</p>
        <div className="cofsecours">{d ? `${d.code.slice(0, 3)}-${d.code.slice(3)}` : '…'}</div>
        <p className="cofdim">Une alerte part aussi sur Telegram. La demande vit dix minutes.</p>
      </>}
      {step === 'approuve' && <>
        <p>Approuvé. Dernière étape : la passkey de ce PC (Windows Hello : code, visage ou empreinte), pour qu'il s'ouvre seul la prochaine fois.</p>
        <button className="btn prim" disabled={occupe} onClick={passkeyHere}>{occupe ? <Attente /> : <><IconCadenas size={14} />Créer la passkey de ce PC</>}</button>
        <button className="btn nu sm" disabled={occupe} onClick={() => onFini(cle.current)}>Ouvrir juste cette fois</button>
      </>}
      {step === 'refuse' && <p className="coferr">Refusé depuis le téléphone.</p>}
      {erreur ? <p className="coferr">{erreur}</p> : null}
      <div className="cofrang"><button className="btn nu" onClick={onAnnuler}>Retour</button></div>
    </div>
  )
}

/* On the opened device (the phone): the PCs asking to join. */
function AjoutsEnAttente ({ vk, onToast }) {
  const [list, setList] = useState([])
  const [erreur, setErreur] = useState('')
  useEffect(() => {
    let alive = true
    const readRequests = () => c('GET', '/ajouts').then(async r => {
      const withCodes = await Promise.all(r.ajouts.map(async a => ({ ...a, code: await codeAjout(a.pub) })))
      if (alive) setList(withCodes)
    }).catch(() => {})
    readRequests(); const t = setInterval(readRequests, 4000)
    return () => { alive = false; clearInterval(t) }
  }, [])
  /* A request from another device arrives from elsewhere: it unrolls in, once. */
  const seen = useRef(new Set())
  const box = useRef(null)
  useEffect(() => {
    for (const a of list) {
      if (seen.current.has(a.id)) continue
      seen.current.add(a.id)
      try { arrivee(box.current?.querySelector(`.cofdem[data-id="${a.id}"]`)) } catch {}
    }
  }, [list])
  if (!list.length) return null
  return (
    <div className="cofajouts" ref={box}>
      {list.map(a => (
        <div key={a.id} className="cofdem" data-id={a.id}>
          <div><b>{a.nom}</b> veut rejoindre le coffre. Code : <b className="cofmono">{a.code.slice(0, 3)}-{a.code.slice(3)}</b></div>
          <div className="cofdim">Approuve seulement si c'est le code affiché sur ton PC.</div>
          <div className="cofrang">
            <span className="cofesp" />
            <button className="btn" onClick={() => c('POST', `/ajouts/${a.id}/refuser`).then(() => setList(x => x.filter(y => y.id !== a.id)))}>Refuser</button>
            <button className="btn prim" onClick={async () => {
              setErreur('')
              try {
                const o = await c('POST', `/ajouts/${a.id}/options`)
                const { reponse } = await toucher({ ...o, selPrf: undefined })
                await c('POST', `/ajouts/${a.id}/approuver`, { reponse, ...await envelopperPourAppareil(vk.current, a.pub) })
                setList(x => x.filter(y => y.id !== a.id))
                onToast?.(`${a.nom} approuvé`)
              } catch (e) { setErreur(passkeyError(e)) }
            }}><IconCadenas size={14} />Approuver</button>
          </div>
        </div>
      ))}
      {erreur ? <p className="coferr">{erreur}</p> : null}
    </div>
  )
}

const longDate = ts => new Date(ts).toLocaleString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })

/* All passkeys lost: the backup key kept on the server comes back out, but
   slowly (24 h, Telegram alerts) and against the app code, twice. */
function Recuperation ({ etat, onEtat, onRecupere, onAnnuler, onEcrite }) {
  const [code, setCode] = useState('')
  const [erreur, setErreur] = useState('')
  const [occupe, setOccupe] = useState(false)
  const [, tic] = useState(0)
  useEffect(() => { const t = setInterval(() => tic(x => x + 1), 30000); return () => clearInterval(t) }, [])
  const r = etat.recuperation
  const ready = r && Date.now() >= r.pret_le
  const act = async fn => { setOccupe(true); setErreur(''); try { await fn() } catch (e) { setErreur(e.message) } finally { setOccupe(false) } }
  const codeField = (
    <label className="coflab">Code de l'appli d'authentification
      <input className="champ" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} />
    </label>
  )
  if (!etat.sequestre) {
    return (
      <div className="cofcarte">
        <h2>J'ai perdu mes passkeys</h2>
        <p className="cofdim">Aucune clé de secours n'est gardée sur le serveur pour ce coffre. Il reste la clé écrite, si tu l'as.</p>
        <div className="cofrang"><button className="btn nu" onClick={onAnnuler}>Retour</button><span className="cofesp" /><button className="btn" onClick={onEcrite}>J'ai la clé écrite</button></div>
      </div>
    )
  }
  return (
    <div className="cofcarte">
      <h2>J'ai perdu mes passkeys</h2>
      {!r && <>
        <p className="cofdim">La clé de secours est gardée sur le serveur. Elle ressort en deux temps : ton code maintenant, puis {etat.delaiH ?? 24} h d'attente annoncées sur Telegram, puis ton code encore. Si une passkey ouvre le coffre entre-temps, la demande s'annule.</p>
        {codeField}
      </>}
      {r && !ready && <>
        <p>Demande faite {longDate(r.demande_le)}.</p>
        <p className="cofalerte">Le coffre pourra s'ouvrir {longDate(r.pret_le)}.</p>
        <p className="cofdim">Une alerte est partie sur Telegram. Reviens ici à cette heure-là avec l'appli d'authentification.</p>
      </>}
      {r && ready && <>
        <p>L'attente est finie. Ton code, et le coffre s'ouvre.</p>
        {codeField}
      </>}
      {erreur ? <p className="coferr">{erreur}</p> : null}
      <div className="cofrang">
        <button className="btn nu" onClick={onAnnuler}>Retour</button>
        <span className="cofesp" />
        {!r && <button className="btn prim" disabled={occupe || code.length !== 6} onClick={() => act(async () => { await c('POST', '/recuperation/demande', { code }); setCode(''); await onEtat() })}>Demander</button>}
        {r && !ready && <button className="btn danger" disabled={occupe} onClick={() => act(async () => { await c('POST', '/recuperation/annuler'); await onEtat() })}>Annuler la demande</button>}
        {r && ready && <button className="btn prim" disabled={occupe || code.length !== 6} onClick={() => act(async () => {
          const f = await c('POST', '/recuperation/fin', { code })
          await onRecupere(f.cle, f.enveloppe)
        })}>Ouvrir le coffre</button>}
      </div>
      <button className="btn nu sm" onClick={onEcrite}>J'ai la clé écrite</button>
    </div>
  )
}

function SaisieSecours ({ intro, onCle, onAnnuler, session }) {
  const [secretText, setSecretText] = useState('')
  const [code, setCode] = useState('')
  const [erreur, setErreur] = useState('')
  const [occupe, setOccupe] = useState(false)
  const ok = secretText.replace(/[^a-z2-7]/gi, '').length === 32 && (session || code.length === 6)
  return (
    <div className="cofcarte">
      <h2>Clé de secours</h2>
      <p className="cofdim">{intro}</p>
      <label className="coflab">Clé de secours (32 lettres et chiffres)
        <input className="champ cofmono" autoCapitalize="characters" autoComplete="off" spellCheck="false" value={secretText} onChange={e => setSecretText(e.target.value)} />
      </label>
      {!session && (
        <label className="coflab">Code de l'appli d'authentification
          <input className="champ" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} />
        </label>
      )}
      {erreur ? <p className="coferr">{erreur}</p> : null}
      <div className="cofrang">
        <button className="btn nu" onClick={onAnnuler}>Annuler</button>
        <button className="btn prim" disabled={!ok || occupe} onClick={async () => {
          setOccupe(true); setErreur('')
          try { await onCle(secretText, code) } catch (e) { setErreur(e.name === 'OperationError' ? 'Clé de secours fausse.' : e.message) } finally { setOccupe(false) }
        }}>Ouvrir</button>
      </div>
    </div>
  )
}

/* ------------------------------ the list ------------------------------ */

const domainOf = site => {
  const h = hostOf(site)
  return h ? h.split('.').slice(-2).join('.') : ''
}
const urlOf = site => /^https?:\/\//i.test(site) ? site : `https://${site}`
const usePhone = () => {
  const q = '(max-width: 860px)'
  const [phone, setPhone] = useState(() => window.matchMedia(q).matches)
  useEffect(() => {
    const m = window.matchMedia(q)
    const on = () => setPhone(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return phone
}

/** Copies a value, clears the clipboard 30 s later, and lights the button that did it. */
function copy (value, onToast, what, btn) {
  if (!value) { onToast?.(`${what} vide`); return }
  navigator.clipboard?.writeText(value).then(() => {
    onToast?.(`${what} copié, effacé dans 30 s`)
    if (btn) {
      btn.classList.add('fait')
      try { onde(btn) } catch {}
      setTimeout(() => btn.classList.remove('fait'), 1200)
    }
    setTimeout(() => navigator.clipboard?.writeText('').catch(() => {}), 30000)
  }, () => onToast?.('Copie refusée par le navigateur'))
}

/**
 * One list, no detail page: a row is a site icon, the name, the login. On a
 * computer, hovering a row swaps its domain for the buttons (copy the login, copy
 * the password, open the site, edit) and a click on the row edits it. On a phone,
 * the row carries three quick buttons (copy the login, copy the password, open the
 * site); touching the row itself opens the actions, editing included.
 * "/" goes to the search, Enter copies the first result's password.
 */
function Liste ({ elements, vk, onChange, onToast, onReglages, onFermer }) {
  const [q, setQ] = useState('')
  const [edit, setEdit] = useState(null)        // { el, ancre }
  const [sheet, setSheet] = useState(null)      // the account whose actions are open (phone)
  const phone = usePhone()
  const search = useRef(null)
  const listRef = useRef(null)
  const filtered = useMemo(() => {
    const m = q.trim().toLowerCase()
    return elements
      .filter(e => !m || [e.titre, e.site, e.identifiant].some(x => String(x || '').toLowerCase().includes(m)))
      .sort((a, b) => (a.titre || a.site).localeCompare(b.titre || b.site, 'fr'))
  }, [elements, q])

  /* Like any view (DESIGN.md, Motion): opening the vault or coming back to it, its
     lines come in from the right one after the other, over a fixed time. */
  const root = useRef(null)
  useEffect(() => { try { jouer(root.current, 1, '.cofoutils, .cofcompte, .cofitem, .cofvide') } catch {} }, [])

  /* A new account arrives from elsewhere (the + window): it unrolls in, with the marker. */
  const arriving = useRef(null)
  useEffect(() => {
    if (!arriving.current) return
    const row = listRef.current?.querySelector(`.cofitem[data-id="${arriving.current}"]`)
    if (row) { arriving.current = null; try { arrivee(row) } catch {} }
  }, [filtered])

  useEffect(() => {
    const key = e => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return
      const t = e.target
      if (t?.closest?.('input, textarea, [contenteditable="true"]')) return
      e.preventDefault(); search.current?.focus()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])

  const rowButton = (e, k) => listRef.current?.querySelector(`.cofitem[data-id="${e.id}"] [data-k="${k}"]`)
  const anchorOf = node => node?.getBoundingClientRect?.() || null

  return (
    <div className="cofliste" ref={root}>
      <div className="cofoutils">
        <div className="coffind">
          <IconSearch size={15} />
          <input ref={search} className="champ" placeholder="Chercher un compte" value={q}
            onChange={e => setQ(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && filtered[0]) copy(filtered[0].mdp, onToast, 'Mot de passe', rowButton(filtered[0], 'mdp'))
              if (e.key === 'Escape') setQ('')
            }} />
          {phone ? null : <kbd>/</kbd>}
        </div>
        <button className="btn ico" title="Nouveau compte" onClick={e => setEdit({ el: { ...empty, titre: q.trim() }, ancre: phone ? null : anchorOf(e.currentTarget) })}><IconPlus size={16} /></button>
        <button className="btn sm" onClick={onFermer} title="Refermer le coffre"><IconCadenas size={14} />Fermer</button>
      </div>
      <div className="cofcompte">{q ? `${filtered.length} sur ${elements.length} comptes` : `${elements.length} compte${elements.length > 1 ? 's' : ''}`}</div>
      <div className="cofitems" ref={listRef}>
        {filtered.map(e => (
          <div key={e.id} className="cofitem" data-id={e.id} tabIndex={0}
            onClick={ev => {
              if (ev.target.closest('button')) return
              if (phone) setSheet(e)
              else setEdit({ el: e, ancre: anchorOf(ev.currentTarget) })
            }}
            onKeyDown={ev => { if (ev.key === 'Enter' && ev.target === ev.currentTarget) setEdit({ el: e, ancre: anchorOf(ev.currentTarget) }) }}>
            <Favicon site={e.site} nom={e.titre} />
            <span className="coftx"><b>{e.titre || e.site || 'Sans nom'}</b><small>{e.identifiant || hostOf(e.site)}</small></span>
            {phone
              ? <span className="cofrapide">
                  <button className="btn ico" data-k="identifiant" title="Copier l'identifiant" onClick={ev => copy(e.identifiant, onToast, 'Identifiant', ev.currentTarget)}><IconUtilisateur size={17} /></button>
                  <button className="btn ico" data-k="mdp" title="Copier le mot de passe" onClick={ev => copy(e.mdp, onToast, 'Mot de passe', ev.currentTarget)}><IconCle size={17} /></button>
                  {e.site
                    ? <a className="btn ico" href={urlOf(e.site)} target="_blank" rel="noreferrer" title={`Ouvrir ${domainOf(e.site)}`}><IconOuvrir size={17} /></a>
                    : <span className="btn ico cofsansite" aria-hidden="true" />}
                </span>
              : <>
                  <span className="cofdom">{domainOf(e.site)}</span>
                  <span className="cofacts">
                    <button className="btn sm copie" data-k="identifiant" onClick={ev => copy(e.identifiant, onToast, 'Identifiant', ev.currentTarget)}>Identifiant</button>
                    <button className="btn sm copie" data-k="mdp" onClick={ev => copy(e.mdp, onToast, 'Mot de passe', ev.currentTarget)}>Mot de passe</button>
                    {e.site ? <a className="btn ico sm nu" href={urlOf(e.site)} target="_blank" rel="noreferrer" title={`Ouvrir ${domainOf(e.site)}`}><IconOuvrir size={15} /></a> : null}
                    <button className="btn ico sm nu" title="Modifier" onClick={ev => setEdit({ el: e, ancre: anchorOf(ev.currentTarget.closest('.cofitem')) })}><IconModifier size={15} /></button>
                  </span>
                </>}
          </div>
        ))}
        {elements.length && !filtered.length
          ? <div className="cofvide">Aucun compte pour « {q} ».
              <button className="btn sm" onClick={() => setEdit({ el: { ...empty, titre: q.trim() }, ancre: null })}><IconPlus size={14} />Créer « {q.trim()} »</button>
            </div>
          : null}
        {!elements.length
          ? <div className="cofvide">Le coffre est vide. Ajoute un compte avec +, ou importe ton export Passky.
              <button className="btn sm" onClick={onReglages}>Importer depuis Passky</button>
            </div>
          : null}
      </div>

      {sheet
        ? <Pop titre={<span className="coftitre"><Favicon site={sheet.site} nom={sheet.titre} />{sheet.titre || sheet.site}</span>} onClose={() => setSheet(null)}>
            <div className="cofactions">
              <button className="btn nu" onClick={() => { copy(sheet.identifiant, onToast, 'Identifiant'); setSheet(null) }}><IconUtilisateur size={16} />Copier l'identifiant<small>{sheet.identifiant}</small></button>
              <button className="btn nu" onClick={() => { copy(sheet.mdp, onToast, 'Mot de passe'); setSheet(null) }}><IconCle size={16} />Copier le mot de passe</button>
              {sheet.site ? <a className="btn nu" href={urlOf(sheet.site)} target="_blank" rel="noreferrer" onClick={() => setSheet(null)}><IconOuvrir size={16} />Ouvrir {domainOf(sheet.site)}</a> : null}
              <button className="btn nu" onClick={() => { setEdit({ el: sheet, ancre: null }); setSheet(null) }}><IconModifier size={16} />Modifier</button>
            </div>
          </Pop>
        : null}

      {edit
        ? <Edition key={edit.el.id || 'neuf'} el={edit.el} ancre={edit.ancre} vk={vk} onToast={onToast}
            onFermer={() => setEdit(null)}
            onFait={async newId => { setEdit(null); arriving.current = newId || null; await onChange() }} />
        : null}
    </div>
  )
}

/** The edit window: four fields, the generator, delete in two steps. */
function Edition ({ el, ancre, vk, onToast, onFermer, onFait }) {
  const [f, setF] = useState(el)
  const [showPassword, setShowPassword] = useState(!el.id)
  const [confirmed, setConfirmed] = useState(false)
  const [erreur, setErreur] = useState('')
  const [occupe, setOccupe] = useState(false)
  const set = (k, v) => setF(x => ({ ...x, [k]: v }))
  const first = useRef(null)
  useEffect(() => { first.current?.focus() }, [])

  const save = async () => {
    if (!(f.titre || f.site)) return
    setOccupe(true); setErreur('')
    try {
      const sealed = await scellerElement(vk.current, fourFields(f))
      let newId = null
      if (el.id) await c('PUT', `/elements/${el.id}`, sealed)
      else newId = (await c('POST', '/elements', sealed)).ids[0]
      onToast?.(el.id ? 'Enregistré' : `${f.titre || f.site} ajouté`)
      await onFait(newId)
    } catch (e) { setErreur(e.message); setOccupe(false) }
  }

  return (
    <Pop ancre={ancre} largeur={420} onClose={onFermer}
      titre={el.id ? <span className="coftitre"><Favicon site={el.site} nom={el.titre} />{el.titre || el.site}</span> : 'Nouveau compte'}>
      <form className="cofedit" onSubmit={e => { e.preventDefault(); save() }}>
        <label className="coflab">Nom<input ref={first} className="champ" value={f.titre} onChange={e => set('titre', e.target.value)} placeholder="OVH" /></label>
        <label className="coflab">URL<input className="champ" value={f.site} onChange={e => set('site', e.target.value)} placeholder="ovh.com" /></label>
        <label className="coflab">Identifiant<input className="champ" value={f.identifiant} onChange={e => set('identifiant', e.target.value)} autoComplete="off" /></label>
        <label className="coflab">Mot de passe
          <span className="cofrang">
            <input className="champ cofmono" type={showPassword ? 'text' : 'password'} value={f.mdp} onChange={e => set('mdp', e.target.value)} autoComplete="new-password" />
            <button className="btn ico" type="button" onClick={() => setShowPassword(v => !v)} title={showPassword ? 'Masquer' : 'Afficher'}><IconOeil size={15} /></button>
            <button className="btn ico" type="button" onClick={ev => { set('mdp', motDePasse()); setShowPassword(true); try { onde(ev.currentTarget) } catch {} }} title="Générer"><IconDe size={15} /></button>
          </span>
        </label>
        {erreur ? <p className="coferr">{erreur}</p> : null}
        <div className="cofrang">
          {el.id
            ? confirmed
              ? <button type="button" className="btn danger" onClick={async () => {
                  try { await c('DELETE', `/elements/${el.id}`); onToast?.(`${el.titre || el.site} supprimé`); await onFait() } catch (e) { setErreur(e.message) }
                }}>Supprimer pour de bon</button>
              : <button type="button" className="btn nu" onClick={() => setConfirmed(true)}>Supprimer</button>
            : null}
          <span className="cofesp" />
          <button type="button" className="btn" onClick={onFermer}>Annuler</button>
          <button type="submit" className="btn prim" disabled={occupe || !(f.titre || f.site)}>{occupe ? 'Chiffrement…' : 'Enregistrer'}</button>
        </div>
      </form>
    </Pop>
  )
}
