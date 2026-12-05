import {
  lireNote, ecrireNote, listerNotes, arborescence, cheminNote, resoudre, existe,
  parties, extrairePartie
} from '../kb/store.js'
import { indexerNote, chercher, liensDe, compter, reindexer, kb, estCandidat } from '../kb/index.js'
import { voisines } from '../kb/graph.js'
import { planifier, MAX_NOTES } from '../kb/router.js'
import { completerPlusTard } from '../kb/card.js'
import { noterNote, etatNote } from '../history.js'
import { cheminRange, projetDe, majBoussoleProjet } from '../kb/projects.js'
import { ajouterLigne } from '../kb/carnet.js'
import { publier } from '../bus.js'

/**
 * The knowledge base tools, in the same format as server/agent/tools.js.
 *
 * This file exports `defs`, `handlers`, `labels` and `writers`; the aggregation in
 * tools.js happens elsewhere. The knowledge base is a part separate from the
 * to-do, and its tools are too: you must be able to remove them as a block without
 * touching a single agenda tool.
 *
 * All the descriptions sent to the model are in FULLY ACCENTED French. A model
 * mimics the style of its prompt: fed with French without accents, it answers
 * without accents, which has been observed in real life on this project.
 */

/* ------------------------------------------------------------------ */
/* Declarations sent to the model                                      */
/* ------------------------------------------------------------------ */

export const defs = [
  ['kb_search', "Cherche dans la base de connaissance (les notes markdown de l'utilisateur : résumés de livres, fiches de projets, références). Renvoie des extraits avec le chemin exact de chaque note. À appeler AVANT kb_read : c'est ce qui te dit quelle note ouvrir.", {
    query: ['string', 'les mots à chercher', true],
    folder: ['string', "ne chercher que dans ce dossier de premier niveau, par exemple « savoir » ou « projets »"],
    limit: ['number', 'combien de résultats, 8 par défaut']
  }],
  ['kb_route', "Le plan de lecture : dis ce que tu t'apprêtes à faire (« refaire la page d'accueil puis écrire les textes ») ou pose ta question en entier. Rend, sujet par sujet, les notes à ouvrir dans l'ordre, la partie à lire quand une seule sert, ou un dossier entier. À appeler en début de tâche ou sur une question de fond : il lit les fiches de toute la base, là où kb_search ne compte que des mots. Ensuite, lis avec kb_read et cherche librement avec kb_search. Environ 3 secondes.", {
    question: ['string', "ce que tu vas faire, ou la question, en langage naturel", true]
  }],
  ['kb_read', "Lit une note de la base de connaissance, par son chemin (celui que donnent kb_route, kb_search ou kb_tree). Avec `partie`, ne lit que cette partie d'une longue note : son numéro ou un bout de son titre, tel que kb_route ou kb_search le donnent. Sur un dossier (chemin finissant par /), rend la fiche de chacune de ses notes.", {
    path: ['string', 'le chemin de la note, ou d\'un dossier', true],
    partie: ['string', "le numéro ou un bout du titre de la partie à lire, pour une longue note"]
  }],
  ['kb_write', "Écrit ou réécrit une note de la base de connaissance. Le chemin décide où elle vit : range-la dans un dossier qui existe déjà plutôt que d'en inventer un. Le contenu est du markdown. Écrire sur un chemin existant REMPLACE la note, donc relis-la d'abord avec kb_read si tu veux la compléter. Passe `these`, `contre` et `sert_a` quand tu écris une note neuve : sans eux elle est muette pour la recherche et le routage, personne ne saura ce qu'elle affirme. Une note de savoir/ ou d'outreach/ est une vérité générale : elle ne parle jamais de l'utilisateur ni de ses business, ce qui les concerne va dans projets/<nom>/.", {
    path: ['string', "chemin de la note, par exemple « savoir/negociation.md »", true],
    content: ['string', 'le contenu de la note, en markdown', true],
    title: ['string', 'le titre lisible de la note, avec ses accents'],
    tags: ['array', 'quelques étiquettes, un mot chacune'],
    these: ['string', "ce que la note affirme, en une phrase tranchée"],
    contre: ['string', "le réflexe ordinaire qu'elle contredit"],
    sert_a: ['string', "dans quelle situation de travail l'ouvrir"],
    exception: ['string', "le cas où la note est fausse (facultatif)"]
  }],
  ['kb_link', "Relie deux notes : ajoute un lien [[wiki]] à la fin de la note de départ. C'est ce qui construit le graphe de la base de connaissance. Une note reliée à rien est invisible, donc morte.", {
    from: ['string', 'chemin de la note qui reçoit le lien', true],
    to: ['string', 'chemin de la note vers laquelle pointer', true],
    why: ['string', 'une phrase courte qui dit pourquoi les deux se ressemblent']
  }],
  ['kb_tree', "L'arborescence de la base de connaissance : les dossiers, combien de notes dans chacun, et les notes du dossier demandé. À appeler quand tu ne sais pas encore où quelque chose est rangé.", {
    folder: ['string', "un dossier précis, sinon toute l'arborescence"],
    depth: ['number', 'profondeur affichée, 2 par défaut']
  }],
  ['carnet_ajouter', "Ajoute UNE ligne en bas d'une note du carnet de l'utilisateur (ses listes et ses notes à la main : courses, idées, contacts, livres à lire), sans réécrire le reste. Crée la note si elle n'existe pas. C'est l'outil pour « ajoute du lait à mes courses », « note l'idée … », « garde le mail de … ». Une ligne par appel : pour trois articles, trois appels. Jamais kb_write sur une note du carnet.", {
    note: ['string', "le nom de la note, tel que l'utilisateur le dit : « Courses », « Idées de posts », « Contacts »", true],
    texte: ['string', 'la ligne à ajouter, telle quelle', true],
    case: ['boolean', "vrai pour une case à cocher (un article, une chose à faire), faux pour une simple ligne de texte ; sans valeur, la ligne prend la forme de la note"]
  }],
  ['kb_related', "Les notes voisines d'une note dans le graphe : celles qu'elle cite, celles qui la citent, et ses sœurs de dossier. Sert à rebondir d'une note à l'autre sans repasser par la recherche.", {
    path: ['string', 'le chemin de la note', true],
    limit: ['number', 'combien de voisines par catégorie, 6 par défaut']
  }]
]

