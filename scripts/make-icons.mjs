#!/usr/bin/env node
/*
 * Draws every app icon from web/public/icon.svg (the elephant, transparent,
 * filling its square) with a headless Chromium, the one on the machine.
 *
 *   node scripts/make-icons.mjs        (CHROMIUM=/path/to/chromium to choose)
 *
 * Why three framings and not one: a desktop shows the "any" icon as it is, on
 * the taskbar, next to icons that fill their square; drawn with a margin and a
 * dark tile, the elephant was half the size of its neighbours. A phone cuts the
 * "maskable" icon to a circle or a squircle, so that one keeps the dark ground
 * and the elephant inside the safe zone (a circle of 40 % radius). iOS fills a
 * transparent apple-touch-icon with black, so it gets the dark ground too.
 *
 * Output in web/public/: icon-192.png, icon-512.png (any), icon-maskable-512.png,
 * icon-180.png (apple), favicon.ico (16, 32, 48).
 *
 * Then the browser extension's icons, the filled blue elephant on a transparent
 * ground, from extension/logo.svg (48 px and up) and extension/logo-petit.svg
 * (32 px and under: larger in its square, with its own ear and eye cut-outs):
 * extension/icon-16.png,
 * icon-32.png, icon-48.png, icon-128.png.
 */
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const pub = join(dirname(fileURLToPath(import.meta.url)), '..', 'web', 'public')
const ext = join(dirname(fileURLToPath(import.meta.url)), '..', 'extension')
const svg = readFileSync(join(pub, 'icon.svg'), 'utf8')
const GROUND = '#0e0e11'

// size in pixels, ground (null = transparent), share of the width the elephant
// takes, stroke (in the 64-unit drawing: thicker when the icon is shown small,
// else the line melts into the ground; the eye touches the head above 5)
const OUT = [
  { file: 'icon-192.png', size: 192, ground: null, fill: 0.94, stroke: 5 },
  { file: 'icon-512.png', size: 512, ground: null, fill: 0.94, stroke: 4.6 },
  { file: 'icon-maskable-512.png', size: 512, ground: GROUND, fill: 0.66, stroke: 4.6 },
  { file: 'icon-180.png', size: 180, ground: GROUND, fill: 0.8, stroke: 4.6 },
  { file: 'ico-16.png', size: 16, ground: null, fill: 1, stroke: 5.6 },
  { file: 'ico-32.png', size: 32, ground: null, fill: 1, stroke: 5.4 },
  { file: 'ico-48.png', size: 48, ground: null, fill: 0.96, stroke: 5.2 }
]

const page = ({ size, ground, fill, stroke }) => `<!doctype html><html><body style="margin:0;background:${ground || 'transparent'}">
<div style="width:${size}px;height:${size}px;display:flex;align-items:center;justify-content:center">
${svg.replace(/width="\d+" height="\d+"/, `width="${Math.round(size * fill)}" height="${Math.round(size * fill)}"`).replace(/stroke-width="[\d.]+"/g, `stroke-width="${stroke}"`)}
</div></body></html>`

const sleep = ms => new Promise(r => setTimeout(r, ms))
const port = 9300 + Math.floor(Math.random() * 500)
const ch = spawn(process.env.CHROMIUM || 'chromium', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`, 'about:blank'], { stdio: 'ignore' })
let tabs
for (let i = 0; i < 50 && !tabs; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json() } catch { await sleep(200) } }
const ws = new WebSocket(tabs.find(t => t.type === 'page').webSocketDebuggerUrl)
await new Promise(r => { ws.onopen = r })
let id = 0
const waiting = new Map()
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id) } }
const cmd = (method, params = {}) => new Promise(r => { const i = ++id; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params })) })

await cmd('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } })
const png = {}
for (const o of OUT) {
  await cmd('Emulation.setDeviceMetricsOverride', { width: o.size, height: o.size, deviceScaleFactor: 1, mobile: false })
  await cmd('Page.navigate', { url: 'data:text/html;base64,' + Buffer.from(page(o)).toString('base64') })
  await sleep(400)
  const r = await cmd('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: o.size, height: o.size, scale: 1 } })
  png[o.file] = Buffer.from(r.result.data, 'base64')
  if (!o.file.startsWith('ico-')) writeFileSync(join(pub, o.file), png[o.file])
}

/* The extension: its own two drawings, each at the sizes it is made for. */
const extPage = (file, size) => `<!doctype html><html><head><style>body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style></head><body>${readFileSync(join(ext, file), 'utf8')}</body></html>`
for (const size of [16, 32, 48, 128]) {
  await cmd('Emulation.setDeviceMetricsOverride', { width: size, height: size, deviceScaleFactor: 1, mobile: false })
  await cmd('Page.navigate', { url: 'data:text/html;base64,' + Buffer.from(extPage(size <= 32 ? 'logo-petit.svg' : 'logo.svg', size)).toString('base64') })
  await sleep(500)
  const r = await cmd('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: size, height: size, scale: 1 } })
  writeFileSync(join(ext, `icon-${size}.png`), Buffer.from(r.result.data, 'base64'))
}

ws.close()
ch.kill()

/* favicon.ico: the ICO container holding three PNGs (accepted by every browser
   since Windows Vista): a 6-byte header, one 16-byte entry per image, the data. */
const imgs = ['ico-16.png', 'ico-32.png', 'ico-48.png'].map(f => ({ size: Number(f.match(/\d+/)[0]), data: png[f] }))
const head = Buffer.alloc(6 + 16 * imgs.length)
head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(imgs.length, 4)
let offset = head.length
imgs.forEach((im, i) => {
  const at = 6 + 16 * i
  head.writeUInt8(im.size, at); head.writeUInt8(im.size, at + 1)
  head.writeUInt16LE(1, at + 4); head.writeUInt16LE(32, at + 6)
  head.writeUInt32LE(im.data.length, at + 8); head.writeUInt32LE(offset, at + 12)
  offset += im.data.length
})
writeFileSync(join(pub, 'favicon.ico'), Buffer.concat([head, ...imgs.map(im => im.data)]))
console.log('icons written to', pub, 'and', ext)
