import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync, existsSync, statSync, readdirSync } from 'node:fs'
import { dirname, resolve, join, extname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * File storage: where the binary lives.
 *
 * A file is never stored under its original name but under the fingerprint of
 * its content. Two intended consequences: sending the same image twice stores
 * only one file, and no name coming from the browser ends up in a path on
 * disk ("../../.env" as a filename would otherwise be a wide-open door).
 * The disk only knows fingerprints.
 */

const here = dirname(fileURLToPath(import.meta.url))
export const FILES_DIR = process.env.AGENDA_FILES || resolve(here, '../data/files')
mkdirSync(FILES_DIR, { recursive: true })

/* Ten megabytes. Beyond that it is no longer a to-do app image but a file      */
/* transfer, and the base serves a phone on 4G.                                  */
export const TAILLE_MAX = Number(process.env.AGENDA_UPLOAD_MAX || 10 * 1024 * 1024)

/**
 * The accepted types, and nothing else.
 *
 * The list is allow- and not deny-based: an unknown type is refused, otherwise
 * every new executable format would have to be thought of in advance. SVG is
 * deliberately absent, it is XML that can carry a script and that we would serve
 * from our own domain.
 */
export const TYPES = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/heic': 'heic',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'text/csv': 'csv',
  'text/html': 'html',
  'application/json': 'json',
  'application/zip': 'zip',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.oasis.opendocument.text': 'odt',
  'application/vnd.oasis.opendocument.spreadsheet': 'ods'
}

export const typeAccepte = mime => Boolean(TYPES[normaliserMime(mime)])
export const estImage = mime => String(mime || '').startsWith('image/')

/** The MIME type without its charset parameter, and lowercased. */
export function normaliserMime (mime) {
  return String(mime || '').split(';')[0].trim().toLowerCase()
}

/**
 * The file's real type, read from its first bytes.
 *
 * The browser announces a type, but that is a declaration: it can be missing
 * (drag-and-drop from some applications) or wrong. Signatures do not lie, so we
 * prefer them as soon as we recognize one.
 */
export function sniffMime (buf, declare = '') {
  if (!buf || buf.length < 12) return normaliserMime(declare)
  const b = buf
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif'
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  if (b.toString('ascii', 4, 8) === 'ftyp') {
    const brand = b.toString('ascii', 8, 12)
    if (brand.startsWith('avif') || brand.startsWith('avis')) return 'image/avif'
    if (brand.startsWith('heic') || brand.startsWith('heix') || brand.startsWith('mif1')) return 'image/heic'
  }
  if (b.toString('ascii', 0, 4) === '%PDF') return 'application/pdf'
  // A docx or an xlsx is a zip: the signature cannot tell them apart, so we
  // keep what the browser announces when it announces something
  // known, and fall back to zip otherwise.
  if (b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05)) {
    const d = normaliserMime(declare)
    return TYPES[d] && d !== 'application/zip' ? d : 'application/zip'
  }
  return normaliserMime(declare)
}

/* ------------------------------------------------------------------ */
/* Image dimensions, read from the headers                            */
/* ------------------------------------------------------------------ */
/* Four formats, four headers, about forty lines. An image                    */
/* decoding dependency weighs several megabytes and compiles                  */
/* native code, for a piece of information we only seek at upload and that    */
/* fits in the first twenty bytes of the file.                                */
/*                                                                            */
/* The dimensions serve the front: without them, a grid of thumbnails         */
/* jumps as the images arrive.                                                */

export function imageSize (buf) {
  if (!buf || buf.length < 16) return {}
  try {
    if (buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
    }
    if (buf.toString('ascii', 0, 3) === 'GIF') {
      return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) }
    }
    if (buf[0] === 0xff && buf[1] === 0xd8) return jpegSize(buf)
    if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return webpSize(buf)
  } catch { /* truncated header: no dimensions, never an error */ }
  return {}
}

/**
 * JPEG does not carry its dimensions at a fixed position: you have to walk the
 * segments up to the start-of-frame (SOF). So we jump from length to
 * length, skipping the table segments (C4, C8, CC) that carry the same
 * prefix as the frames.
 */
function jpegSize (buf) {
  let i = 2
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue }
    const marker = buf[i + 1]
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) }
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd9)) { i += 2; continue }
    i += 2 + buf.readUInt16BE(i + 2)
  }
  return {}
}

/** WebP has three container variants, and each one stores its size elsewhere. */
function webpSize (buf) {
  const chunk = buf.toString('ascii', 12, 16)
  if (chunk === 'VP8X') {
    return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) }
  }
  if (chunk === 'VP8 ') {
    return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff }
  }
  if (chunk === 'VP8L') {
    const b0 = buf[21]; const b1 = buf[22]; const b2 = buf[23]; const b3 = buf[24]
    return {
      width: 1 + (((b1 & 0x3f) << 8) | b0),
      height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6))
    }
  }
  return {}
}

/* ------------------------------------------------------------------ */
/* The disk                                                           */
/* ------------------------------------------------------------------ */

/** A readable original name, without path or control character. */
export function nomPropre (filename, mime) {
  const cleaned = basename(String(filename || '').replace(/\\/g, '/')).replace(/[\x00-\x1f\x7f]/g, '').trim()
  if (cleaned && cleaned !== '.' && cleaned !== '..') return cleaned.slice(0, 120)
  const ext = TYPES[normaliserMime(mime)] || 'bin'
  return `fichier.${ext}`
}

