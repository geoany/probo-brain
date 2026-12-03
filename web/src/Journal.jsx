import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from './api.js'
import { c, useCoffre } from './vault-state.jsx'
import { renderBloc } from './markdown.js'
import { Groupe, Ligne } from './settings-ui.jsx'
import { Steps } from './Chat.jsx'
import { Attente } from './Vault.jsx'
import { IconCadenas } from './Icons.jsx'

/*
 * The Journal: what the agents did, newest first, one card per day. Two
 * servers feed it: the app (the assistant's turns, the knowledge base's reading
 * plans, the night: server/activity.js) and the vault (who used which account,
 * behind the vault's session). Both are paged by date and merged here; a row
 * unfolds to show the answer and the tools it called.
 */

const FILTRES = [['tout', 'Tout'], ['agenda', 'Agenda'], ['coffre', 'Coffre'], ['knowledge', 'Knowledge'], ['nuit', 'Nuit']]

/* The same merge as server/activity.js `fusion`: past the most recent frontier
   of a full page, a source not yet read could still slip in. */
function fusion (pages) {
  const fronts = pages.filter(p => p.suite != null).map(p => p.suite)
  const suite = fronts.length ? Math.max(...fronts) : null
  const items = pages.flatMap(p => p.items)
    .filter(i => suite == null || i.ts >= suite)
    .sort((a, b) => b.ts - a.ts)
  return { items, suite }
}

/* The vault writes its gestures without accents (server/vault/*.js, noter). */
const GESTES = {
  http: 'Appel HTTP',
  valeur: 'Valeur prise par coffre run',
  remplir: 'Remplissage',
  'compte ajoute': 'Compte ajouté',
  'mot de passe change': 'Mot de passe changé',
  'extension connectee': 'Extension connectée',
  'extension retiree': 'Extension retirée',
  'cle serveur': 'Clé posée sur le serveur',
  'mise en route': 'Mise en route',
  secours: 'Clé de secours',
  sequestre: 'Clé de secours gardée',
  recuperation: 'Récupération',
  'recuperation demandee': 'Récupération demandée',
  'recuperation annulee': 'Récupération annulée',
  'passkey ajoutee': 'Passkey ajoutée',
  'passkey retiree': 'Passkey retirée',
  'appareil demande': 'Appareil demandé',
  'appareil approuve': 'Appareil approuvé',
  'appareil refuse': 'Appareil refusé',
  'appareil ajoute': 'Appareil ajouté',
  import: 'Import'
}
const quiCoffre = client => client === 'user'
  ? 'Toi'
  : client.startsWith('extension:') ? `Extension ${client.slice('extension:'.length)}` : client.charAt(0).toUpperCase() + client.slice(1)
const fromVault = r => ({
  id: `c${r.id}`,
  ts: r.ts,
  source: 'coffre',
  qui: quiCoffre(r.client),
  titre: `${GESTES[r.geste] || r.geste}${r.slug ? ` · ${r.slug}` : ''}`,
  resume: r.detail,
  ok: !!r.ok
})

async function chargerPage (avant, filtre) {
  const [app, coffre] = await Promise.all([
    filtre === 'coffre' ? null : api.activite(avant, filtre === 'tout' ? '' : filtre),
    filtre === 'tout' || filtre === 'coffre'
      ? c('GET', `/journal${avant ? `?avant=${avant}` : ''}`).then(
        v => ({ items: v.items.map(fromVault), suite: v.suite }),
        e => { if (e.status === 401) return 'ferme'; throw e })
      : null
  ])
  const pages = [app, coffre].filter(p => p && p !== 'ferme')
  return { ...fusion(pages), ferme: coffre === 'ferme' }
}