/* ------------------------------------------------------------------ */
/* Execution                                                           */
/* ------------------------------------------------------------------ */

const num = v => (v === '' || v == null ? null : Number(v))

/** A note excerpt fits on one line: beyond that, the model pays for filler. */
const oneLine = (s, n = 170) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n)}…` : t
}

const folderList = () => {
  const counts = new Map()
  for (const n of listerNotes()) {
    const d = n.path.includes('/') ? n.path.split('/')[0] : '(racine)'
    counts.set(d, (counts.get(d) || 0) + 1)
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])
}

function renderTree (node, maxDepth, niveau = 0) {
  const out = []
  const indent = '  '.repeat(niveau)
  for (const d of node.dossiers) {
    const total = (function count (x) { return x.notes.length + x.dossiers.reduce((s, y) => s + count(y), 0) })(d)
    out.push(`${indent}${d.nom}/ (${total})`)
    if (niveau + 1 < maxDepth) out.push(...renderTree(d, maxDepth, niveau + 1))
  }
  // Notes are only shown at the last requested level: otherwise the complete tree
  // of a two-hundred-note base fills the model's whole context when it just wanted
  // to know which folders exist.
  if (niveau + 1 >= maxDepth || !node.dossiers.length) {
    for (const n of node.notes) out.push(`${indent}${n.path}`)
  }
  return out
}

/**
 * The catalog the router reads: all the candidate notes with their card, and the
 * parts of the long notes. Beyond MAX_NOTES, the word search takes back its role
 * as a filter and keeps only the closest ones.
 */
function routerCatalog (q) {
  let notes = kb.prepare('SELECT path, title, these, sert_a, size FROM kb_notes ORDER BY path').all()
    .filter(n => estCandidat(n.path))
  if (notes.length > MAX_NOTES) {
    const nearby = new Set(chercher(q, { limit: MAX_NOTES }).map(r => r.path))
    notes = notes.filter(n => nearby.has(n.path))
  }
  for (const n of notes) {
    if (n.size < 12_000) continue
    const corps = lireNote(n.path)?.body || ''
    n.parties = parties(corps).filter(p => p.niveau === 2).map(p => ({ numero: p.numero, titre: p.titre }))
  }
  return notes
}

/**
 * The notes of a folder when `chemin` designates a folder, `null` when it
 * designates a note. A path ending in / is always a folder (empty if absent);
 * without the slash, it is a folder only if there is no note of that name and it
 * contains notes.
 */
function folderNotes (notePath) {
  const trimmed = notePath.replace(/\/+$/, '')
  const listFn = () => { try { return listerNotes(trimmed) } catch { return [] } }
  if (notePath.endsWith('/')) return listFn()
  if (notePath.endsWith('.md')) return null
  let note = ''
  try { note = cheminNote(notePath) } catch {}
  if (note && existe(note)) return null
  const l = listFn()
  return l.length ? l : null
}

export const handlers = {
  kb_search: ({ query, folder, limit }) => {
    const q = String(query || '').trim()
    if (!q) return 'RIEN CHERCHÉ. Donne-moi des mots à chercher.'
    const rows = chercher(q, { limit: Math.min(25, num(limit) || 8), dossier: String(folder || '').trim() || null })
    if (!rows.length) {
      const total = compter()
      if (!total) return "La base de connaissance est vide pour l'instant, il n'y a aucune note à chercher."
      return `Rien qui parle de « ${q} » dans les ${total} notes. Essaie d'autres mots, demande un plan avec kb_route, ou regarde l'arborescence avec kb_tree.`
    }
    // The thesis wins over the excerpt: a passage cut in the middle of a sentence
    // does not say whether the note is worth opening, the note's claim does.
    return rows.map(r => `${r.path} · ${r.title}\n   ${oneLine(r.these || r.extrait)}` +
      (r.partie ? `\n   partie la plus proche : « ${r.partie} »` : '')).join('\n')
  },

  /**
   * The reading plan: the router reads the cards of the whole base and says,
   * subject by subject, what to open. See server/kb/router.js.
   *
   * When Go is unreachable, we fall back on the word search and SAY so: a model
   * that believes it has a plan when it is reading a fallback would take the
   * fallback for a judgment.
   *
   * `brut: true` returns the object instead of the text (measurement bench).
   */
  kb_route: async ({ question, brut }) => {
    const q = String(question || '').trim()
    if (!q) return brut ? null : "RIEN ROUTÉ. Dis-moi ce que tu vas faire, ou pose la question en entier."
    const plan = await planifier(q, routerCatalog(q))
    if (brut) return plan
    if (!plan) {
      const rows = chercher(q, { limit: 5 })
      if (!rows.length) return `Le routeur n'a pas répondu (OpenCode Go injoignable) et la recherche ne trouve rien sur « ${q} ». Regarde kb_tree.`
      return "Le routeur n'a pas répondu (OpenCode Go injoignable). Repli sur la recherche par mots, à vérifier :\n" +
        rows.map(r => `  ${r.path}${r.partie ? ` § « ${r.partie} »` : ''}\n     ${oneLine(r.these || r.extrait, 130)}`).join('\n')
    }
    const blocks = plan.etapes.map((e, i) => {
      const head = `${i + 1}. ${e.sujet || 'Sujet'}`
      if (!e.lire.length) return `${head}\n   rien dans la base pour ce sujet`
      return head + '\n' + e.lire.map(x => x.dossier
        ? `   - le dossier ${x.dossier} en entier (kb_read « ${x.dossier} » pour ses fiches)\n     ${x.pourquoi}`
        : `   - ${x.path}${x.partie ? ` § partie ${x.numero} « ${x.partie} »` : ''} · ${x.title}\n     ${x.pourquoi}`).join('\n')
    })
    return `Plan de lecture pour « ${q} » :\n\n${blocks.join('\n\n')}\n\n` +
      "Ouvre dans l'ordre avec kb_read (avec `partie` quand elle est donnée). Arrête-toi quand tu as ce qu'il faut ; cherche le reste avec kb_search."
  },

  kb_read: ({ path, partie }) => {
    const notePath = String(path || '').trim()
    /*
     * A folder: the card of each note, not their body. That is what the plan means
     * by "read the folder": knowing what it contains in order to open the right
     * note, without swallowing twenty notes at once.
     */
    const folderRows = folderNotes(notePath)
    if (folderRows) {
      const notes = folderRows
      if (!notes.length) return `Aucun dossier « ${notePath} » dans la base. Regarde kb_tree.`
      return `Dossier ${notePath.replace(/\/?$/, '/')} : ${notes.length} note(s).\n\n` + notes.map(f => {
        const n = lireNote(f.path)
        return `${f.path} · ${n?.title || ''}\n   ${oneLine(n?.these || '', 160)}` +
          (n?.sert_a ? `\n   quand s'en servir : ${oneLine(n.sert_a, 140)}` : '')
      }).join('\n')
    }
    const n = lireNote(notePath)
    if (!n) return `Aucune note à « ${path} ». Cherche-la avec kb_search, ou regarde kb_tree.`
    const { entrants } = liensDe(n.path)
    // The orientation lines come BEFORE the body, and "contre" is announced as a
    // warning: a model that reads the ordinary reflex just before the text can no
    // longer serve it again without noticing.
    const header = [
      `# ${n.title}`,
      `chemin : ${n.path}`,
      n.these ? `ce qu'elle affirme : ${n.these}` : '',
      n.contre ? `ATTENTION, elle contredit ceci : ${n.contre}` : '',
      n.sert_a ? `quand s'en servir : ${n.sert_a}` : '',
      // The exception comes AFTER the thesis, never before: it only holds for
      // whoever has already read what the note claims, and its role is to prevent
      // applying it without looking at the situation.
      n.exception ? `mais elle est FAUSSE dans ce cas : ${n.exception}` : '',
      n.tags.length ? `étiquettes : ${n.tags.join(', ')}` : '',
      n.source ? `source : ${n.source}` : '',
      entrants.length ? `citée par : ${entrants.map(e => e.path).join(', ')}` : ''
    ].filter(Boolean).join('\n')
    const toc = () => parties(n.body).filter(p => p.niveau === 2).map(p => `  ${p.numero}. ${p.titre}`).join('\n')
    if (String(partie ?? '').trim()) {
      const p = extrairePartie(n.body, partie)
      if (!p) return `${header}\n\nAucune partie « ${partie} » dans cette note. Ses parties :\n${toc() || '  (aucune, la note se lit en entier)'}`
      return `${header}\npartie lue : ${p.parent ? `${p.parent} › ` : ''}${p.titre} (le reste de la note n'est pas affiché)\n\n${p.texte}`
    }
    /*
     * A long note read in full costs a lot (the masterclass: 35 000 tokens). We
     * still return it, but its table of contents goes first, so that next time the
     * model asks for the only useful part.
     */
    const plan = n.size >= 20_000 && toc() ? `\nnote longue, ses parties (kb_read avec \`partie\` pour n'en lire qu'une) :\n${toc()}` : ''
    return `${header}${plan}\n\n${n.body.trim()}`
  },

  /**
   * Writing is deliberately simple: one path, one content.
   *
   * No automatic merge with what exists. A model that believes it is completing a
   * note when it is replacing it destroys knowledge in silence, and it is
   * unrecoverable since nobody re-reads a base note every day. The tool description
   * therefore explicitly says to re-read first, and the answer recalls what it has
   * just overwritten.
   */
  kb_write: async ({ path, content, title, tags, these, contre, sert_a, exception }, ctx) => {
    const brut = String(path || '').trim()
    if (!brut) return "RIEN ÉCRIT. Il me faut un chemin, par exemple « savoir/negociation.md »."
    let notePath
    try { notePath = cheminNote(brut); resoudre(notePath) } catch (e) { return `RIEN ÉCRIT. ${e.message}` }

    const corps = String(content ?? '').trim()
    if (!corps) return "RIEN ÉCRIT. Une note vide n'apprend rien à personne."

    // A NEW note that talks about a project is born in projets/<nom>/memory or /data.
    const requested = notePath
    notePath = await cheminRange(notePath, { title, these, corps })

    const previous = lireNote(notePath)
    const stateBefore = etatNote(notePath)

    const labelList = Array.isArray(tags)
      ? tags.map(t => String(t).trim()).filter(Boolean)
      : String(tags || '').split(/[,\s]+/).filter(Boolean)

    const n = ecrireNote(notePath, {
      title: String(title || '').trim() || undefined,
      body: corps,
      tags: labelList.length ? labelList : undefined,
      // The orientation fields go through the write: without them, a note would be
      // born mute for the search and the routing.
      these: String(these || '').trim() || undefined,
      contre: String(contre || '').trim() || undefined,
      sert_a: String(sert_a || '').trim() || undefined,
      exception: String(exception || '').trim() || undefined,
      source: 'agent'
    })
    indexerNote(n.path)
    completerPlusTard(n.path)
    // The shared history: the old note comes back with Ctrl+Z, or the new one disappears.
    noterNote(n.path, stateBefore, etatNote(n.path))
    const project = projetDe(n.path)
    if (project) { try { majBoussoleProjet(project) } catch {} }
    const relocation = notePath !== requested ? ` Rangée dans le projet ${project} (demandé : ${requested}).` : ''
    return (previous
      ? `Note « ${n.title} » réécrite dans ${n.path}. L'ancienne version de ${previous.body.trim().length} caractères est remplacée.`
      : `Note « ${n.title} » créée dans ${n.path}, ${corps.length} caractères. Pense à la relier à une note voisine avec kb_link, sinon personne ne la retrouvera.`) + relocation
  },

  kb_link: ({ from, to, why }, ctx) => {
    const fromPath = String(from || '').trim()
    const toPath = String(to || '').trim()
    const a = lireNote(fromPath)
    if (!a) return `Aucune note à « ${fromPath} », rien de relié.`
    const b = lireNote(toPath)
    if (!b) return `Aucune note à « ${toPath} », rien de relié.`
    if (a.path === b.path) return "Une note ne se relie pas à elle-même."

    // We quote the TITLE and not the path: that is what is read in the note text,
    // and the index knows how to resolve a link written with the full accented title.
    const linkMark = `[[${b.title}]]`
    if (a.body.includes(linkMark) || a.body.includes(`[[${b.path.replace(/\.md$/, '')}]]`)) {
      return `« ${a.title} » pointait déjà vers « ${b.title} », rien à ajouter.`
    }
    const line = `\n\nVoir aussi ${linkMark}${why ? ` : ${String(why).trim()}` : ''}\n`
    const stateBefore = etatNote(a.path)
    const n = ecrireNote(a.path, { body: `${a.body.trimEnd()}${line}` })
    indexerNote(n.path)
    noterNote(n.path, stateBefore, etatNote(n.path))
    for (const p of new Set([projetDe(a.path), projetDe(b.path)])) { if (p) { try { majBoussoleProjet(p) } catch {} } }
    return `« ${a.title} » pointe maintenant vers « ${b.title} »${why ? ` (${String(why).trim()})` : ''}.`
  },

  /* One line at the end of a notebook note: the gesture kb_write could not do
     without rewriting (and once erasing) the whole note. */
  carnet_ajouter: ({ note, texte, case: box }) => {
    try {
      const r = ajouterLigne({ note, texte, case: typeof box === 'boolean' ? box : (box === 'true' ? true : box === 'false' ? false : undefined) })
      publier('kb', { carnet: r.note.path })
      return r.message
    } catch (e) {
      return `RIEN AJOUTÉ. ${e.message}.`
    }
  },

  kb_tree: ({ folder, depth }) => {
    const total = compter()
    if (!total) return "La base de connaissance est vide : aucune note pour l'instant."
    const dossier = String(folder || '').trim()
    if (dossier && !existe(dossier)) {
      return `Aucun dossier « ${dossier} ». Dossiers existants : ${folderList().map(([d, n]) => `${d} (${n})`).join(', ')}`
    }
    const notes = listerNotes(dossier || '')
    const tree = arborescence(notes.map(n => ({ ...n })))
    const lines = renderTree(tree, Math.max(1, Math.min(5, num(depth) || 2)))
    return `${total} note(s) dans la base${dossier ? `, ${notes.length} sous ${dossier}` : ''} :\n${lines.join('\n')}`
  },

  kb_related: ({ path, limit }) => {
    const notePath = String(path || '').trim()
    const n = lireNote(notePath)
    if (!n) return `Aucune note à « ${notePath} ».`
    const max = Math.max(1, Math.min(20, num(limit) || 6))
    const v = voisines(n.path, { limit: max })
    const section = (titre, list) => (list.length
      ? `${titre} :\n${list.slice(0, max).map(x => `  ${x.path} · ${x.title}`).join('\n')}`
      : null)
    const out = [
      section('Elle cite', v.sortants),
      section('Elle est citée par', v.entrants),
      section('Dans le même dossier', v.dossier)
    ].filter(Boolean)
    if (!out.length) return `« ${n.title} » n'a aucune voisine : elle est seule dans son dossier et personne ne la cite. C'est une orpheline, relie-la avec kb_link.`
    return `Autour de « ${n.title} » (${n.path}) :\n${out.join('\n')}`
  }
}

/** Readable label displayed live in the chat while the tool runs. */
export const labels = {
  kb_route: 'fait lire la base par le routeur',
  kb_search: 'fouille la base de connaissance',
  kb_read: 'lit une note',
  kb_write: 'écrit une note',
  kb_link: 'relie deux notes',
  kb_tree: 'parcourt la base de connaissance',
  kb_related: 'regarde les notes voisines',
  carnet_ajouter: 'écrit dans le carnet'
}

/** The tools that write: the interface refreshes only after those. */
export const writers = ['kb_write', 'kb_link', 'carnet_ajouter']

/* The routes need to reindex without going through an agent tool. */
export { reindexer }