/**
 * Writes the binary and returns its fingerprint, its type and its size.
 *
 * The file already exists? We do not rewrite it: `dedup` tells the caller.
 */
export function ecrireFichier (buf, { name = '', mime = '' } = {}) {
  if (!buf || !buf.length) throw new Error('fichier vide')
  if (buf.length > TAILLE_MAX) {
    throw Object.assign(new Error(`Fichier trop lourd : ${Math.round(buf.length / 1024)} ko, le plafond est ${Math.round(TAILLE_MAX / 1024)} ko.`), { code: 'trop_lourd' })
  }
  const actual = sniffMime(buf, mime)
  if (!typeAccepte(actual)) {
    throw Object.assign(new Error(`Type de fichier refusé : ${actual || 'inconnu'}.`), { code: 'type_refuse' })
  }

  const hash = createHash('sha256').update(buf).digest('hex')
  const ext = TYPES[actual]
  // Two levels of subfolder: a flat directory of several thousand
  // entries becomes painful to list the day you want to look inside.
  const rel = join(hash.slice(0, 2), `${hash}.${ext}`)
  const abs = join(FILES_DIR, rel)
  const dedup = existsSync(abs)
  if (!dedup) {
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, buf)
  }

  const dims = estImage(actual) ? imageSize(buf) : {}
  return {
    hash,
    path: rel,
    size: buf.length,
    mime: actual,
    name: nomPropre(name, actual),
    width: dims.width ?? null,
    height: dims.height ?? null,
    dedup
  }
}

/**
 * The absolute path of a file from its fingerprint, or null if it does not
 * exist. The fingerprint is checked (64 hex digits) before touching the disk:
 * nothing coming from the network ends up in a path.
 */
export function cheminAbsolu (hash) {
  const h = String(hash || '').toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(h)) return null
  const directory = join(FILES_DIR, h.slice(0, 2))
  if (!existsSync(directory)) return null
  const filename = readdirSync(directory).find(f => f.startsWith(`${h}.`))
  if (!filename) return null
  const abs = join(directory, filename)
  return statSync(abs).isFile() ? abs : null
}

/** The MIME type of a stored file, deduced from its extension. */
const mimeFromExtension = ext => Object.keys(TYPES).find(m => TYPES[m] === ext) || 'application/octet-stream'

/** Readable size: 340 ko, 2.4 Mo. The disk counts in bytes, not the eye. */
export function tailleLisible (n) {
  const o = Number(n) || 0
  if (o < 1024) return `${o} o`
  if (o < 1024 * 1024) return `${Math.round(o / 1024)} ko`
  return `${(o / (1024 * 1024)).toFixed(1).replace('.', ',')} Mo`
}

/* ------------------------------------------------------------------ */
/* The routes                                                         */
/* ------------------------------------------------------------------ */

/**
 * Mounts file upload and read on the already-authenticated `/api` router.
 * `express` is passed as an argument rather than imported: the module then
 * depends on nothing, and is tested on a throwaway application.
 *
 * Nothing is written to the database: the file exists, the caller (a note, a row)
 * keeps the returned url.
 */
export function monterFichiers (api, express) {
  // Upload, as a RAW BODY: a single file, a multipart form
  // would not bring anything. The original name can travel in `x-nom-fichier`
  // (encoded), the real type in `x-type-fichier`: express.json is mounted
  // globally, and a .json sent with its real type would be decoded before
  // reaching here.
  api.post('/upload',
    // Transport ceiling above the business ceiling: we prefer refusing
    // ourselves with a clear sentence rather than letting express cut it.
    express.raw({ type: () => true, limit: '32mb' }),
    (req, res) => {
      try {
        const filename = decodeURIComponent(req.get('x-nom-fichier') || '')
        const declare = req.get('x-type-fichier') || req.get('content-type')
        const f = ecrireFichier(req.body, { name: filename, mime: declare })
        res.json({
          hash: f.hash,
          url: `/api/files/${f.hash}`,
          mime: f.mime,
          taille: f.size,
          largeur: f.width,
          hauteur: f.height
        })
      } catch (e) {
        const code = e.code === 'trop_lourd' ? 413 : (e.code === 'type_refuse' ? 415 : 500)
        if (code === 500) console.error('upload :', e)
        res.status(code).json({ error: String(e.message || e) })
      }
    },
    // A body beyond the transport ceiling arrives here and not in the try:
    // without this safety net, express responds with an HTML page the front cannot read.
    (err, req, res, next) => {
      if (res.headersSent) return next(err)
      const tooLarge = err?.type === 'entity.too.large' || err?.status === 413
      res.status(tooLarge ? 413 : 400).json({
        error: tooLarge ? `Fichier trop lourd : le plafond est ${Math.round(TAILLE_MAX / 1024 / 1024)} Mo.` : String(err?.message || err)
      })
    })

  // The binary, by its fingerprint. Since the content is addressed by its hash, it
  // never changes: long cache.
  api.get('/files/:hash', (req, res) => {
    const abs = cheminAbsolu(req.params.hash)
    if (!abs) return res.status(404).json({ error: 'not found' })
    const mime = mimeFromExtension(extname(abs).slice(1))
    // An image or a PDF opens in the page, the rest downloads. The
    // nosniff is indispensable: without it a browser can decide that a
    // text file is HTML and execute it on our domain.
    const inline = mime.startsWith('image/') || mime === 'application/pdf'
    res.setHeader('content-type', mime)
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('cache-control', 'private, max-age=31536000, immutable')
    res.setHeader('content-disposition', inline ? 'inline' : 'attachment')
    res.sendFile(abs)
  })
}