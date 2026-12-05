/**
 * The automatic card: a note saved without a card receives one.
 *
 * The card (these, sert_a, contre in the note's frontmatter) is what the
 * router and the search read to know what a note is about without opening it.
 * Without it, a note is almost invisible. An LLM that writes a note provides its
 * card; the user writing in the app does not fill it in. This module fills the
 * gap: after saving, a small model (deepseek-v4.1-flash on
 * OpenCode Go, a fraction of a cent) reads the note and writes the EMPTY fields,
 * once. What is already filled is never touched: a card
 * corrected by hand stays as is.
 *
 * The filling waits for the note to go quiet (DELAY after the last
 * save): the app saves while typing, and a card drawn from a
 * half-written note would be wrong. If the note moved again by the time
 * of writing the card, we give up: the next save will start it again.
 *
 * Never for the notes made by the code (compasses) nor for the
 * raw materials (savoir/sources/). Never throws: without Go, the note stays
 * without a card, nothing else.
 */
import { lireNote, ecrireNote, estGeneree, separerTldr, avecTldr } from './store.js'
import { indexerNote } from './index.js'
import { GO_URL, enTetesGo } from '../agent/llm.js'

const MODEL = process.env.KB_FICHE_MODEL || 'deepseek-v4.1-flash'
const DELAY_MS = Number(process.env.KB_FICHE_DELAI || 20_000)
const TIMEOUT_MS = 30_000

const SYSTEM_PROMPT = `Tu écris la fiche d'une note : trois champs qui disent de quoi elle parle, pour qu'on la retrouve sans l'ouvrir. Français accentué, une phrase par champ, pas de guillemets à l'intérieur.

- these : ce que la note affirme ou contient, avec ses mots-clés et ses chiffres. Pour une note de faits (un prix, un contact, un compte rendu), résume les faits.
- sert_a : quand l'ouvrir, la situation concrète où elle sert. Commence par un verbe (« Arbitrer… », « Préparer… », « Retrouver… »).
- contre : le réflexe ordinaire que la note contredit. Laisse vide si c'est une note de faits sans prise de position.

Exemple :
{"these": "La négociation se gagne avant la table, par découverte et écoute active, en cherchant le non plutôt que le oui, et en acceptant de partir sans accord plutôt que de couper la poire en deux.", "sert_a": "Préparer une négociation de prix ou de contrat, ou débloquer une discussion enlisée.", "contre": "Le réflexe ordinaire veut qu'on prépare ses arguments et qu'on finisse par couper la poire en deux ; la note oppose que le compromis fait deux perdants."}

Réponds UNIQUEMENT par l'objet JSON.`

const pending = new Map()

/* Notebook notes (carnet/) are lists and contacts the user keeps by hand:
   search finds them, a card would only add noise. */
const horsFiche = p => estGeneree(p) || p.startsWith('savoir/sources/') || p.startsWith('carnet/')

const needsCard = n => n && !horsFiche(n.path) && (!n.these || !n.sert_a) && n.body.trim().length >= 40

/* The TLDR is for the knowledge notes only (savoir/, outreach/): the general
   truths the user reads to learn. A project note is short and moves too much. */
const needsTldr = n => n && !horsFiche(n.path) && /^(savoir|outreach)\//.test(n.path) &&
  !separerTldr(n.body).tldr && separerTldr(n.body).reste.trim().length >= 300

/** Schedules the filling, pushing the delay back on each new save. */
export function completerPlusTard (notePath) {
  let n
  try { n = lireNote(notePath) } catch { return }
  if (!needsCard(n) && !needsTldr(n)) return
  clearTimeout(pending.get(n.path))
  const t = setTimeout(async () => {
    pending.delete(n.path)
    await completerFiche(n.path).catch(() => {})
    await ecrireTldr(n.path).catch(() => {})
  }, DELAY_MS)
  t.unref?.()
  pending.set(n.path, t)
}