const heure = ts => new Date(ts).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
const cleJour = ts => new Date(ts).toLocaleDateString('fr-CA')
function titreJour (ts) {
  const d = new Date(ts)
  const hier = new Date(); hier.setDate(hier.getDate() - 1)
  if (cleJour(ts) === cleJour(Date.now())) return 'Aujourd\'hui'
  if (cleJour(ts) === cleJour(hier)) return 'Hier'
  const s = d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) })
  return s.charAt(0).toUpperCase() + s.slice(1)
}
const duree = ms => ms == null ? '' : ms < 1000 ? `${ms} ms` : ms < 90000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60000)} min`

/** The line under the title: what was done, in a few words. */
function sousTitre (i) {
  if (i.source !== 'agenda') return i.resume
  const labels = [...new Set((i.steps || []).map(s => s.label))]
  return [labels.length ? labels.join(' · ') : 'a répondu sans outil', duree(i.duree)].filter(Boolean).join(' · ')
}

/** What a row shows once unfolded. Nothing for the vault: its line says it all. */
function Detail ({ i }) {
  if (i.source === 'agenda') {
    return (
      <div className="jl-detail">
        {i.titre && i.titre.length > 120 ? <p className="jl-demande">{i.titre}</p> : null}
        {i.steps?.length ? <Steps list={i.steps} /> : null}
        <div className="m ai md" dangerouslySetInnerHTML={{ __html: renderBloc(i.texte) }} />
      </div>
    )
  }
  if (i.source === 'nuit') return <div className="jl-detail"><div className="m ai md" dangerouslySetInnerHTML={{ __html: renderBloc(i.texte) }} /></div>
  if (i.source === 'knowledge') {
    return (
      <div className="jl-detail">
        {i.notes.length
          ? <ul className="jl-notes">{i.notes.map(n => <li key={n}>{n}</li>)}</ul>
          : <p className="cofdim">Le routeur n'a rien proposé : la recherche par mots a pris le relais.</p>}
      </div>
    )
  }
  return null
}

export default function Journal ({ visible }) {
  const { unlock, occupe } = useCoffre()
  const [filtre, setFiltre] = useState('tout')
  const [items, setItems] = useState(null)
  const [suite, setSuite] = useState(null)
  const [ferme, setFerme] = useState(false)
  const [erreur, setErreur] = useState('')
  const [ouvert, setOuvert] = useState(null)
  const tour = useRef(0)
  const plus = useRef(false)
  const fin = useRef(null)

  // A first page (no cursor) starts a new round: an answer of an older round,
  // arriving late after a change of filter, is dropped.
  const charger = useCallback(async avant => {
    if (avant && plus.current) return
    const t = avant ? tour.current : ++tour.current
    if (avant) plus.current = true
    try {
      const p = await chargerPage(avant, filtre)
      if (t !== tour.current) return
      setItems(old => avant ? [...(old || []), ...p.items] : p.items)
      setSuite(p.suite)
      setFerme(p.ferme)
      setErreur('')
    } catch (e) {
      if (t === tour.current) setErreur(e.message)
    } finally {
      if (avant) plus.current = false
    }
  }, [filtre])

  useEffect(() => { if (visible) { setItems(null); setOuvert(null); charger() } }, [visible, charger])

  // The next page comes on its own when the end of the list nears the screen.
  useEffect(() => {
    if (!visible || suite == null || !fin.current) return
    const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) charger(suite) }, { rootMargin: '600px' })
    io.observe(fin.current)
    return () => io.disconnect()
  }, [visible, suite, charger, items])

  const jours = []
  for (const i of items || []) {
    const k = cleJour(i.ts)
    if (!jours.length || jours[jours.length - 1].k !== k) jours.push({ k, ts: i.ts, items: [] })
    jours[jours.length - 1].items.push(i)
  }

  return (
    <>
      <div className="seg jl-filtres">
        {FILTRES.map(([k, label]) => (
          <button key={k} className={filtre === k ? 'on' : ''} onClick={() => setFiltre(k)}>{label}</button>
        ))}
      </div>

      {ferme
        ? <Groupe>
            <Ligne devant={<IconCadenas size={16} />} titre="Les usages du coffre sont cachés" desc="Ils s'affichent quand le coffre est ouvert : qui a utilisé quel compte, vers quel site.">
              <button className="btn sm" disabled={occupe} onClick={() => unlock().then(() => charger(), () => {})}>{occupe ? <Attente /> : 'Ouvrir le coffre'}</button>
            </Ligne>
          </Groupe>
        : null}

      {erreur ? <p className="coferr">{erreur}</p> : null}
      {items === null && !erreur ? <p className="cofdim jl-charge"><Attente /></p> : null}
      {items && !items.length ? <Groupe><Ligne titre="Rien pour l'instant" desc="Ce que les agents feront s'inscrira ici." /></Groupe> : null}

      {jours.map(j => (
        <Groupe key={j.k} titre={titreJour(j.ts)}>
          {j.items.map(i => {
            const deplie = i.source !== 'coffre'
            const open = ouvert === i.id
            return (
              <div key={i.id} className={`jl${open ? ' ouvert' : ''}`}>
                <Ligne
                  devant={<time className="jl-h">{heure(i.ts)}</time>}
                  titre={i.titre || '(sans titre)'}
                  desc={sousTitre(i)}
                  onClick={deplie ? () => setOuvert(o => o === i.id ? null : i.id) : undefined}
                >
                  <span className={`tag${i.ok ? '' : ' danger'}`}>{i.qui}</span>
                </Ligne>
                {open ? <Detail i={i} /> : null}
              </div>
            )
          })}
        </Groupe>
      ))}

      {suite != null ? <div ref={fin} className="jl-fin"><button className="btn sm nu" onClick={() => charger(suite)}>Plus ancien</button></div> : null}
    </>
  )
}
