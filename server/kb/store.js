import {
  mkdirSync, readdirSync, readFileSync, writeFileSync, statSync, rmSync, renameSync, existsSync
} from 'node:fs'
import { dirname, resolve, join, sep, extname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The file layer of the knowledge base.
 *
 * The source of truth is a FOLDER OF REAL MARKDOWN FILES, never the SQLite
 * database. This is the point that decides the whole architecture: an LLM knows how to open
 * a folder, read a .md and write one; it does not know how to query a database
 * it does not have at hand. The index (kb/index.js) is a VIEW reconstructible
 * at any time from these files, and if the two diverge it is the disk
 * that is right.
 *
 * The relative path is a note's key, not a numeric identifier. A
 * path reads, guesses, is cited in a conversation and survives a
 * rebuild of the index.
 */

const here = dirname(fileURLToPath(import.meta.url))
export const KB_ROOT = process.env.AGENDA_KB || resolve(here, '../../data/kb')
mkdirSync(KB_ROOT, { recursive: true })

/*
 * The notes MADE by the code, to be told apart from those the user writes:
 * each project's compass (projets/<nom>/boussole.md, see projects.js).
 *
 * They are derived from the others, so they take part in nothing that is
 * computed ON the corpus: neither weaving (a derived note has no these of its own),
 * nor automatic recall, nor sorting. Each computation asks `estGeneree`.
 */
export const estGeneree = p => /^projets\/[^/]+\/boussole\.md$/.test(p)

/**
 * The directory-traversal lock.
 *
 * A knowledge base write can come from a model, hence from a path
 * it made itself from a dictated sentence. Without this guardrail,
 * a `../../.env` or an absolute path would leave data/kb and overwrite a
 * server file. We resolve first, we compare NEXT to the real prefix:
 * checking for ".." in the string is not enough, a symbolic link
 * or an exotic encoding would slip through.
 */
export function resoudre (rel) {
  const brut = String(rel ?? '').trim()
  if (!brut) throw new Error('chemin vide')
  if (brut.includes('\0')) throw new Error('chemin invalide')
  const abs = resolve(KB_ROOT, brut)
  if (abs !== KB_ROOT && !abs.startsWith(KB_ROOT + sep)) {
    throw new Error(`chemin hors de la knowledge base : ${brut}`)
  }
  return abs
}

/** A file's relative path, always with forward slashes, even under Windows. */
export const relatif = abs => abs.slice(KB_ROOT.length + 1).split(sep).join('/')

/**
 * A file name readable by a machine AND by a human.
 *
 * Accents and spaces disappear from the PATH, never from the title: a
 * path without accent is typed without error, cited in a shell command and
 * compared without surprise, whereas the title keeps the full French in the
 * frontmatter. This is also what makes a link [[Résumé actionable]] resolvable
 * to resume-actionable.md.
 */
export function slug (s) {
  return String(s ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'note'
}

/**
 * A note's path, normalized: folders and name in slug, .md extension forced.
 *
 * A ".." segment is REFUSED and not silently cleaned. The difference
 * counts: cleaning would turn "../../secrets.md" into a note placed in
 * an absurd folder, which the model would believe it wrote in the right place and
 * would never find again. An explicit error, however, tells it to correct
 * its path, and this is also what a human wants to read.
 */
export function cheminNote (rel) {
  const brut = String(rel ?? '').trim()
  if (brut.startsWith('/') || /^[A-Za-z]:/.test(brut)) throw new Error(`chemin absolu refusé : ${brut}`)
  const parts = brut.split('/').filter(p => p && p !== '.')
  if (!parts.length) throw new Error('chemin vide')
  if (parts.some(p => p === '..')) throw new Error(`chemin hors de la knowledge base : ${brut}`)
  const nom = parts.pop().replace(/\.md$/i, '')
  return [...parts.map(slug), `${slug(nom)}.md`].join('/')
}

/* ------------------------------------------------------------------ */
/* Frontmatter                                                        */
/* ------------------------------------------------------------------ */
/*
 * A minimal YAML written by hand rather than a dependency.
 *
 * We store only six keys, all flat except `tags` which is a list of
 * words. A real YAML parser would bring anchors, multiline blocks and
 * typed dates, that is three more ways to make fail the reading
 * of a note written by hand by a model. What we do not understand
 * is ignored, never an error: a malformed note must stay readable.
 */

const KEYS = ['title', 'type', 'pinned', 'tags', 'created', 'updated', 'source']

/*
 * The fields that WEAVING writes, and that any rewrite must keep.
 *
 * They are distinct from the five above because they do not come from
 * the caller but from the computation: `these`, `contre` and `sert_a` say what the note
 * asserts, `exception` says when it is false, `tisse` dates the pass.
 *
 * The write order follows the read order: identify, then orient, then
 * date the work.
 */
const WEAVE_KEYS = ['these', 'contre', 'sert_a', 'exception', 'tisse']

function parseList (v) {
  const s = String(v || '').trim()
  if (!s) return []
  const inner = s.match(/^\[(.*)\]$/)
  return (inner ? inner[1] : s).split(',').map(x => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean)
}

export function parseFrontmatter (texte) {
  const src = String(texte ?? '').replace(/\r\n/g, '\n')
  const m = src.match(/^---\n([\s\S]*?)\n---\n?/)
  if (!m) return { meta: {}, body: src.replace(/^\uFEFF/, '') }

  const meta = {}
  let currentList = null
  for (const ligne of m[1].split('\n')) {
    // A YAML list over several lines: "tags:" then "- business".
    const bullet = ligne.match(/^\s*-\s+(.*)$/)
    if (bullet && currentList) { meta[currentList].push(bullet[1].trim().replace(/^["']|["']$/g, '')); continue }
    const kv = ligne.match(/^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/)
    if (!kv) continue
    const [, key, value] = kv
    if (key === 'tags') {
      meta.tags = parseList(value)
      currentList = value.trim() ? null : 'tags'
      continue
    }
    currentList = null
    meta[key] = value.trim().replace(/^["']|["']$/g, '')
  }
  return { meta, body: src.slice(m[0].length) }
}

/** A value that contains a colon would break the re-reading: we quote it. */
const quote = v => (/[:#\n]/.test(String(v)) ? `"${String(v).replace(/"/g, "'")}"` : String(v))

/*
 * The frontmatter lines this code does not know (`modifie:`, `version:`,
 * a hand-made list...), verbatim, continuation lines included. A rewrite
 * carries them over: dropping what we do not understand would erase, in
 * silence, what a human or another tool wrote there.
 */
export function lignesInconnues (texte) {
  const m = String(texte ?? '').replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---/)
  if (!m) return []
  const known = new Set([...KEYS, ...WEAVE_KEYS])
  const out = []
  let keep = false
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([A-Za-z_][A-Za-z0-9_-]*)\s*:/)
    if (kv) keep = !known.has(kv[1])
    if (keep) out.push(line)
  }
  return out
}

export function serialiserFrontmatter (meta, extra = []) {
  const lines = []
  for (const key of [...KEYS, ...WEAVE_KEYS]) {
    const v = meta[key]
    if (v == null || v === '') continue
    if (key === 'tags') {
      if (!v.length) continue
      lines.push(`tags: [${v.map(t => quote(t)).join(', ')}]`)
      continue
    }
    lines.push(`${key}: ${quote(v)}`)
  }
  lines.push(...extra)
  return `---\n${lines.join('\n')}\n---\n`
}

const currentStamp = () => new Date().toISOString().slice(0, 19).replace('T', ' ')

/* ------------------------------------------------------------------ */
/* Reading                                                            */
/* ------------------------------------------------------------------ */

/** All the .md of the base, relative path, modification date and size. */
export function listerNotes (subfolder = '') {
  const start = subfolder ? resoudre(subfolder) : KB_ROOT
  const out = []
  const walk = dir => {
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      // The technical folders are not knowledge: indexing them
      // would fill the graph with noise nobody will ever read.
      if (e.name.startsWith('.') || e.name === 'node_modules') continue
      const abs = join(dir, e.name)
      if (e.isDirectory()) { walk(abs); continue }
      if (extname(e.name).toLowerCase() !== '.md') continue
      const st = statSync(abs)
      out.push({ path: relatif(abs), mtime: Math.floor(st.mtimeMs), size: st.size })
    }
  }
  walk(start)
  return out.sort((a, b) => a.path.localeCompare(b.path))
}

export const existe = rel => { try { return existsSync(resoudre(rel)) } catch { return false } }

/** A full note, as it is ON DISK. Nothing goes through the index. */
export function lireNote (rel) {
  const abs = resoudre(rel)
  if (!existsSync(abs) || !statSync(abs).isFile()) return null
  const brut = readFileSync(abs, 'utf8')
  const { meta, body } = parseFrontmatter(brut)
  const st = statSync(abs)
  const chemin = relatif(abs)
  return {
    path: chemin,
    // A note without a title still keeps a readable name: the file name.
    // Without that, the graph would show empty, unreadable nodes.
    title: meta.title || basename(chemin, '.md').replace(/-/g, ' '),
    tags: Array.isArray(meta.tags) ? meta.tags : parseList(meta.tags),
    created: meta.created || '',
    updated: meta.updated || '',
    source: meta.source || '',
    // The three orientation fields: what the
    // note asserts, the ordinary reflex it contradicts, and when to open it.
    // They are what lets an LLM choose what to read without having to read.
    these: meta.these || '',
    contre: meta.contre || '',
    sert_a: meta.sert_a || '',
    // The case where the note is FALSE. A rule that carries its own flaw can no longer
    // be applied mechanically: whoever reads it must first check
    // that they are not in the exception, hence look at the real situation.
    exception: meta.exception || '',
    tisse: meta.tisse || '',
    // The notebook (carnet/): the kind of note ("dessin", "carte", or nothing
    // for text and checklists) and whether it is pinned at the top.
    type: meta.type || '',
    pinned: meta.pinned === 'true',
    body,
    raw: brut,
    mtime: Math.floor(st.mtimeMs),
    size: st.size
  }
}

/* ------------------------------------------------------------------ */
/* Writing                                                            */
/* ------------------------------------------------------------------ */

/**
 * Writes a note, keeping its birth date.
 *
 * `created` is reread from the existing file before writing: a rewrite
 * by a model must not make a two-year-old note younger, otherwise any sort by
 * age becomes wrong on the agent's first pass.
 */
export function ecrireNote (rel, { title, body = '', tags, source, created, these, contre, sert_a, exception, type, pinned } = {}) {
  const chemin = cheminNote(rel)
  const abs = resoudre(chemin)
  const oldNote = existsSync(abs) ? lireNote(chemin) : null
  const meta = {
    title: title ?? oldNote?.title ?? basename(chemin, '.md').replace(/-/g, ' '),
    tags: tags ?? oldNote?.tags ?? [],
    // `created` is only accepted at birth, and never on a note that
    // already exists: this is what lets the import give a vault note back
    // its real date, without a rewrite being able to falsify it afterwards.
    created: oldNote?.created || created || currentStamp(),
    updated: currentStamp(),
    source: source ?? oldNote?.source ?? '',
    /*
     * The weaving fields SURVIVE the rewrite, and that is the whole point of
     * these five lines.
     *
     * They went up in smoke on each kb_write: `serialiserFrontmatter` only
     * knew the five keys above, so rewriting a note made it
     * lose its orientation. The model that reread it afterwards found it
     * mute, and the note disappeared from the routing.
     * The damage was invisible, nobody rereads a note every day.
     *
     * A caller can SET them by passing them (a new note was born without
     * `these`, which made it mute from birth), otherwise we carry over those
     * of the old version. `tisse` follows the same rule: a rewrite must not
     * make a weaving older than itself younger.
     */
    these: these ?? oldNote?.these ?? '',
    contre: contre ?? oldNote?.contre ?? '',
    sert_a: sert_a ?? oldNote?.sert_a ?? '',
    exception: exception ?? oldNote?.exception ?? '',
    tisse: oldNote?.tisse || '',
    // Same survival rule for the notebook keys: a model that rewrites a
    // checklist through kb_write must not unpin it or turn a drawing into text.
    type: type ?? oldNote?.type ?? '',
    pinned: (pinned ?? oldNote?.pinned) ? 'true' : ''
  }
  mkdirSync(dirname(abs), { recursive: true })
  const texte = String(body ?? '')
  writeFileSync(abs, serialiserFrontmatter(meta, oldNote ? lignesInconnues(oldNote.raw) : []) + (texte.startsWith('\n') ? texte : `\n${texte}`), 'utf8')
  return lireNote(chemin)
}

/** Moves or renames a note. Missing folders are created along the way. */
export function deplacerNote (sourcePath, destPath) {
  const src = resoudre(sourcePath)
  const target = cheminNote(destPath)
  const dst = resoudre(target)
  if (!existsSync(src)) return null
  if (existsSync(dst)) throw new Error(`« ${target} » existe déjà`)
  mkdirSync(dirname(dst), { recursive: true })
  renameSync(src, dst)
  return lireNote(target)
}

export function supprimerNote (rel) {
  const abs = resoudre(rel)
  if (!existsSync(abs)) return false
  rmSync(abs)
  return true
}

export function creerDossier (rel) {
  const abs = resoudre(String(rel).split('/').filter(Boolean).map(slug).join('/'))
  mkdirSync(abs, { recursive: true })
  return relatif(abs)
}

/* ------------------------------------------------------------------ */
/* Tree                                                               */
/* ------------------------------------------------------------------ */

/**
 * The full tree, nested folders.
 *
 * It is built from the flat list of notes rather than by rereading the
 * disk a second time: a folder with no note has nothing to show, and
 * displaying it would give a column of empty branches.
 */
export function arborescence (notes = listerNotes()) {
  const root = { nom: '', chemin: '', dossiers: [], notes: [] }
  const index = new Map([['', root]])
  const folderFor = chemin => {
    if (index.has(chemin)) return index.get(chemin)
    const cut = chemin.lastIndexOf('/')
    const parent = folderFor(cut < 0 ? '' : chemin.slice(0, cut))
    const node = { nom: chemin.slice(cut + 1), chemin, dossiers: [], notes: [] }
    parent.dossiers.push(node)
    index.set(chemin, node)
    return node
  }
  for (const n of notes) {
    const cut = n.path.lastIndexOf('/')
    folderFor(cut < 0 ? '' : n.path.slice(0, cut)).notes.push(n)
  }
  const sortTree = d => {
    d.dossiers.sort((a, b) => a.nom.localeCompare(b.nom))
    d.notes.sort((a, b) => a.path.localeCompare(b.path))
    d.dossiers.forEach(sortTree)
    return d
  }
  return sortTree(root)
}

/* ------------------------------------------------------------------ */
/* A note's links                                                     */
/* ------------------------------------------------------------------ */

/**
 * The outgoing links of a text: the [[wiki]] and the http addresses.
 *
 * The wiki format accepts three forms that Obsidian really produces:
 * [[note]], [[folder/note|label]] and [[note#section]]. We keep the RAW
 * target here, without looking for which file it corresponds to: the resolution
 * needs to know all the notes, so it belongs to the index. The
 * links inside a code block are set aside, otherwise a syntax example
 * would become an edge of the graph.
 */
export function extraireLiens (texte) {
  const cleaned = String(texte ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
  const wiki = []
  const seen = new Set()
  for (const m of cleaned.matchAll(/\[\[([^\][|#]+)(?:#[^\][|]*)?(?:\|([^\][]*))?\]\]/g)) {
    const target = m[1].trim()
    if (!target || seen.has(target.toLowerCase())) continue
    seen.add(target.toLowerCase())
    wiki.push({ brut: target, libelle: (m[2] || '').trim() })
  }
  const http = []
  const seenUrls = new Set()
  for (const m of cleaned.matchAll(/https?:\/\/[^\s<>)"'\]]+/g)) {
    const url = m[0].replace(/[.,;:]+$/, '')
    if (seenUrls.has(url)) continue
    seenUrls.add(url)
    http.push(url)
  }
  return { wiki, http }
}

/* ------------------------------------------------------------------ */
/* Parts                                                              */
/* ------------------------------------------------------------------ */

/**
 * The parts of a note, split on its level 2 and 3 subheadings.
 *
 * A 137 KB note (the SEO masterclass) costs 35,000 tokens to read in
 * full, whereas a question about robots.txt only asks for part
 * 03.4. The split serves twice: the index searches part by part to
 * say WHICH part to open, and kb_read returns only one.
 *
 * Each part goes from its subheading to the next, whatever its level:
 * it is the finest unit, the one the index searches. `numero` counts the
 * level 2 ones only ("part 3" = the third ##), which is what a reader and
 * the router cite. Code headings (```) do not count.
 */
export function parties (body) {
  const lines = String(body ?? '').split('\n')
  const out = []
  let inCode = false
  let h2 = 0
  let parent = ''
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i])) { inCode = !inCode; continue }
    if (inCode) continue
    const m = lines[i].match(/^(#{2,3})\s+(.+?)\s*#*\s*$/)
    if (!m) continue
    const niveau = m[1].length
    const titre = m[2].trim()
    if (niveau === 2) { h2++; parent = titre }
    out.push({ niveau, titre, numero: h2, parent: niveau === 3 ? parent : '', ligne: i })
  }
  for (let k = 0; k < out.length; k++) {
    const end = k + 1 < out.length ? out[k + 1].ligne : lines.length
    out[k].corps = lines.slice(out[k].ligne + 1, end).join('\n').trim()
  }
  return out
}

/**
 * The text of a part, designated by its number ("3", the third ##) or
 * by a bit of its title ("robots", "03.4", "Réciprocité").
 *
 * A level 2 part also returns its sub-parts: you read a chapter, not
 * its hat alone. Returns `null` when nothing matches, so that the caller
 * can list the existing parts instead of returning emptiness.
 */
export function extrairePartie (body, partie) {
  const list = parties(body)
  const wanted = String(partie ?? '').trim()
  if (!wanted || !list.length) return null
  const lines = String(body).split('\n')
  let k = -1
  if (/^\d+$/.test(wanted)) {
    k = list.findIndex(p => p.niveau === 2 && p.numero === Number(wanted))
  }
  if (k < 0) {
    const s = slug(wanted)
    k = list.findIndex(p => slug(p.titre) === s)
    if (k < 0) k = list.findIndex(p => slug(p.titre).includes(s))
  }
  if (k < 0) return null
  const p = list[k]
  const nextPart = list.slice(k + 1).find(x => x.niveau <= p.niveau)
  const end = nextPart ? nextPart.ligne : lines.length
  return { ...p, texte: lines.slice(p.ligne, end).join('\n').trim() }
}
/* ------------------------------------------------------------------ */
/* The TLDR block                                                      */
/* ------------------------------------------------------------------ */

/*
 * The TLDR of a knowledge note lives at the TOP of its body, between two
 * HTML comments, like the weaving block:
 *
 *   <!-- tldr -->
 *   ...markdown under a minute of reading...
 *   <!-- /tldr -->
 *
 * In the body rather than the frontmatter: it is several lines of markdown
 * (a table, a list, a quote), which the flat frontmatter cannot hold, and a
 * model opening the file reads it first. The screen shows it in colour and
 * hides it from the full note. A rewrite that drops it is not a loss: the
 * card job (card.js) writes it again.
 */
const TLDR_RE = /^\s*<!--\s*tldr\s*-->\n?([\s\S]*?)\n?<!--\s*\/tldr\s*-->\s*/

/** `{ tldr, reste }`: the TLDR markdown (empty if none) and the body without it. */
export function separerTldr (body) {
  const src = String(body ?? '')
  const m = src.match(TLDR_RE)
  if (!m) return { tldr: '', reste: src }
  return { tldr: m[1].trim(), reste: src.slice(m[0].length) }
}

/** The body with this TLDR at its top, replacing any previous one. */
export function avecTldr (body, tldr) {
  const { reste } = separerTldr(body)
  const t = String(tldr ?? '').trim()
  if (!t) return reste
  return `<!-- tldr -->\n${t}\n<!-- /tldr -->\n\n${reste.replace(/^\n+/, '')}`
}
