/**
 * The icon of a site, fetched by the server itself and kept on disk.
 *
 * No third party (Google, DuckDuckGo) is asked: they would receive the list of
 * the user's accounts. The server reads the home page, picks the best
 * <link rel="icon"> (or apple-touch-icon), falls back to /favicon.ico, and keeps
 * the result in data/icones/ (a miss too, so that a site without an icon is not
 * asked again on every list).
 *
 * The host comes from an account's URL, or later from the page the browser
 * extension is on: anyone can choose it. So every connection goes through
 * `safeLookup`, which refuses private, loopback and link-local addresses AT
 * CONNECTION TIME (a check made before the request could be fooled by a DNS
 * answer that changes in between), on every redirect, and never by plain http.
 */
import https from 'node:https'
import { lookup } from 'node:dns'
import { isIP } from 'node:net'
import { mkdirSync, readFileSync, writeFileSync, existsSync, statSync, unlinkSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const DIR = process.env.COFFRE_ICONES || resolve(here, '../../data/icones')
const FRESH_MS = 30 * 24 * 3600 * 1000      // a found icon is fetched again after a month
const MISS_MS = 7 * 24 * 3600 * 1000        // a site without an icon is asked again after a week
const MAX_ICON = 200 * 1024                // an icon bigger than that is not an icon
const MAX_PAGE = 400 * 1024                // the <head> of a page is in its beginning
const TIMEOUT_MS = 5000
const MAX_REDIRECTS = 3

export const HOST = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

/* ------------------------------ the network guard ------------------------------ */

function isPublic (ip) {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number)
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)))
  }
  const s = ip.toLowerCase()
  if (s.startsWith('::ffff:')) return isPublic(s.slice(7))
  return !(s === '::' || s === '::1' || /^f[cd]/.test(s) || /^fe[89ab]/.test(s) || s.startsWith('ff'))
}

/** dns.lookup, but an address that is not public makes the connection fail. */
function safeLookup (hostname, options, cb) {
  lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return cb(err)
    const bad = addresses.find(a => !isPublic(a.address))
    if (bad || !addresses.length) return cb(Object.assign(new Error(`adresse refusee : ${bad?.address || 'aucune'}`), { code: 'EREFUSED' }))
    if (options?.all) return cb(null, addresses)
    cb(null, addresses[0].address, addresses[0].family)
  })
}

/** GET over https only, size-capped, redirects followed by hand (each one checked again).
    A page is cut at `max` (its head is at the start); an icon over `max` is refused. */
function get (url, { max = MAX_ICON, cut = false } = {}, hops = 0) {
  return new Promise((resolvePromise, reject) => {
    let u
    try { u = new URL(url) } catch { return reject(new Error('url illisible')) }
    if (u.protocol !== 'https:' || !HOST.test(u.hostname)) return reject(new Error('https vers un nom de site seulement'))
    const req = https.get(u, {
      lookup: safeLookup,
      timeout: TIMEOUT_MS,
      headers: { 'user-agent': 'Mozilla/5.0 (icon fetcher)', accept: 'text/html,image/*;q=0.9,*/*;q=0.5' }
    }, res => {
      const loc = res.headers.location
      if (res.statusCode >= 300 && res.statusCode < 400 && loc) {
        res.resume()
        if (hops >= MAX_REDIRECTS) return reject(new Error('trop de redirections'))
        return get(new URL(loc, u).href, { max, cut }, hops + 1).then(resolvePromise, reject)
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`statut ${res.statusCode}`)) }
      const chunks = []; let size = 0
      const done = () => resolvePromise({ url: u.href, type: String(res.headers['content-type'] || ''), body: Buffer.concat(chunks) })
      res.on('data', c => {
        size += c.length
        if (size <= max) return chunks.push(c)
        req.destroy()
        if (cut) { chunks.push(c.subarray(0, c.length - (size - max))); done() } else reject(new Error('trop gros'))
      })
      res.on('end', done)
      res.on('error', reject)
    })
    req.on('timeout', () => req.destroy(new Error('trop lent')))
    req.on('error', reject)
  })
}

/* ------------------------------ picking the icon ------------------------------ */