/** Fills the empty fields of the card. Returns the updated note, or `null`. */
export async function completerFiche (notePath) {
  const n = lireNote(notePath)
  if (!needsCard(n)) return null

  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  let text
  try {
    const res = await fetch(`${GO_URL}/chat/completions`, {
      method: 'POST',
      headers: enTetesGo('agenda-kb-fiche'),
      signal: ctrl.signal,
      body: JSON.stringify({
        model: MODEL,
        temperature: 0,
        reasoning_effort: 'none',
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: `Titre : ${n.title}\nChemin : ${n.path}\n\n${n.body.slice(0, 14_000)}` }
        ]
      })
    })
    if (!res.ok) return null
    text = (await res.json())?.choices?.[0]?.message?.content
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
  if (!text) return null
  const a = text.indexOf('{')
  const b = text.lastIndexOf('}')
  if (a < 0 || b <= a) return null
  let f
  try { f = JSON.parse(text.slice(a, b + 1)) } catch { return null }
  const clean = v => String(v || '').replace(/\s+/g, ' ').trim().slice(0, 400)

  // The note moved during the call: the card would describe a stale version.
  const current = lireNote(notePath)
  if (!current || current.mtime !== n.mtime || current.size !== n.size) return null

  const out = ecrireNote(n.path, {
    title: n.title,
    body: n.body,
    tags: n.tags,
    these: n.these || clean(f.these) || undefined,
    sert_a: n.sert_a || clean(f.sert_a) || undefined,
    contre: n.contre || clean(f.contre) || undefined
  })
  indexerNote(out.path)
  return out
}
/* ------------------------------------------------------------------ */
/* The TLDR                                                            */
/* ------------------------------------------------------------------ */
/*
 * What the user reads at the top of a knowledge note, in under a minute,
 * before deciding to ask a model for more. Plain markdown at the top of the
 * body (see `avecTldr` in store.js): the screen puts the colour on it.
 *
 * Its SHAPE FOLLOWS THE NOTE, that is the whole brief: a short essay fits on a
 * post-it (two to four lines), a 600-page book gets one idea per chapter, in a
 * table or in cards, then its limit or its trick in a quote. The three examples
 * are the ones the user approved on 5 December 2026.
 *
 * Same small model as the card, reasoning on: it runs once per note, and a
 * TLDR read every time deserves a few seconds of thought.
 */
const TLDR_TIMEOUT_MS = Number(process.env.KB_TLDR_TIMEOUT || 180_000)
const TLDR_EFFORT = process.env.KB_TLDR_EFFORT || 'high'

