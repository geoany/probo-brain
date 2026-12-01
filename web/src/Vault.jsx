import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getToken } from './api.js'
import { IconClose } from './Icons.jsx'
import {
  webauthnDispo, creerPasskey, toucher, cleCoffre, envelopperPrf, ouvrirPrf,
  nouvelleCleSecours, authSecours, envelopperSecours, ouvrirSecours,
  appareilLocal, nouvelAppareil, envelopperAppareil, ouvrirAppareil, oublierAppareil,
  scellerElement, ouvrirElement, codeTotp, motDePasse,
  paireAjout, codeAjout, envelopperPourAppareil, ouvrirDepuisTelephone
} from './vault-crypto.js'
import './vault.css'

/**
 * The vault: the user's passwords, and what they entrust to the agents.
 *
 * A passkey touch opens it, with no master password: the vault key comes
 * out of the passkey itself (PRF), decryption happens here, and the
 * server only ever sees ciphertext (see vault-crypto.js and server/vault/).
 * The authenticator app protects whatever opens one more door: adding a
 * passkey, removing one, the backup key.
 *
 * It locks itself after fifteen minutes without a gesture, or five minutes
 * in the background: the vault key is then forgotten from the page memory.
 */

const S = ({ children, size = 16, ...rest }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none"
    stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"
    aria-hidden="true" {...rest}>{children}</svg>
)
export const IconCadenas = p => (<S {...p}><rect x="5" y="10.5" width="14" height="10" rx="2.5" /><path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3" /></S>)
const IconCopie = p => (<S {...p}><rect x="8.5" y="8.5" width="11" height="11" rx="2" /><path d="M15.5 8.5v-2a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2" /></S>)
const IconOeil = p => (<S {...p}><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="2.8" /></S>)
const IconDe = p => (<S {...p}><rect x="4.5" y="4.5" width="15" height="15" rx="3" /><circle cx="9" cy="9" r=".6" fill="currentColor" /><circle cx="15" cy="15" r=".6" fill="currentColor" /><circle cx="15" cy="9" r=".6" fill="currentColor" /><circle cx="9" cy="15" r=".6" fill="currentColor" /></S>)
const IconRecherche = p => (<S {...p}><circle cx="11" cy="11" r="6.5" /><path d="m20 20-3.6-3.6" /></S>)
const IconRetour = p => (<S {...p}><path d="M19 12H5m0 0 6-6m-6 6 6 6" /></S>)
const IconPlus = p => (<S {...p}><path d="M12 5.5v13M5.5 12h13" /></S>)
const IconRobot = p => (<S {...p}><rect x="5" y="8" width="14" height="11" rx="3" /><path d="M12 4.5V8M9.5 13h0M14.5 13h0" strokeWidth="2.2" /></S>)

const GESTURE_LIMIT = 15 * 60 * 1000
const BACKGROUND_LIMIT = 5 * 60 * 1000

async function c (method, path, body, httpHeaders = {}) {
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

const empty = { titre: '', site: '', identifiant: '', mdp: '', totp: '', dossier: '', note: '', agents: null }

const hostOf = site => {
  const s = String(site || '').trim()
  if (!s) return ''
  try { return new URL(/^https?:\/\//.test(s) ? s : `https://${s}`).hostname.replace(/^www\./, '') } catch { return '' }
}
const slugOf = t => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48)
const when = ts => ts ? new Date(ts).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'
const deviceName = () => /Android/i.test(navigator.userAgent) ? 'Téléphone' : /Windows/i.test(navigator.userAgent) ? 'PC Windows' : 'Appareil'
const passkeyError = e => e?.name === 'NotAllowedError' ? 'Passkey annulée.' : e?.name === 'InvalidStateError' ? 'Cette passkey est déjà enregistrée.' : (e?.message || String(e))

export default function Coffre ({ visible, onToast, ouvrirSur, onOuvert }) {
  const [etat, setEtat] = useState(null)
  const [open, setOpen] = useState(false)
  const [elements, setElements] = useState([])
  const [tab, setTab] = useState('coffre')
  const [occupe, setOccupe] = useState(false)
  const [erreur, setErreur] = useState('')
  const [backupToShow, setBackupToShow] = useState('')
  const [needsBackup, setNeedsBackup] = useState(null)   // null | 'session' | 'verrou' (lock)
  const vk = useRef(null)
  const lastGesture = useRef(Date.now())
  const hiddenAt = useRef(null)

  const reloadState = useCallback(() => c('GET', '/etat').then(setEtat).catch(e => setErreur(e.message)), [])
  useEffect(() => { if (visible) reloadState() }, [visible, reloadState])
  useEffect(() => { if (ouvrirSur) { setTab(ouvrirSur); onOuvert?.() } }, [ouvrirSur, onOuvert])

  const lock = useCallback(() => {
    vk.current = null
    setOpen(false); setElements([]); setBackupToShow(''); setNeedsBackup(null); setTab('coffre')
    c('POST', '/verrouiller').catch(() => {})
    reloadState()
  }, [reloadState])

  /* The automatic lock: fifteen minutes without a gesture, five in the background. */
  useEffect(() => {
    if (!open) return
    const geste = () => { lastGesture.current = Date.now() }
    const onVisibility = () => {
      if (document.hidden) hiddenAt.current = Date.now()
      else if (hiddenAt.current && Date.now() - hiddenAt.current > BACKGROUND_LIMIT) lock()
    }
    const t = setInterval(() => { if (Date.now() - lastGesture.current > GESTURE_LIMIT) lock() }, 20000)
    window.addEventListener('pointerdown', geste); window.addEventListener('keydown', geste)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      clearInterval(t)
      window.removeEventListener('pointerdown', geste); window.removeEventListener('keydown', geste)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [open, lock])

  const load = useCallback(async () => {
    const { elements: list } = await c('GET', '/elements')
    const out = []
    for (const e of list) {
      try { out.push({ id: e.id, modifie_le: e.modifie_le, ...empty, ...await ouvrirElement(vk.current, e) }) } catch { out.push({ id: e.id, ...empty, titre: '(illisible)', casse: true }) }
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
    await load()
    lastGesture.current = Date.now()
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
                setTab('reglages')
                onToast?.('Coffre rouvert. Ajoute une passkey sur cet appareil.')
              }}
              onSecours={async (secretText, code) => {
              const r = await c('POST', '/secours', { auth: await authSecours(secretText), code })
              await finishUnlock(await ouvrirSecours(r.enveloppe, secretText))
              setTab('reglages')
              onToast?.('Coffre ouvert par la clé de secours. Ajoute une passkey sur cet appareil.')
            }} />}
      </div></div>
    )
  }

  return (
    <div className="cof">
      <div className="cofbarre">
        <div className="seg">
          {[['coffre', 'Coffre'], ['agents', `Agents${etat.enAttente ? ` · ${etat.enAttente}` : ''}`], ['journal', 'Journal'], ['reglages', 'Réglages']]
            .map(([k, list]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{list}</button>)}
        </div>
        <span className="cofesp" />
        <button className="btn sm" onClick={lock} title="Refermer le coffre"><IconCadenas size={14} />Fermer</button>
      </div>
      <AjoutsEnAttente vk={vk} onToast={onToast} />
      {tab === 'coffre' && <Liste elements={elements} vk={vk} onChange={load} onToast={onToast} />}
      {tab === 'agents' && <Agents elements={elements} onToast={onToast} onEtat={reloadState} onVoir={() => setTab('coffre')} />}
      {tab === 'journal' && <Journal />}
      {tab === 'reglages' && <Reglages etat={etat} vk={vk} elements={elements} onEtat={reloadState} onCharger={load} onToast={onToast} onGarderSecours={keepBackup} />}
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
          <IconCadenas size={14} />{occupe ? 'Passkey…' : 'Créer la passkey'}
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
        <span>{occupe ? 'Touche ta passkey…' : 'Ouvrir le coffre'}</span>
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
        <button className="btn prim" disabled={occupe} onClick={passkeyHere}><IconCadenas size={14} />{occupe ? 'Passkey…' : 'Créer la passkey de ce PC'}</button>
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
  if (!list.length) return null
  return (
    <div className="cofajouts">
      {list.map(a => (
        <div key={a.id} className="cofdem">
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

function Liste ({ elements, vk, onChange, onToast }) {
  const [q, setQ] = useState('')
  const [chosen, setChosen] = useState(null)        // id, or 'neuf' (new)
  const filtered = useMemo(() => {
    const m = q.trim().toLowerCase()
    return elements
      .filter(e => !m || [e.titre, e.site, e.identifiant, e.dossier, e.agents?.slug].some(x => String(x || '').toLowerCase().includes(m)))
      .sort((a, b) => (a.dossier || '').localeCompare(b.dossier || '') || (a.titre || a.site).localeCompare(b.titre || b.site))
  }, [elements, q])
  const el = chosen === 'neuf' ? { ...empty } : elements.find(e => e.id === chosen)

  return (
    <div className={`cofliste${el ? ' detail' : ''}`}>
      <div className="cofcol">
        <div className="coffind">
          <IconRecherche size={14} />
          <input placeholder={`Chercher dans ${elements.length} élément${elements.length > 1 ? 's' : ''}`} value={q} onChange={e => setQ(e.target.value)} />
          <button className="btn ico sm nu" onClick={() => setChosen('neuf')} title="Nouvel élément"><IconPlus size={14} /></button>
        </div>
        <div className="cofitems">
          {filtered.map((e, i) => (
            <div key={e.id}>
              {e.dossier && e.dossier !== filtered[i - 1]?.dossier ? <div className="cofdos">{e.dossier}</div> : null}
              <button className={`cofitem${chosen === e.id ? ' on' : ''}`} onClick={() => setChosen(e.id)}>
                <span className="cofav">{(e.titre || e.site || '?').slice(0, 1).toUpperCase()}</span>
                <span className="coftx"><b>{e.titre || e.site || 'Sans titre'}</b><small>{e.identifiant || hostOf(e.site)}</small></span>
                {e.agents ? <span className="tag" title="Confié aux agents"><IconRobot size={11} />{e.agents.mode}</span> : null}
              </button>
            </div>
          ))}
          {!elements.length ? <p className="cofdim cofpad">Le coffre est vide. Importe ton export Passky dans Réglages, ou ajoute un élément avec +.</p> : null}
        </div>
      </div>
      <div className="cofdetail">
        {el
          ? <Fiche key={chosen} el={el} vk={vk} onToast={onToast} onFermer={() => setChosen(null)}
              onEnregistre={async id => { await onChange(); setChosen(id) }}
              onSupprime={async () => { await onChange(); setChosen(null) }} />
          : <p className="cofdim cofpad only-wide">Choisis un élément.</p>}
      </div>
    </div>
  )
}

function copy (secretText, onToast, what) {
  if (!secretText) return
  navigator.clipboard?.writeText(secretText).then(() => {
    onToast?.(`${what} copié, effacé dans 30 s`)
    setTimeout(() => navigator.clipboard?.writeText('').catch(() => {}), 30000)
  }, () => onToast?.('Copie refusée par le navigateur'))
}

function CodeTotp ({ secret, onToast }) {
  const [v, setV] = useState(null)
  useEffect(() => {
    let alive = true
    const tic = () => codeTotp(secret).then(r => { if (alive) setV(r) }).catch(() => setV(null))
    tic(); const t = setInterval(tic, 1000)
    return () => { alive = false; clearInterval(t) }
  }, [secret])
  if (!v) return <span className="coferr">secret TOTP illisible</span>
  return (
    <button className="cofcode" onClick={() => copy(v.code, onToast, 'Code')} title="Copier le code">
      {v.code.slice(0, 3)} {v.code.slice(3)}<small>{v.reste} s</small>
    </button>
  )
}

function Champ ({ label, valeur, secret, onToast, lien }) {
  const [revealed, setRevealed] = useState(false)
  if (!valeur) return null
  return (
    <div className="cofchamp">
      <span className="coflb">{label}</span>
      <span className={`cofval${secret && !revealed ? ' masque' : ''}`}>
        {lien ? <a href={/^https?:\/\//.test(valeur) ? valeur : `https://${valeur}`} target="_blank" rel="noreferrer">{valeur}</a>
          : secret && !revealed ? '••••••••••••' : valeur}
      </span>
      {secret ? <button className="btn ico sm nu" onClick={() => setRevealed(v => !v)} title={revealed ? 'Masquer' : 'Afficher'}><IconOeil size={14} /></button> : null}
      <button className="btn ico sm nu" onClick={() => copy(valeur, onToast, label)} title="Copier"><IconCopie size={14} /></button>
    </div>
  )
}

function Fiche ({ el, vk, onToast, onFermer, onEnregistre, onSupprime }) {
  const [editing, setEditing] = useState(!el.id)
  const [f, setF] = useState(el)
  const [showPassword, setShowPassword] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [erreur, setErreur] = useState('')
  const [occupe, setOccupe] = useState(false)
  const set = (k, v) => setF(x => ({ ...x, [k]: v }))
  const setA = (k, v) => setF(x => ({ ...x, agents: { ...x.agents, [k]: v } }))

  const save = async () => {
    setOccupe(true); setErreur('')
    try {
      const { id, modifie_le: _m, casse: _c, ...data } = f
      if (data.agents) {
        data.agents = { ...data.agents, slug: slugOf(data.agents.slug), champs: data.agents.champs?.length ? data.agents.champs : ['mdp'] }
        if (!data.agents.slug) throw new Error('donne un nom pour les agents')
      }
      const sealed = await scellerElement(vk.current, data)
      const nid = id || (await c('POST', '/elements', sealed)).ids[0]
      if (id) await c('PUT', `/elements/${id}`, sealed)
      const previous = el.agents?.slug
      if (data.agents) {
        const champs = Object.fromEntries(data.agents.champs.map(k => [k, data[k]]).filter(([, v]) => v))
        const r = await c('PUT', `/partages/${data.agents.slug}`, {
          element_id: nid, titre: data.titre || data.site, mode: data.agents.mode,
          hotes: data.agents.hotes, champs, ancien: previous
        })
        if (r.hotes && JSON.stringify(r.hotes) !== JSON.stringify(data.agents.hotes)) {
          await c('PUT', `/elements/${nid}`, await scellerElement(vk.current, { ...data, agents: { ...data.agents, hotes: r.hotes } }))
        }
      } else if (previous) {
        await c('DELETE', `/partages/${previous}`)
      }
      setEditing(false)
      await onEnregistre(nid)
    } catch (e) { setErreur(e.message) } finally { setOccupe(false) }
  }

  if (!editing) {
    return (
      <div className="cofiche">
        <div className="cofhaut">
          <button className="btn ico sm nu cofret" onClick={onFermer} title="Retour"><IconRetour size={15} /></button>
          <h2>{el.titre || el.site || 'Sans titre'}</h2>
          <span className="cofesp" />
          <button className="btn sm" onClick={() => setEditing(true)}>Modifier</button>
        </div>
        <Champ label="Site" valeur={el.site} lien onToast={onToast} />
        <Champ label="Identifiant" valeur={el.identifiant} onToast={onToast} />
        <Champ label="Mot de passe" valeur={el.mdp} secret onToast={onToast} />
        {el.totp ? <div className="cofchamp"><span className="coflb">Code</span><CodeTotp secret={el.totp} onToast={onToast} /></div> : null}
        {el.note ? <div className="cofnote">{el.note}</div> : null}
        {el.agents
          ? <div className="cofagent">
              <IconRobot size={14} />
              <span>Confié aux agents sous <b>{el.agents.slug}</b>, {el.agents.mode === 'libre' ? 'en accès libre' : 'avec ton accord à chaque fois'}
                {el.agents.hotes?.length ? `, vers ${el.agents.hotes.join(', ')}` : ', sans site permis (coffre_http refusera)'}.
                Champs : {(el.agents.champs || []).join(', ')}. Référence : <code>{`{{coffre:${el.agents.slug}.${el.agents.champs?.[0] || 'mdp'}}}`}</code></span>
            </div>
          : null}
        <p className="cofdim cofpied">Modifié {when(el.modifie_le)}</p>
      </div>
    )
  }

  return (
    <div className="cofiche">
      <div className="cofhaut">
        <button className="btn ico sm nu cofret" onClick={el.id ? () => { setF(el); setEditing(false) } : onFermer} title="Annuler"><IconClose size={14} /></button>
        <h2>{el.id ? 'Modifier' : 'Nouvel élément'}</h2>
      </div>
      <label className="coflab">Titre<input className="champ" value={f.titre} onChange={e => set('titre', e.target.value)} placeholder="Hébergeur perso" /></label>
      <label className="coflab">Site<input className="champ" value={f.site} onChange={e => set('site', e.target.value)} placeholder="ovh.com" /></label>
      <label className="coflab">Identifiant<input className="champ" value={f.identifiant} onChange={e => set('identifiant', e.target.value)} autoComplete="off" /></label>
      <label className="coflab">Mot de passe
        <span className="cofrang">
          <input className="champ cofmono" type={showPassword ? 'text' : 'password'} value={f.mdp} onChange={e => set('mdp', e.target.value)} autoComplete="new-password" />
          <button className="btn ico" type="button" onClick={() => setShowPassword(v => !v)} title="Afficher"><IconOeil size={14} /></button>
          <button className="btn ico" type="button" onClick={() => { set('mdp', motDePasse()); setShowPassword(true) }} title="Générer"><IconDe size={14} /></button>
        </span>
      </label>
      <label className="coflab">Secret TOTP du compte (facultatif)<input className="champ cofmono" value={f.totp} onChange={e => set('totp', e.target.value.trim())} placeholder="JBSW Y3DP… ou otpauth://…" autoComplete="off" /></label>
      <label className="coflab">Dossier<input className="champ" value={f.dossier} onChange={e => set('dossier', e.target.value)} placeholder="Clients, BdB, Perso…" /></label>
      <label className="coflab">Note<textarea className="champ" rows={3} value={f.note} onChange={e => set('note', e.target.value)} /></label>

      <label className="cofcase">
        <input type="checkbox" checked={!!f.agents} onChange={e => set('agents', e.target.checked
          ? { slug: slugOf(f.titre || hostOf(f.site)), mode: 'accord', hotes: hostOf(f.site) ? [hostOf(f.site)] : [], champs: ['mdp'] }
          : null)} />
        Les agents peuvent s'en servir (Claude, Grok…)
      </label>
      {f.agents ? (
        <div className="cofagents">
          <label className="coflab">Nom pour les agents<input className="champ cofmono" value={f.agents.slug} onChange={e => setA('slug', slugOf(e.target.value))} /></label>
          <div className="coflab">Accès
            <div className="seg">
              <button type="button" className={f.agents.mode === 'accord' ? 'on' : ''} onClick={() => setA('mode', 'accord')}>Mon accord à chaque fois</button>
              <button type="button" className={f.agents.mode === 'libre' ? 'on' : ''} onClick={() => setA('mode', 'libre')}>Libre</button>
            </div>
          </div>
          <label className="coflab">Sites vers lesquels il peut partir (séparés par des espaces)
            <input className="champ" value={(f.agents.hotes || []).join(' ')} onChange={e => setA('hotes', e.target.value.split(/[\s,]+/).filter(Boolean))} placeholder="api.ovh.com eu.api.ovh.com" />
          </label>
          <div className="coflab">Champs confiés
            <span className="cofrang">
              {[['identifiant', 'Identifiant'], ['mdp', 'Mot de passe']].map(([k, list]) => (
                <label key={k} className="cofcase"><input type="checkbox" checked={(f.agents.champs || []).includes(k)}
                  onChange={e => setA('champs', e.target.checked ? [...new Set([...(f.agents.champs || []), k])] : (f.agents.champs || []).filter(x => x !== k))} />{list}</label>
              ))}
            </span>
          </div>
        </div>
      ) : null}

      {erreur ? <p className="coferr">{erreur}</p> : null}
      <div className="cofrang">
        {el.id
          ? confirmed
            ? <button className="btn danger" onClick={async () => {
                try { await c('DELETE', `/elements/${el.id}`); await onSupprime() } catch (e) { setErreur(e.message) }
              }}>Supprimer pour de bon</button>
            : <button className="btn nu" onClick={() => setConfirmed(true)}>Supprimer</button>
          : null}
        <span className="cofesp" />
        <button className="btn prim" disabled={occupe || !(f.titre || f.site)} onClick={save}>{occupe ? 'Chiffrement…' : 'Enregistrer'}</button>
      </div>
    </div>
  )
}

/* ------------------------------ agents ------------------------------ */

function Agents ({ elements, onToast, onEtat }) {
  const [demandes, setDemandes] = useState([])
  const [minutes, setMinutes] = useState({})
  const [erreur, setErreur] = useState('')
  const reload = useCallback(() => c('GET', '/demandes').then(r => setDemandes(r.demandes)).catch(e => setErreur(e.message)), [])
  useEffect(() => { reload(); const t = setInterval(reload, 15000); return () => clearInterval(t) }, [reload])

  const grant = async d => {
    setErreur('')
    try {
      const o = await c('POST', `/demandes/${d.id}/options`)
      const { reponse } = await toucher({ ...o, selPrf: undefined })
      await c('POST', `/demandes/${d.id}/accord`, { reponse, minutes: minutes[d.id] || d.minutes })
      onToast?.(`Accordé à ${d.client} pour ${minutes[d.id] || d.minutes} min`)
      reload(); onEtat()
    } catch (e) { setErreur(passkeyError(e)) }
  }
  const pending = demandes.filter(d => d.etat === 'attente')
  const active = demandes.filter(d => d.actif)
  const shared = elements.filter(e => e.agents)

  return (
    <div className="cofpage">
      <h3>Demandes en attente</h3>
      {!pending.length ? <p className="cofdim">Aucune.</p> : pending.map(d => (
        <div key={d.id} className="cofdem">
          <div><b>{d.client}</b> veut <b>{d.titre || d.slug}</b> <span className="cofdim">({when(d.cree_le)})</span>{d.raison ? <div className="cofdim">« {d.raison} »</div> : null}</div>
          <div className="cofrang">
            <div className="seg">
              {[15, 60, 240].map(m => <button key={m} className={(minutes[d.id] || d.minutes) === m ? 'on' : ''} onClick={() => setMinutes(x => ({ ...x, [d.id]: m }))}>{m < 60 ? `${m} min` : `${m / 60} h`}</button>)}
            </div>
            <span className="cofesp" />
            <button className="btn" onClick={() => c('POST', `/demandes/${d.id}/refus`).then(() => { reload(); onEtat() })}>Refuser</button>
            <button className="btn prim" onClick={() => grant(d)}><IconCadenas size={14} />Accorder</button>
          </div>
        </div>
      ))}
      {erreur ? <p className="coferr">{erreur}</p> : null}

      <h3>Accès ouverts</h3>
      {!active.length ? <p className="cofdim">Aucun.</p> : (
        <>
          {active.map(d => <div key={d.id} className="cofligne"><b>{d.client}</b> · {d.titre || d.slug} · jusqu'à {new Date(d.expire_le).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</div>)}
          <button className="btn danger sm" onClick={() => c('POST', '/acces/revoquer', {}).then(() => { reload(); onToast?.('Tous les accès sont refermés') })}>Tout refermer</button>
        </>
      )}

      <h3>Confié aux agents</h3>
      {!shared.length
        ? <p className="cofdim">Rien pour l'instant. Dans un élément, coche « Les agents peuvent s'en servir ».</p>
        : shared.map(e => (
          <div key={e.id} className="cofligne">
            <code>{e.agents.slug}</code> · {e.titre || e.site} · <span className={`tag${e.agents.mode === 'libre' ? ' warn' : ''}`}>{e.agents.mode}</span> · {(e.agents.hotes || []).join(', ') || <span className="coferr">aucun site permis</span>}
          </div>
        ))}
    </div>
  )
}

function Journal () {
  const [list, setList] = useState(null)
  useEffect(() => { c('GET', '/journal').then(r => setList(r.journal)).catch(() => setList([])) }, [])
  if (!list) return <div className="cofpage"><p className="cofdim">Chargement…</p></div>
  return (
    <div className="cofpage">
      <div className="coftable">
        <table>
          <thead><tr><th>Quand</th><th>Qui</th><th>Secret</th><th>Geste</th><th>Détail</th></tr></thead>
          <tbody>
            {list.map((r, i) => (
              <tr key={i} className={r.ok ? '' : 'ko'}>
                <td>{when(r.ts)}</td><td>{r.client === 'user' ? 'toi' : r.client}</td><td>{r.slug || ''}</td><td>{r.geste}</td><td>{r.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!list.length ? <p className="cofdim">Rien encore.</p> : null}
      </div>
    </div>
  )
}

/* ------------------------------ settings ------------------------------ */

function Reglages ({ etat, vk, elements, onEtat, onCharger, onToast, onGarderSecours }) {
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
        .map(p => ({ ...empty, titre: hostOf(p.website) || p.website || '', site: p.website || '', identifiant: p.username || '', mdp: p.password || '', note: p.message || '' }))
        .filter(e => (e.site || e.mdp) && !already.has(`${hostOf(e.site)}|${e.identifiant}`))
      if (!fresh.length) { setImp('Rien de neuf : tout est déjà dans le coffre.'); return }
      const lot = []
      for (const e of fresh) lot.push(await scellerElement(vk.current, e))
      for (let i = 0; i < lot.length; i += 100) await c('POST', '/elements', { lot: lot.slice(i, i + 100) })
      await onCharger()
      setImp(`${fresh.length} élément${fresh.length > 1 ? 's' : ''} importé${fresh.length > 1 ? 's' : ''}, ${j.passwords.length - fresh.length} déjà présent${j.passwords.length - fresh.length > 1 ? 's' : ''}. Supprime le fichier d'export de ton ordinateur : il est en clair.`)
    } catch (e) { setErreur(e.message) }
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