/** The image type, read from the bytes (servers often say octet-stream for .ico). */
function imageType (buf) {
  if (buf.length < 4) return null
  if (buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG') return 'image/png'
  if (buf[0] === 0 && buf[1] === 0 && buf[2] === 1 && buf[3] === 0) return 'image/x-icon'
  if (buf.toString('latin1', 0, 3) === 'GIF') return 'image/gif'
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg'
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
  if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(buf.toString('utf8', 0, 2000))) return 'image/svg+xml'
  return null
}

const attr = (tag, name) => (tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')) || []).slice(1).find(x => x != null) ?? null

/** The <link> icons of a page, best first: about 64 px wins, then SVG, then the Apple one. */
function candidates (html, base) {
  const out = []
  for (const tag of html.match(/<link\b[^>]*>/gi) || []) {
    const rel = (attr(tag, 'rel') || '').toLowerCase()
    const href = attr(tag, 'href')
    if (!href || !/(^|\s)(icon|apple-touch-icon(-precomposed)?)(\s|$)/.test(rel) || /mask-icon/.test(rel)) continue
    let url
    try { url = new URL(href.replace(/&amp;/g, '&'), base).href } catch { continue }
    const sizes = (attr(tag, 'sizes') || '').match(/\d+/)
    const px = sizes ? Number(sizes[0]) : 0
    const svg = /\.svg(\?|$)/i.test(url) || /svg/i.test(attr(tag, 'type') || '')
    const score = svg ? 70 : px >= 32 && px <= 256 ? 100 - Math.abs(px - 64) / 4 : rel.includes('apple') ? 60 : px ? 40 : 50
    out.push({ url, score })
  }
  return out.sort((a, b) => b.score - a.score).map(c => c.url)
}

async function fetchIcon (host) {
  const tries = []
  try {
    const page = await get(`https://${host}/`, { max: MAX_PAGE, cut: true })
    if (/html/i.test(page.type)) tries.push(...candidates(page.body.toString('utf8'), page.url))
  } catch {}
  tries.push(`https://${host}/favicon.ico`)
  for (const url of [...new Set(tries)]) {
    try {
      const r = await get(url)
      const type = imageType(r.body)
      if (type) return { type, body: r.body }
    } catch {}
  }
  return null
}

/* ------------------------------ the disk cache ------------------------------ */

const EXT = { 'image/png': 'png', 'image/x-icon': 'ico', 'image/gif': 'gif', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/svg+xml': 'svg' }
const TYPE_OF = Object.fromEntries(Object.entries(EXT).map(([t, e]) => [e, t]))
const inFlight = new Map()

function cached (host) {
  for (const ext of [...Object.values(EXT), 'none']) {
    const p = join(DIR, `${host}.${ext}`)
    if (!existsSync(p)) continue
    const age = Date.now() - statSync(p).mtimeMs
    if (ext === 'none') return age < MISS_MS ? null : undefined
    return age < FRESH_MS ? { type: TYPE_OF[ext], body: readFileSync(p) } : undefined
  }
  return undefined
}

function keep (host, icon) {
  mkdirSync(DIR, { recursive: true })
  for (const ext of [...Object.values(EXT), 'none']) {
    const p = join(DIR, `${host}.${ext}`)
    if (existsSync(p)) { try { unlinkSync(p) } catch {} }
  }
  writeFileSync(join(DIR, `${host}.${icon ? EXT[icon.type] : 'none'}`), icon ? icon.body : '')
}

/** The icon of a host: { type, body }, or null when the site has none. */
export async function icone (host) {
  host = String(host || '').toLowerCase().replace(/^www\./, '')
  if (!HOST.test(host)) return null
  const c = cached(host)
  if (c !== undefined) return c
  if (!inFlight.has(host)) {
    inFlight.set(host, fetchIcon(host).then(icon => { keep(host, icon); return icon }).finally(() => inFlight.delete(host)))
  }
  return inFlight.get(host)
}

/** Sends an icon. An SVG must not run anything if opened directly: sandboxed. */
export function envoyerIcone (res, icon) {
  if (!icon) return res.status(404).set('cache-control', 'private, max-age=86400').end()
  res.set({
    'content-type': icon.type,
    'cache-control': 'private, max-age=604800',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox"
  }).send(icon.body)
}
