/**
 * The extension inside web pages.
 *
 * - On a login form, a small elephant sits in the fields; focusing one opens the
 *   accounts of this site (name and login only). Choosing one opens the
 *   extension's window, top left, for a passkey touch, and the touched account
 *   comes back here to be filled in.
 * - On a "new password" field, it offers a generated password.
 * - When a form with a password is sent, the login and password are handed to the
 *   background. Once the login is over (no password field left on screen, on this
 *   page or the next), the background asks the vault whether it knows them and,
 *   if not, offers to save them in its window: a page change cannot take it away.
 *
 * Everything drawn here lives in a CLOSED shadow root: the page cannot read the
 * list of accounts. Nothing is loaded by URL either: styles go through a
 * constructed stylesheet, icons are SVG built node by node and favicons are
 * painted into a canvas, so a page's Content-Security-Policy cannot break them.
 * This script never sees the device token, and the host it asks about is read by
 * the background from the tab.
 */
(() => {
  if (window.top !== window || window.__proboBrain) return
  window.__proboBrain = true

  const send = m => chrome.runtime.sendMessage(m).catch(e => ({ ok: false, erreur: e.message }))
  const entries = []                  // { input, kind: 'login' | 'new', user, pass, form, badge, inset }
  const known = new WeakSet()
  let shadow = null; let host = null
  let menu = null; let menuEntry = null
  let target = null                   // the fields waiting for a filled account
  let accounts = null; let accountsAt = 0

  const CSS = `
    :host{all:initial}
    *{box-sizing:border-box}
    .badge{position:fixed;z-index:2;width:22px;height:22px;border:0;padding:0;margin:0;background:transparent;cursor:pointer;
      display:flex;align-items:center;justify-content:center;border-radius:2px;color:#68a4f0;opacity:.85}
    .badge:hover{opacity:1;background:rgba(104,164,240,.16)}
    .badge svg{display:block}
    .menu{position:fixed;z-index:3;padding:6px;display:flex;flex-direction:column;gap:2px;min-width:260px;max-width:380px;
      font:500 13px/1.35 system-ui,-apple-system,'Segoe UI',sans-serif;color:#e6e7ec;background:#16161b;
      border:1px solid #2e2e38;border-radius:2px;box-shadow:0 14px 36px rgba(0,0,0,.45)}
    .t{display:flex;align-items:center;gap:6px;padding:6px 8px 4px;font:600 11px/1 system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:#6d6f7d}
    .t svg{color:#68a4f0}
    .row{display:flex;align-items:center;gap:10px;width:100%;padding:8px;border:0;border-radius:2px;background:transparent;color:inherit;
      font:inherit;text-align:left;cursor:pointer}
    .row:hover,.row:focus{background:#1f1f27;box-shadow:inset 2px 0 0 #68a4f0;outline:0}
    .fav{flex:none;width:26px;height:26px;border-radius:2px;background:#f3f5f9;display:flex;align-items:center;justify-content:center;
      font:600 12px/1 system-ui,sans-serif;color:#5b6170;overflow:hidden}
    .fav canvas{width:16px;height:16px}
    .fav.de{background:transparent;border:1px solid #2e2e38;color:#68a4f0}
    .tx{display:flex;flex-direction:column;min-width:0}
    .tx b{font-weight:500;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .tx small{color:#9a9cab;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .gen{font:500 12.5px/1.3 ui-monospace,Consolas,monospace;color:#68a4f0;word-break:break-all}
    .msg{padding:8px;color:#9a9cab}
  `

  /* ------------------------------ drawings ------------------------------ */

  /* The app's drawings (the elephant of the logo, the die of web/src/Icons.jsx),
     built node by node: no URL to load, no markup to parse. */
  const STROKE = { stroke: 'currentColor', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }
  const ELEPHANT = ['0 0 64 64', [
    ['path', { ...STROKE, 'stroke-width': 3.6, d: 'M11 36 C8 36 6.5 38.5 7.5 41' }],
    ['path', { ...STROKE, 'stroke-width': 4.2, d: 'M59.5 43.5 C60.5 47.5 58 50 55.5 48.5 C52 46 54 37 52 30 C50 21 43.5 15 34 15 C23.5 15 16.5 22 14.5 32 C10.5 38 10 47 16 51 C19 53 24 53 30 53 H32 V47 C35 48 38 48 40 47 V53 H47 V39 C48.5 38 50 37 51.5 36' }],
    ['path', { ...STROKE, 'stroke-width': 3.6, opacity: 0.7, d: 'M37 21 C30 23 30 33 37.5 35' }],
    ['circle', { cx: 45.5, cy: 24, r: 2.1, fill: 'currentColor' }]
  ]]
  const DE = ['0 0 24 24', [
    ['rect', { ...STROKE, 'stroke-width': 1.6, x: 4.5, y: 4.5, width: 15, height: 15, rx: 3 }],
    ...[[9, 9], [15, 15], [15, 9], [9, 15]].map(([cx, cy]) => ['circle', { cx, cy, r: 0.9, fill: 'currentColor' }])
  ]]
  function draw ([viewBox, shapes], size) {
    const NS = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(NS, 'svg')
    for (const [k, v] of Object.entries({ viewBox, width: size, height: size, fill: 'none', 'aria-hidden': 'true' })) svg.setAttribute(k, v)
    for (const [tag, attrs] of shapes) {
      const e = document.createElementNS(NS, tag)
      for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v)
      svg.appendChild(e)
    }
    return svg
  }

  init()

  async function init () {
    const e = await send({ t: 'etat' })
    if (!e?.ok || !e.connecte || location.host === e.serveurHote) return
    host = document.createElement('pb-coffre')
    shadow = host.attachShadow({ mode: 'closed' })
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(CSS)
    shadow.adoptedStyleSheets = [sheet]
    document.documentElement.appendChild(host)

    scan()
    let t = null
    new MutationObserver(() => { clearTimeout(t); t = setTimeout(scan, 300) })
      .observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['type', 'style', 'class', 'hidden'] })
    addEventListener('scroll', () => place(false), true)
    addEventListener('resize', () => place(true))
    setInterval(() => place(true), 800)

    document.addEventListener('focusin', ev => { const en = entryOf(ev.target); if (en) openMenu(en, false) }, true)
    document.addEventListener('pointerdown', ev => { if (menu && !ev.composedPath().includes(host) && ev.target !== menuEntry?.input) closeMenu() }, true)
    document.addEventListener('keydown', ev => {
      if (ev.key === 'Escape') closeMenu()
      if (ev.key === 'Enter' && ev.target?.type === 'password') capture(ev.target.form || document)
    }, true)
    document.addEventListener('submit', ev => capture(ev.target), true)
    document.addEventListener('click', ev => {
      const b = ev.target?.closest?.('button, input[type=submit], input[type=image], [role=button]')
      if (b && isSubmit(b)) capture(b.closest('form') || document)
    }, true)

    chrome.runtime.onMessage.addListener((m, _sender, reply) => {
      if (m?.t === 'rempli') reply({ rempli: fillAccount(m) })
    })
    setTimeout(propose, 900)
  }

  /* ------------------------------ the fields ------------------------------ */

  const visible = el => {
    if (!el.isConnected) return false
    const r = el.getBoundingClientRect()
    if (r.width < 40 || r.height < 14) return false
    const s = getComputedStyle(el)
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05
  }

  function userFieldFor (pass, scope) {
    const inputs = [...scope.querySelectorAll('input')].filter(i => !i.disabled && visible(i))
    const byName = inputs.find(i => i.type !== 'password' && /username|email/.test((i.autocomplete || '').toLowerCase()))
    if (byName) return byName
    for (let i = inputs.indexOf(pass) - 1; i >= 0; i--) {
      if (/^(text|email|tel)$/.test(inputs[i].type)) return inputs[i]
    }
    return null
  }

  function isNewPassword (p, scope) {
    const ac = (p.autocomplete || '').toLowerCase()
    if (ac.includes('new-password')) return true
    if (ac.includes('current-password')) return false
    const all = scope.querySelectorAll('input[type=password]').length
    return all >= 2 ||
      /new|confirm|signup|sign-up|register|creat|inscri/i.test(`${p.name} ${p.id}`) ||
      /sign-?up|register|inscription|create-account|creer-un-compte|join/i.test(location.pathname)
  }

  function scan () {
    for (const p of document.querySelectorAll('input[type=password]')) {
      if (known.has(p) || !visible(p)) continue
      known.add(p)
      const form = p.form || p.closest('form') || document
      if (isNewPassword(p, form)) { add({ input: p, kind: 'new', pass: p, form }); continue }
      const user = userFieldFor(p, form)
      add({ input: p, kind: 'login', user, pass: p, form })
      if (user && !known.has(user)) { known.add(user); add({ input: user, kind: 'login', user, pass: p, form }) }
    }
    place(true)
  }

  function add (en) {
    const b = document.createElement('button')
    b.className = 'badge'; b.type = 'button'; b.title = 'Probo Brain'
    b.setAttribute('aria-label', 'Probo Brain')
    b.appendChild(draw(ELEPHANT, 18))
    b.addEventListener('mousedown', ev => ev.preventDefault())
    b.addEventListener('click', () => { en.input.focus(); openMenu(en, true) })
    shadow.appendChild(b)
    en.badge = b
    entries.push(en)
  }

  const entryOf = el => entries.find(en => en.input === el)

  /* The elephant sits at the right end of the field, to the left of whatever the
     site already draws over that end (an eye that shows the password, a key, a
     clear button). Read on the field's middle line, from the right: the first
     stretch wide enough for the elephant where nothing covers the field. */
  function insetOf (input, r) {
    const isField = n => { for (let e = input; e; e = e.getRootNode()?.host) if (e === n) return true; return false }
    const y = r.top + r.height / 2
    let run = 0; let end = r.right - 3
    for (let x = r.right - 3; x > r.left + r.width / 2; x -= 3) {
      const top = document.elementsFromPoint(x, y).find(n => n !== host)
      if (!top || !isField(top)) { run = 0; continue }
      if (!run) end = x
      run += 3
      if (run >= 27) return Math.round(r.right - end)
    }
    return 3
  }

  function place (measure) {
    for (let i = entries.length - 1; i >= 0; i--) {
      const en = entries[i]
      if (!en.input.isConnected) { en.badge.remove(); entries.splice(i, 1); continue }
      const r = en.input.getBoundingClientRect()
      const show = visible(en.input) && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth
      en.badge.style.display = show ? 'flex' : 'none'
      if (!show) continue
      if (measure || en.inset == null) en.inset = insetOf(en.input, r)
      en.badge.style.left = `${Math.round(Math.max(r.left + 2, r.right - en.inset - 23))}px`
      en.badge.style.top = `${Math.round(r.top + (r.height - 22) / 2)}px`
    }
    if (menu && menuEntry) placeMenu()
  }

  /* ------------------------------ the menu ------------------------------ */

  function el (tag, cls, text) {
    const e = document.createElement(tag)
    if (cls) e.className = cls
    if (text != null) e.textContent = text
    return e
  }

  /* A site's icon, painted from its bytes: an <img> would be a request of the page,
     which its Content-Security-Policy may refuse. Until then, and for an icon the
     browser cannot decode this way (SVG), the initial stays. */
  function favicon (siteHost, name) {
    const f = el('span', 'fav', (name || siteHost || '?').slice(0, 1).toUpperCase())
    if (siteHost) {
      send({ t: 'icone', hote: siteHost }).then(async r => {
        if (!r?.url) return
        const comma = r.url.indexOf(',')
        const bin = atob(r.url.slice(comma + 1))
        const bytes = new Uint8Array(bin.length)
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
        const type = r.url.slice(5, comma).split(';')[0]
        const bmp = await createImageBitmap(new Blob([bytes], { type }), { resizeWidth: 32, resizeHeight: 32, resizeQuality: 'high' })
        const c = el('canvas'); c.width = 32; c.height = 32
        c.getContext('2d').drawImage(bmp, 0, 0)
        f.textContent = ''; f.appendChild(c)
      }).catch(() => {})
    }
    return f
  }

  function closeMenu () { menu?.remove(); menu = null; menuEntry = null }

  function placeMenu () {
    const r = menuEntry.input.getBoundingClientRect()
    const w = Math.max(r.width, 260)
    menu.style.width = `${Math.min(w, 380)}px`
    menu.style.left = `${Math.round(Math.min(Math.max(8, r.left), innerWidth - Math.min(w, 380) - 8))}px`
    const h = menu.offsetHeight
    const below = r.bottom + 4
    menu.style.top = `${Math.round(below + h > innerHeight - 8 ? Math.max(8, r.top - h - 4) : below)}px`
  }

  function showMenu (en, children) {
    closeMenu()
    menu = el('div', 'menu')
    const t = el('span', 't')
    t.append(draw(ELEPHANT, 14), document.createTextNode(`Probo Brain · ${location.hostname.replace(/^www\./, '')}`))
    menu.append(t, ...children)
    shadow.appendChild(menu)
    menuEntry = en
    placeMenu()
  }

  async function loadAccounts () {
    if (accounts && Date.now() - accountsAt < 30000) return { ok: true, comptes: accounts }
    const r = await send({ t: 'comptes' })
    if (r?.ok) { accounts = r.comptes; accountsAt = Date.now() }
    return r
  }

  async function openMenu (en, explicit) {
    if (menuEntry === en && menu) return
    if (en.kind === 'new') {
      const r = await send({ t: 'generer' })
      if (!r?.ok) return
      const row = el('button', 'row'); row.type = 'button'
      const tx = el('span', 'tx'); tx.append(el('b', null, 'Mot de passe généré'), el('span', 'gen', r.mdp))
      const de = el('span', 'fav de'); de.appendChild(draw(DE, 16))
      row.append(de, tx)
      row.addEventListener('mousedown', ev => ev.preventDefault())
      row.addEventListener('click', () => { fillGenerated(en, r.mdp); closeMenu() })
      showMenu(en, [row])
      return
    }
    const r = await loadAccounts()
    if (!r?.ok) { if (explicit) showMenu(en, [el('div', 'msg', r?.erreur || 'Coffre injoignable.')]); return }
    if (!r.comptes.length) { if (explicit) showMenu(en, [el('div', 'msg', 'Aucun compte pour ce site dans le coffre.')]); return }
    showMenu(en, r.comptes.map(c => {
      const row = el('button', 'row'); row.type = 'button'
      const tx = el('span', 'tx'); tx.append(el('b', null, c.titre), el('small', null, c.identifiant || 'sans identifiant'))
      let siteHost = ''
      try { siteHost = new URL(/^https?:\/\//.test(c.site) ? c.site : `https://${c.site}`).hostname } catch {}
      row.append(favicon(siteHost || location.hostname, c.titre), tx)
      row.addEventListener('mousedown', ev => ev.preventDefault())
      row.addEventListener('click', () => {
        target = { user: en.user, pass: en.pass }
        send({ t: 'remplir', compte: c.id, titre: c.titre, identifiant: c.identifiant })
        closeMenu()
      })
      return row
    }))
  }

  /* ------------------------------ filling ------------------------------ */

  /** A field the page's framework will notice: the native setter, then the events. */
  function setValue (input, value) {
    if (!input) return
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }

  /** Says whether it filled: the window tells about a page that changed meanwhile. */
  function fillAccount ({ identifiant, mdp }) {
    if (!target?.pass?.isConnected) return false
    if (target.user?.isConnected && identifiant) setValue(target.user, identifiant)
    setValue(target.pass, mdp)
    target = null
    return true
  }

  function fillGenerated (en, mdp) {
    const scope = en.form || document
    const fields = [...scope.querySelectorAll('input[type=password]')]
      .filter(i => visible(i) && !(i.autocomplete || '').toLowerCase().includes('current-password'))
    for (const f of fields.length ? fields : [en.input]) setValue(f, mdp)
  }

  /* ------------------------------ saving ------------------------------ */

  /* A button that sends the form, not the eye that shows the password. */
  const SENDS = /connex|connect|log ?in|sign ?(in|up)|identifi|continu|suivant|next|valid|inscri|cr[ée]er|register|submit|envoyer|^ok$/i
  function isSubmit (b) {
    const type = (b.getAttribute('type') || '').toLowerCase()
    if (b.tagName === 'INPUT') return type === 'submit' || type === 'image'
    if (b.tagName === 'BUTTON' && b.form && (type === '' || type === 'submit')) return true
    return SENDS.test(`${b.textContent || ''} ${b.getAttribute('aria-label') || ''}`.trim())
  }

  function capture (node) {
    const scope = node?.tagName === 'FORM' ? node : (node?.closest?.('form') || document)
    const filled = [...scope.querySelectorAll('input[type=password]')].filter(i => i.value)
    if (!filled.length) return
    const fresh = filled.find(i => (i.autocomplete || '').toLowerCase().includes('new-password')) || filled[filled.length - 1]
    const user = userFieldFor(filled[0], scope)
    send({ t: 'retenir', identifiant: user?.value || '', mdp: fresh.value })
    // A login that stays on the page (an app that redraws itself) is looked at
    // again once its form had time to go away.
    setTimeout(propose, 1200)
    setTimeout(propose, 4000)
    accounts = null
  }

  /* A login is over when no password field is left on screen: the form went away,
     or the next page has none. A refused login shows the field again: nothing is
     offered, and the login typed next replaces the one kept. */
  function propose () {
    if ([...document.querySelectorAll('input[type=password]')].some(visible)) return
    send({ t: 'proposer' })
  }
})()
