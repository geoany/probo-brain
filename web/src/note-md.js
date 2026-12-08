/**
 * Markdown rendering of a KB note, separate from the chat one (markdown.js).
 *
 * A note is not an agent answer: it has paragraphs hand-wrapped
 * over several lines, tables, quotes, nested lists,
 * four-level headings. The chat renderer turned each line into a
 * paragraph and displayed tables as plain text.
 *
 * What serves the model and not the reader is never displayed: the
 * <!-- tisse --> block and any HTML comment, the "Voir
 * aussi" sections and lines, and the leading title when it repeats the note's. The file,
 * itself, is not touched: the model keeps reading all of it.
 *
 * Everything is escaped before being formatted: the text comes from the base, never
 * a hand-written tag gets through.
 */
import { escapeHtml } from './markdown.js'

/** Removes what the reader has no business seeing. */
export function nettoyer (body, title = '') {
  let s = String(body ?? '').replace(/\r\n/g, '\n')
    // The TLDR block is shown apart, at the top (Kb.jsx): never twice.
    .replace(/<!--\s*tldr\s*-->[\s\S]*?<!--\s*\/tldr\s*-->/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
  const lines = s.split('\n')
  const out = []
  let skipLevel = 0            // level of the "Voir aussi" heading being skipped, 0 otherwise
  let code = false
  for (const l of lines) {
    if (/^\s*```/.test(l)) code = !code
    if (!code) {
      const t = l.match(/^(#{1,6})\s+(.*)$/)
      if (t) {
        if (skipLevel && t[1].length <= skipLevel) skipLevel = 0
        if (!skipLevel && /^voir aussi\b/i.test(t[2].trim())) { skipLevel = t[1].length; continue }
      }
      if (skipLevel) continue
      if (/^\s*voir aussi\b/i.test(l)) continue
    }
    out.push(l)
  }
  s = out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  // The leading title that repeats the note's.
  const head = s.match(/^#\s+(.*)\n?/)
  if (head && simplify(head[1]) === simplify(title)) s = s.slice(head[0].length).trim()
  return s
}

const simplify = t => String(t || '').toLowerCase().replace(/[^a-z0-9à-ÿ]+/g, '')

/** The HTML of a note, cleaned then formatted. */
export function renderNote (body, title = '') {
  const lines = nettoyer(body, title).split('\n')
  const out = []
  let i = 0

  while (i < lines.length) {
    const l = lines[i]

    // Code block: rendered as is, escaped.
    if (/^\s*```/.test(l)) {
      const code = []
      i++
      while (i < lines.length && !/^\s*```/.test(lines[i])) code.push(escapeHtml(lines[i++]))
      i++
      out.push(`<pre><code>${code.join('\n')}</code></pre>`)
      continue
    }

    if (!l.trim()) { i++; continue }

    const title = l.match(/^(#{1,6})\s+(.*)$/)
    if (title) {
      const n = Math.min(title[1].length, 4)
      out.push(`<div class="mdh mdh${n}">${inline(title[2])}</div>`)
      i++
      continue
    }

    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { out.push('<hr>'); i++; continue }

    // Table: a header row, then a row of dashes.
    if (/^\s*\|/.test(l) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const cells = x => x.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim())
      const head = cells(l)
      i += 2
      const rows = []
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(cells(lines[i++]))
      out.push('<div class="mdtable"><table><thead><tr>' + head.map(c => `<th>${inline(c)}</th>`).join('') +
        '</tr></thead><tbody>' + rows.map(r => '<tr>' + r.map(c => `<td>${inline(c)}</td>`).join('') + '</tr>').join('') +
        '</tbody></table></div>')
      continue
    }

    // Quote: consecutive ">" lines form a single block.
    if (/^\s*>/.test(l)) {
      const block = []
      while (i < lines.length && /^\s*>/.test(lines[i])) block.push(lines[i++].replace(/^\s*>\s?/, ''))
      out.push(`<blockquote>${renderNote(block.join('\n'))}</blockquote>`)
      continue
    }

    // List: bullets or numbers, nested by indentation.
    if (/^\s*([-*•+]|\d+[.)])\s+/.test(l)) {
      const items = []
      while (i < lines.length) {
        const x = lines[i]
        const m = x.match(/^(\s*)([-*•+]|\d+[.)])\s+(.*)$/)
        if (m) { items.push({ niv: Math.floor(m[1].replace(/\t/g, '  ').length / 2), ol: /\d/.test(m[2]), txt: m[3] }); i++; continue }
        // An indented line without a bullet continues the previous item.
        if (x.trim() && /^\s{2,}/.test(x) && items.length) { items[items.length - 1].txt += ' ' + x.trim(); i++; continue }
        break
      }
      out.push(renderList(items))
      continue
    }

    // Paragraph: consecutive lines are joined.
    const para = []
    while (i < lines.length && lines[i].trim() && !startsBlock(lines[i], lines[i + 1])) para.push(lines[i++].trim())
    if (!para.length) para.push(lines[i++].trim())
    out.push(`<p>${inline(para.join(' '))}</p>`)
  }
  return out.join('')
}

function startsBlock (l, nextLine) {
  return /^\s*```/.test(l) || /^#{1,6}\s/.test(l) || /^\s*>/.test(l) ||
    /^\s*([-*•+]|\d+[.)])\s+/.test(l) || /^\s*([-*_])(\s*\1){2,}\s*$/.test(l) ||
    (/^\s*\|/.test(l) && /^\s*\|?\s*:?-{2,}/.test(nextLine || ''))
}

/** A run of flat items with their level becomes nested lists. */
function renderList (items) {
  let html = ''
  const stack = []
  for (const it of items) {
    const tag = it.ol ? 'ol' : 'ul'
    while (stack.length > it.niv + 1) html += `</li></${stack.pop()}>`
    if (stack.length === it.niv + 1) html += '</li>'
    while (stack.length < it.niv + 1) { stack.push(tag); html += `<${tag}>` }
    html += `<li>${inline(it.txt)}`
  }
  while (stack.length) html += `</li></${stack.pop()}>`
  return html
}

function inline (raw) {
  const codes = []
  let s = escapeHtml(raw)
    // Code protects its content: it goes out first and comes back last.
    .replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`)
  s = s
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, alias) =>
      `<a class="kbwiki" data-note="${target.trim()}">${(alias || target.split('/').pop()).trim()}</a>`)
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, t, u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>`)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/(^|[^_\w])_([^_\s][^_]*)_(?!\w)/g, '$1<em>$2</em>')
    .replace(/~~([^~]+)~~/g, '<s>$1</s>')
  return s.replace(/\u0000(\d+)\u0000/g, (_, n) => `<code>${codes[n]}</code>`)
}

/* ------------------------------------------------------------------ */
/* The notebook: one line at a time                                    */
/* ------------------------------------------------------------------ */

/*
 * The notebook editor (carnet.js) edits a note line by line, each line its own
 * field: a line is shown formatted while the caret is elsewhere and turns back
 * into its source under the caret, as in the outliner. So a line is rendered
 * alone here, and what the lines above open (a code block, a table) comes in
 * `ctx`, from contextesMd.
 *
 * One rule holds the whole thing: the rendered TEXT is the source with its
 * markers taken out, never a character added. carnet.js puts the caret back
 * where the click landed by walking the two texts side by side; the bullet,
 * the quote bar and the rule are therefore drawn by CSS, not written.
 */

const FENCE = /^\s*```/
const TABLE_SEP = /^\s*\|[\s|:]*-[\s|:-]*$/
const TABLE_ROW = /^\s*\|.*\|\s*$/

/** Inline formatting, plus the bare addresses a hand-written note carries. */
export function inlineMd (raw) {
  return inline(raw)
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (_, p, u) => `${p}<a href="${u}" target="_blank" rel="noopener noreferrer">${u.replace(/^https?:\/\/(www\.)?/, '')}</a>`)
}

/** For each line, what the lines above open: 'code', 'th' (a table head) or ''. A null is a box, outside any block. */
export function contextesMd (textes) {
  let code = false
  return textes.map((t, i) => {
    if (t == null) return ''
    if (FENCE.test(t)) { code = !code; return '' }
    if (code) return 'code'
    return TABLE_ROW.test(t) && TABLE_SEP.test(textes[i + 1] || '') ? 'th' : ''
  })
}

/**
 * A text line of the notebook: `cls` goes on the row (it keeps its shape while
 * edited: a heading stays large), `style` carries its depth or its columns,
 * `html` fills the field at rest.
 */
export function ligneMd (raw, ctx = '') {
  const s = String(raw ?? '')
  const m = (cls, html, style = '') => ({ cls, html, style })
  if (FENCE.test(s)) return m('md-fence', escapeHtml(s))
  if (ctx === 'code') return m('md-code', escapeHtml(s))
  const h = s.match(/^(#{1,6})\s+(.*)$/)
  if (h) return m(`md-h md-h${Math.min(h[1].length, 4)}`, inlineMd(h[2]))
  if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(s)) return m('md-hr', '<span class="mdhr" aria-hidden="true"></span>')
  const niv = x => Math.floor(x.replace(/\t/g, '  ').length / 2)
  const li = s.match(/^(\s*)[-*+•]\s+(.*)$/)
  if (li) return m('md-li', inlineMd(li[2]), `--niv:${niv(li[1])}`)
  const ol = s.match(/^(\s*)(\d+[.)])\s+(.*)$/)
  if (ol) return m('md-ol', `<span class="mdnum">${ol[2]}</span>${inlineMd(ol[3])}`, `--niv:${niv(ol[1])}`)
  const q = s.match(/^\s*>\s?(.*)$/)
  if (q) return m('md-q', inlineMd(q[1]))
  if (TABLE_SEP.test(s)) return m('md-tsep', '<span class="mdhr" aria-hidden="true"></span>')
  if (TABLE_ROW.test(s)) {
    const cells = s.trim().replace(/^\||\|$/g, '').split('|')
    return m(`md-tr${ctx === 'th' ? ' md-th' : ''}`, cells.map(c => `<span class="mdc">${inlineMd(c.trim())}</span>`).join(''), `--cols:${cells.length}`)
  }
  return m('', inlineMd(s))
}

/** The plain text of a line, for a list preview: what one reads, without the marks. */
export function texteMd (raw) {
  return ligneMd(raw).html
    .replace(/<span class="mdc">/g, ' ').replace(/<span class="mdnum">([^<]*)<\/span>/g, '$1 ')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim()
}