const TLDR_PROMPT = `Tu écris le TLDR d'une note de savoir : ce que l'on lit en haut de la note, en MOINS D'UNE MINUTE (180 mots au plus), pour retenir l'essentiel sans lire le reste. Pour en savoir plus, le lecteur posera ses questions à un LLM.

La forme suit la SOURCE de la note, pas son nombre de sections. Choisis-la, ne la plaque pas :
- PAR DÉFAUT, un post-it : deux à quatre phrases courtes, 70 mots au plus, rien d'autre, pas de tableau ni de cartes. C'est la forme d'une conférence, d'un essai, d'un article, d'une vidéo, d'une règle, d'un fait, même quand la note a plusieurs sections : une idée centrale et ce qui la porte.
- Un livre entier ou une formation en plusieurs chapitres, dont chaque chapitre porte une idée distincte qu'on veut retrouver : une phrase d'entrée, puis UNE grande idée par chapitre important, dans un tableau (une ligne par chapitre) ou dans une liste de cartes. Puis, si la note en a une, la limite ou l'astuce à retenir dans un encadré. Pas un résumé exhaustif : une idée par chapitre, pas les expériences qui la prouvent.
- Une note de chiffres ou de règles pratiques (benchmarks, check-list) : une phrase, puis les quelques chiffres ou règles qu'on vient y chercher, en cartes ou en tableau court.

Le markdown permis :
- un paragraphe ; **gras** sur l'idée centrale, une fois ;
- un tableau markdown : la première colonne est un nom court (elle sera mise en couleur) ;
- une liste de cartes : chaque ligne commence par « - **Nom court** : » puis une phrase ;
- un encadré : une ligne qui commence par « > **Mot-clé.** » puis une ou deux phrases.
Rien d'autre : pas de titre, pas de lien, pas d'emoji, pas de « En résumé ».

Règles :
- Français accentué, phrases courtes, le tutoiement si tu t'adresses au lecteur.
- Seulement ce que dit la note : aucun chiffre, aucun nom, aucune règle qui n'y soit pas.
- Les mots de la note plutôt que des synonymes savants.

Exemple 1, un livre de 663 pages en six principes :
On ne dit pas oui après avoir tout analysé : **on réagit à un seul signal**. Cialdini en a trouvé six. Un vendeur s'en sert, à condition qu'ils soient vrais.

| Levier | L'idée | En vente |
|---|---|---|
| Réciprocité | Recevoir crée une dette, même sans rien avoir demandé | Donner un vrai apport, fait pour lui, avant de demander |
| Engagement | Un petit oui, écrit ou public, pousse vers le grand | Lui faire dire, avec ses mots, qu'il a le problème |
| Preuve sociale | On imite ceux qui nous ressemblent : 70 % contre 33 % | Citer des clients du même métier et de la même taille |
| Sympathie | On dit oui à qui on aime, ou à qui nous ressemble | Un nom en commun vaut mieux qu'un argument |
| Autorité | Un titre ou un uniforme suffit : 92 % contre 42 % | Une preuve qui touche son problème, et un défaut avoué |
| Rareté | Perdre pèse plus que gagner | Une capacité vraiment limitée, une échéance ferme |

> **La limite.** Un signal fabriqué (chiffre inventé, échéance repoussée, faux témoignage) retourne l'acheteur contre toi. Le test : celui qui paie, si on lui expliquait en face, dirait-il qu'on l'a trompé ?

Exemple 2, un livre de négociation, des techniques plutôt que des chapitres :
La négociation se gagne **avant la table, en écoutant**. Couper la poire en deux fait deux perdants : un mauvais accord vaut moins que pas d'accord.

- **Le miroir** : répéter ses trois derniers mots, puis se taire quatre secondes.
- **L'étiquette** : « on dirait que… » nomme son émotion et la désamorce.
- **Chercher le non** : « êtes-vous contre l'idée de… ? » le met en sécurité.
- **Viser « c'est exact »** : un résumé fidèle de sa position, pas « vous avez raison ».
- **Quoi et comment** : jamais pourquoi, qui sonne comme une accusation.

> **Sauf si** tu ne peux pas partir : sans solution de rechange crédible, sécurise d'abord ta sortie.

Exemple 3, un essai : un post-it.
Un ICP n'est pas un portrait (âge, secteur, région). C'est **la liste des objections qu'il aura avant de les dire**, et les faits qui les tuent. Le soulagement sans la liberté vend la dépendance : dis toujours qu'il peut partir.

Réponds UNIQUEMENT par le markdown du TLDR.`

/** Writes the TLDR of a knowledge note when it has none. Returns the TLDR, or null. */
export async function ecrireTldr (notePath, { forcer = false } = {}) {
  const n = lireNote(notePath)
  if (!n) return null
  if (!forcer && !needsTldr(n)) return null
  const { reste } = separerTldr(n.body)
  const md = await genererTldr(n.title, reste)
  if (!md) return null
  const current = lireNote(notePath)
  if (!current || current.mtime !== n.mtime || current.size !== n.size) return null
  const out = ecrireNote(n.path, { title: n.title, body: avecTldr(n.body, md), tags: n.tags })
  indexerNote(out.path)
  return md
}

/** Asks the model for a TLDR. Returns clean markdown, or null. Never throws. */
export async function genererTldr (title, body) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TLDR_TIMEOUT_MS)
  let text
  try {
    const res = await fetch(`${GO_URL}/chat/completions`, {
      method: 'POST',
      headers: enTetesGo('agenda-kb-tldr'),
      signal: ctrl.signal,
      body: JSON.stringify({
        model: MODEL,
        temperature: 0.2,
        reasoning_effort: TLDR_EFFORT,
        messages: [
          { role: 'system', content: TLDR_PROMPT },
          { role: 'user', content: `Titre : ${title}\n\n${String(body).replace(/<!--[\s\S]*?-->/g, '').slice(0, 60_000)}` }
        ]
      })
    })
    if (!res.ok) return null
    text = (await res.json())?.choices?.[0]?.message?.content
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
  const md = String(text || '').replace(/^```(?:markdown|md)?\s*\n|\n```\s*$/g, '').replace(/<!--[\s\S]*?-->/g, '').trim()
  // A TLDR that is empty or longer than a page is a failure, not a TLDR.
  const words = md.split(/\s+/).filter(Boolean).length
  if (words < 8 || words > 320) return null
  return md
}
