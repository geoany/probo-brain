/**
 * The extension inside web pages.
 *
 * - On a login form, a small elephant sits in the fields; focusing one opens the
 *   accounts of this site (name and login only). Choosing one opens the
 *   extension's panel, top right of the page, for a passkey touch, and the
 *   touched account comes back here to be filled in.
 * - A login in two steps (Microsoft, Proton, X: the login alone, then the
 *   password on the next screen): the first field gets the elephant too, and
 *   choosing an account fills the login at once, without a touch (the menu shows
 *   it already). The background keeps that choice for the tab: on the next
 *   screen, the password field offers that account first, after a touch.
 * - On a "new password" field, it offers a generated password, kept at once by
 *   the background: a site that goes on in a way this script cannot see must
 *   never leave an account behind with a password nobody knows.
 * - When a form with a password is sent, the login and password are handed to the
 *   background. Once the login is over (no password field left on screen, on this
 *   page or the next), the background asks the vault whether it knows them and,
 *   if not, the panel offers to save them. The offer waits in the background
 *   until it is answered: a page change shows it again on the next page.
 *
 * The panel is a page of the extension in a frame (panneau.html): the page cannot
 * read it, and the browser's passkey dialog opens over the whole tab. The script
 * here only places it, sizes it as it asks, and fills what it sends back.
 *
 * Fields inside OPEN shadow roots count (Reddit draws its fields in web
 * components): the script walks them and watches them.
 *
 * Everything drawn here lives in a CLOSED shadow root: the page cannot read the
 * list of accounts, nor reach the panel's frame. Nothing is loaded by URL either: styles go through a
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
  let chosen = null                   // the account picked at the first step of a login in two
  let quiet = false                   // the script itself is moving the focus (a fill): no menu
  let panel = null                    // { frame, id }: the extension's panel, one at a time
  const settled = new WeakSet()       // entries whose menu is not to open by itself again
  let observer = null
  const OBSERVE = { childList: true, subtree: true, attributes: true, attributeFilter: ['type', 'style', 'class', 'hidden'] }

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
    .t{display:flex;align-items:center;gap:6px;padding:6px 8px 4px;font:600 11px/1.2 system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:#6d6f7d;white-space:nowrap;overflow:hidden}
    .t span{overflow:hidden;text-overflow:ellipsis}
    .t b{flex:none;font-weight:inherit}
    .t svg{flex:none}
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
    .panneau{position:fixed;z-index:4;top:10px;right:12px;width:360px;height:120px;max-height:calc(100vh - 20px);border:1px solid #2e2e38;border-radius:2px;
      background:#141419;color-scheme:dark;box-shadow:0 18px 48px rgba(0,0,0,.5),0 2px 8px rgba(0,0,0,.3);opacity:0;pointer-events:none;transform:translateY(-8px)}
    .panneau.vu{opacity:1;pointer-events:auto;transform:none;transition:opacity .18s ease-out,transform .26s cubic-bezier(.22,.9,.28,1)}
    @media (prefers-reduced-motion:reduce){.panneau.vu{transition:none}}
  `

  /* ------------------------------ drawings ------------------------------ */

  /* The app's drawings (the elephant of the logo, the die of web/src/Icons.jsx),
     built node by node: no URL to load, no markup to parse. */
  const STROKE = { stroke: 'currentColor', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }
  /* The elephant of extension/logo-petit.svg: filled, its ear and eye cut through,
     so the field shows through them. Each drawing gets its own ids. */
  const BODY = 'M52 30 C50 21 43.5 15 34 15 C23.5 15 16.5 22 14.5 32 C10.5 38 10 47 16 51 C19 53 24 53 30 53 H32 V47 C35 48 38 48 40 47 V53 H47 V39 C48.5 38 50 37 51.5 36 Z'
  let uid = 0
  function elephant (size) {
    const n = ++uid; const g = `url(#pbg${n})`
    const line = (d, w) => ['path', { d, fill: 'none', stroke: g, 'stroke-width': w, 'stroke-linecap': 'round' }]
    return draw(['0 0 64 64', [
      ['defs', {}, [
        ['linearGradient', { id: `pbg${n}`, x1: 0, y1: 0, x2: 1, y2: 1 }, [['stop', { offset: 0, 'stop-color': '#8cbcf7' }], ['stop', { offset: 1, 'stop-color': '#2f6fd0' }]]],
        ['mask', { id: `pbm${n}`, maskUnits: 'userSpaceOnUse', x: 0, y: 0, width: 64, height: 64 }, [
          ['rect', { width: 64, height: 64, fill: '#fff' }],
          ['path', { d: 'M37 21 C30 23 30 33 37.5 35', fill: 'none', stroke: '#000', 'stroke-width': 4.6, 'stroke-linecap': 'round' }],
          ['circle', { cx: 45.2, cy: 25, r: 3, fill: '#000' }]
        ]]
      ]],
      ['g', { transform: 'translate(32 32) scale(1.17) translate(-33.5 -34)' }, [['g', { mask: `url(#pbm${n})` }, [
        ['path', { d: BODY, fill: g, stroke: g, 'stroke-width': 2.4, 'stroke-linejoin': 'round' }],
        line('M52.5 31 C54 37 52 46 55.5 48.5 C58 50 60.5 47.5 59.5 43.5', 6.4),
        line('M11 36 C8 36 6.5 38.5 7.5 41', 4.6)
      ]]]]
    ]], size)
  }
  const DE = ['0 0 24 24', [
    ['rect', { ...STROKE, 'stroke-width': 1.6, x: 4.5, y: 4.5, width: 15, height: 15, rx: 3 }],
    ...[[9, 9], [15, 15], [15, 9], [9, 15]].map(([cx, cy]) => ['circle', { cx, cy, r: 0.9, fill: 'currentColor' }])
  ]]
  function draw ([viewBox, shapes], size) {
    const NS = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(NS, 'svg')
    for (const [k, v] of Object.entries({ viewBox, width: size, height: size, fill: 'none', 'aria-hidden': 'true' })) svg.setAttribute(k, v)
    const build = (parent, list) => {
      for (const [tag, attrs, children] of list) {
        const e = document.createElementNS(NS, tag)
        for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v)
        if (children) build(e, children)
        parent.appendChild(e)
      }
    }
    build(svg, shapes)
    return svg
  }

  init()

  async function init () {
    const e = await send({ t: 'etat' })
    if (!e?.ok || !e.connecte || location.host === e.serveurHote) return
    host = document.createElement('pb-coffre')
    // A layer above the page: a site that lifts its form (Epic, z-index on its
    // card) would otherwise draw over the elephants. Inline and !important, so the
    // page's own styles cannot move it.
    host.setAttribute('style', 'all:initial!important;position:fixed!important;top:0!important;left:0!important;width:0!important;height:0!important;z-index:2147483647!important;display:block!important')
    shadow = host.attachShadow({ mode: 'closed' })
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(CSS)
    shadow.adoptedStyleSheets = [sheet]
    document.documentElement.appendChild(host)

    let t = null
    // The elephants follow a field that moves at once (an error line pushes it
    // down); new fields are looked for a moment later, once the page settled.
    observer = new MutationObserver(() => { requestAnimationFrame(() => place(false)); clearTimeout(t); t = setTimeout(scan, 300) })
    observer.observe(document.documentElement, OBSERVE)
    scan()
    addEventListener('scroll', () => place(false), true)
    addEventListener('resize', () => place(true))
    setInterval(() => place(true), 800)

    // A field inside a shadow root reaches these listeners retargeted to its host:
    // the real target is the first node of the composed path.
    const real = ev => ev.composedPath()[0]
    document.addEventListener('focusin', ev => { const en = !quiet && entryOf(real(ev)); if (en) openMenu(en, false) }, true)
    document.addEventListener('pointerdown', ev => { if (menu && !ev.composedPath().includes(host) && real(ev) !== menuEntry?.input) closeMenu() }, true)
    document.addEventListener('keydown', ev => {
      if (ev.key === 'Escape') closeMenu()
      const el = real(ev)
      if (ev.key === 'Enter' && (el?.type === 'password' || entryOf(el))) capture(el)
    }, true)
    document.addEventListener('submit', ev => capture(ev.target), true)
    document.addEventListener('click', ev => {
      // A click in a field that already had the focus (put there by the page) brings no focusin.
      const en = entryOf(real(ev))
      if (en && !menu) return openMenu(en, false)
      const b = real(ev)?.closest?.('button, input[type=submit], input[type=image], [role=button]')
      if (b && isSubmit(b)) capture(b)
    }, true)

    // From the extension's own pages: its panel (filled values, its size) and its
    // popup (fill this account, show a panel). Never from the page.
    chrome.runtime.onMessage.addListener((m, _sender, reply) => {
      if (m?.t === 'rempli') { const ok = fillAccount(m); if (ok && m.panneau === panel?.id) closePanel(); reply({ rempli: ok }) }
      if (m?.t === 'panneau' && m.panneau === panel?.id) { if (m.fermer) closePanel(); else sizePanel(m.h); reply({}) }
      if (m?.t === 'ouvrir-panneau') { showPanel(m.id); reply({ ok: true }) }
      if (m?.t === 'remplir-compte') reply({ ok: fillFromPopup(m.compte) })
    })
    setTimeout(propose, 900)
  }

  /* ------------------------------ the fields ------------------------------ */

  const visible = el => {
    if (!el.isConnected) return false
    const r = el.getBoundingClientRect()
    if (r.width < 40 || r.height < 14) return false
    // Off the page to the left or the top, where no scroll can bring it: hidden
    // there on purpose (Epic keeps its password field at -9613 px until its turn).
    if (r.right + scrollX <= 0 || r.bottom + scrollY <= 0) return false
    const s = getComputedStyle(el)
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05
  }

  /* Every input of the page in tree order, those inside OPEN shadow roots
     included, each newly met root watched like the document. Closed roots, ours
     among them, stay closed. */
  const roots = new WeakSet()
  function deepInputs () {
    const out = []
    const walk = root => {
      for (const el of root.querySelectorAll('*')) {
        if (el.tagName === 'INPUT') out.push(el)
        if (el.shadowRoot) {
          if (!roots.has(el.shadowRoot)) { roots.add(el.shadowRoot); observer?.observe(el.shadowRoot, OBSERVE) }
          walk(el.shadowRoot)
        }
      }
    }
    walk(document)
    return out
  }

  /** The form a field belongs to, across shadow boundaries; null for a page without one. */
  function formOf (el) {
    for (let e = el; e; e = e.getRootNode()?.host) {
      const f = e.form || e.closest?.('form')
      if (f) return f
    }
    return null
  }
  const inScope = (el, form) => !form || formOf(el) === form
  const acOf = el => (el.getAttribute('autocomplete') || '').toLowerCase()

  /* What a login field looks like, and what it never is. */
  const TEXTY = /^(text|email|tel)$/
  const NOT_LOGIN = /search|recherche|query|otp|one-?time|captcha|coupon|promo|postal|zip/i
  const isTexty = i => TEXTY.test(i.type) && !acOf(i).includes('one-time-code') && !NOT_LOGIN.test(`${i.name} ${i.id} ${i.placeholder || ''}`)
  const LOGIN = /log-?in|sign-?in|connexion|connecter|identifi|authenti|account|compte|session/i
  const SIGNUP = /sign-?up|register|inscription|create-?account|creer-un-compte|join/i
  const NEWSLETTER = /newsletter|abonne|subscribe/i
  const pageSays = re => re.test(`${location.hostname} ${location.pathname} ${document.title}`)

  /** The login field that goes with a password: named so by the site, or the closest one above it. */
  function userFieldFor (pass, form) {
    const fields = deepInputs().filter(i => i !== pass && !i.disabled && isTexty(i) && visible(i) && inScope(i, form))
    const named = fields.filter(i => /username|email/.test(acOf(i)))
    const p = pass.getBoundingClientRect()
    // Login forms are drawn top to bottom: the field just above, or on the left on the same line.
    const closest = list => list
      .map(i => ({ i, r: i.getBoundingClientRect() }))
      .filter(({ r }) => (r.bottom <= p.top + 4 && p.top - r.bottom < 260 && r.right > p.left - 40 && r.left < p.right + 40) ||
        (Math.abs(r.top - p.top) < 8 && r.right <= p.left + 4))
      .sort((a, b) => (p.top - a.r.bottom) - (p.top - b.r.bottom))[0]?.i || null
    return closest(named) || closest(fields) || (form ? named[0] || null : null)
  }

  function isNewPassword (p, form) {
    const ac = acOf(p)
    if (ac.includes('current-password')) return false
    const shown = deepInputs().filter(i => i.type === 'password' && visible(i) && inScope(i, form)).length
    if (shown >= 2) return true
    const signup = SIGNUP.test(location.pathname) || /new|confirm|signup|sign-up|register|creat|inscri/i.test(`${p.name} ${p.id}`)
    // Some login pages mark their only password new-password (TikTok): the page says login.
    if (ac.includes('new-password')) return signup || !pageSays(LOGIN)
    return signup
  }

  /* The first step of a login in two: a login field with no password beside it,
     named so by the site, or alone in a form that says it logs in. A newsletter
     form never counts. */
  function isFirstStep (i, inputs) {
    const ac = acOf(i)
    const strong = /\busername\b/.test(ac) || (/\bemail\b/.test(ac) && ac.includes('webauthn'))
    const named = /\bemail\b/.test(ac) || i.type === 'email' || /user|login|e-?mail|identifi|account|compte/i.test(`${i.name} ${i.id}`)
    if (!strong && !named) return false
    const form = formOf(i)
    const text = (form?.innerText || '').slice(0, 600)
    if (NEWSLETTER.test(text)) return false
    const others = inputs.filter(x => x !== i && visible(x) && inScope(x, form) && (x.type === 'password' || isTexty(x)))
    if (others.some(x => x.type === 'password')) return false
    if (strong) return true
    if (!form || others.length) return false
    return pageSays(LOGIN) || LOGIN.test(text) || /suivant|next|continu/i.test(text)
  }

  function scan () {
    const inputs = deepInputs()
    for (const p of inputs) {
      if (p.type !== 'password' || known.has(p) || !visible(p)) continue
      known.add(p)
      const form = formOf(p)
      if (isNewPassword(p, form)) { add({ input: p, kind: 'new', pass: p, form }); continue }
      const user = userFieldFor(p, form)
      add({ input: p, kind: 'login', user, pass: p, form })
      const first = user && entryOf(user)          // a first step whose password just showed up (X)
      if (first) first.pass = p
      else if (user && !known.has(user)) { known.add(user); add({ input: user, kind: 'login', user, pass: p, form }) }
    }
    for (const i of inputs) {
      if (known.has(i) || i.disabled || i.readOnly || !isTexty(i) || !visible(i) || !isFirstStep(i, inputs)) continue
      known.add(i)
      add({ input: i, kind: 'login', user: i, pass: null, form: formOf(i) })
    }
    place(true)
    // A field the page focused itself on load (Google, X, Proton): the menu opens
    // as if the person had clicked there, once.
    let active = document.activeElement
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement
    const en = entryOf(active)
    if (en && !menu && !settled.has(en)) { settled.add(en); openMenu(en, false) }
  }

  function add (en) {
    const b = document.createElement('button')
    b.className = 'badge'; b.type = 'button'; b.title = 'Probo Brain Password'
    b.setAttribute('aria-label', 'Probo Brain Password')
    b.appendChild(elephant(18))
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

  /* A field the page covers (its own dialog, a banner) keeps its elephant hidden:
     above everything, it would float over whatever hides the field. */
  function covered (input, r) {
    // Covered only if no point of its middle line reaches it (Bluesky shows its
    // welcome dialog over its login form). The field counts through the shadow
    // hosts it lives in: the page sees those, not the field.
    const y = r.top + r.height / 2
    for (const f of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      const top = document.elementsFromPoint(r.left + r.width * f, y).find(n => n !== host)
      if (!top) return false
      for (let e = input; e; e = e.getRootNode()?.host) if (e === top || e.contains?.(top) || top.contains?.(e)) return false
    }
    return true
  }

  function place (measure) {
    for (let i = entries.length - 1; i >= 0; i--) {
      const en = entries[i]
      if (!en.input.isConnected) { en.badge.remove(); entries.splice(i, 1); continue }
      const r = en.input.getBoundingClientRect()
      const show = visible(en.input) && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && !covered(en.input, r)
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
    // The name gives way when room runs short, never the site.
    t.append(elephant(14), el('span', null, 'Probo Brain Password'), el('b', null, `· ${location.hostname.replace(/^www\./, '')}`))
    menu.append(t, ...children)
    shadow.appendChild(menu)
    menuEntry = en
    placeMenu()
  }

  async function loadAccounts () {
    if (accounts && Date.now() - accountsAt < 30000) return { ok: true, comptes: accounts, choisi: chosen }
    const r = await send({ t: 'comptes' })
    if (r?.ok) { accounts = r.comptes; accountsAt = Date.now(); if (chosen == null && r.choisi != null) chosen = r.choisi }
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
    const first = chosen ?? r.choisi
    const list = [...r.comptes.filter(c => c.id === first), ...r.comptes.filter(c => c.id !== first)]
    showMenu(en, list.map(c => {
      const row = el('button', 'row'); row.type = 'button'
      const tx = el('span', 'tx'); tx.append(el('b', null, c.titre), el('small', null, c.identifiant || 'sans identifiant'))
      let siteHost = ''
      try { siteHost = new URL(/^https?:\/\//.test(c.site) ? c.site : `https://${c.site}`).hostname } catch {}
      row.append(favicon(siteHost || location.hostname, c.titre), tx)
      row.addEventListener('mousedown', ev => ev.preventDefault())
      row.addEventListener('click', () => { closeMenu(); choose(en, c) })
      return row
    }))
  }

  /* An account chosen for this login form, in the menu or in the popup. */
  async function choose (en, c, fromPopup = false) {
    const pass = en.pass?.isConnected && visible(en.pass) ? en.pass : null
    if (!pass) {
      // The first step of a login in two: the login only, at once. The
      // background keeps the choice for the password on the next screen.
      if (en.user && c.identifiant) { setValue(en.user, c.identifiant); rest(en.user) }
      chosen = c.id
      send({ t: 'choisir', compte: c.id, identifiant: c.identifiant })
      return
    }
    target = { user: en.user?.isConnected && visible(en.user) ? en.user : null, pass }
    const r = await send({ t: 'remplir', compte: c.id, titre: c.titre, identifiant: c.identifiant, depuis: fromPopup ? 'popup' : '' })
    if (r?.ok && r.id) showPanel(r.id)
  }

  /* The popup's « Remplir »: the login form on screen, its password field first. */
  function fillFromPopup (c) {
    const shown = entries.filter(en => en.kind === 'login' && visible(en.input))
    const en = shown.find(en => en.pass?.isConnected && visible(en.pass)) || shown.find(en => !en.pass)
    if (!en || !c) return false
    choose(en, c, true)
    return true
  }

  /* ------------------------------ the panel ------------------------------ */

  /* The extension's panel, top right, where its button sits in the toolbar. It
     shows once it has told its height, so it never flashes empty. Transparent
     until then, not hidden: the browser stops the timers of a hidden frame. */
  function showPanel (id) {
    closeMenu()
    closePanel()
    const frame = document.createElement('iframe')
    frame.className = 'panneau'
    frame.src = chrome.runtime.getURL(`panneau.html#${id}`)
    // The panel makes the passkey touch itself: the page lends it that right
    // (a page that forbids it to its frames gets a tab instead, see panneau.js).
    frame.allow = 'publickey-credentials-get; clipboard-write'
    frame.title = 'Probo Brain Password'
    shadow.appendChild(frame)
    panel = { frame, id }
  }

  function sizePanel (h) {
    if (!panel || !(h > 0)) return
    panel.frame.style.height = `${Math.ceil(h)}px`
    requestAnimationFrame(() => panel?.frame.classList.add('vu'))
  }

  function closePanel () { panel?.frame.remove(); panel = null }

  /* ------------------------------ filling ------------------------------ */

  /* A field the page's framework will notice: the native setter, then the events.
     Like a person: into the field, the value, then out of it. Some forms only take
     a value when the field is left (Angular's updateOn: 'blur'): without the
     blur, the site still says « Champ obligatoire » under a filled field. */
  function setValue (input, value) {
    if (!input) return
    // Focused by the script, not by the person: the menu stays closed.
    const en = entryOf(input)
    if (en) settled.add(en)
    quiet = true
    try {
      input.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new Event('change', { bubbles: true }))
      input.blur()
    } finally { quiet = false }
  }

  /** The cursor back where the person goes next: Enter then sends the form. */
  function rest (input) {
    if (!input?.isConnected) return
    quiet = true
    try { input.focus() } finally { quiet = false }
  }

  /** Says whether it filled: the panel tells about a page that changed meanwhile. */
  function fillAccount ({ identifiant, mdp }) {
    if (!target?.pass?.isConnected) return false
    if (target.user?.isConnected && identifiant) setValue(target.user, identifiant)
    setValue(target.pass, mdp)
    rest(target.pass)
    target = null
    return true
  }

  function fillGenerated (en, mdp) {
    const fields = deepInputs().filter(i => i.type === 'password' && visible(i) && inScope(i, en.form) && !acOf(i).includes('current-password'))
    for (const f of fields.length ? fields : [en.input]) setValue(f, mdp)
    rest(en.input)
    // Kept now, not at the sending: whatever the site does next, the password
    // it was given is offered to the vault once the sign-up is over.
    const user = userFieldFor(en.input, en.form)
    send({ t: 'retenir', identifiant: user?.value?.trim() || '', mdp, nom: siteName(), genere: true })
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

  /* The site's own name, when it says it (og:site_name: « GitHub »); the
     background falls back on the domain. */
  function siteName () {
    const meta = sel => document.querySelector(sel)?.content?.trim() || ''
    const n = meta('meta[property="og:site_name"]') || meta('meta[name="application-name"]') || meta('meta[name="apple-mobile-web-app-title"]')
    return n.length <= 40 ? n : ''
  }

  function capture (node) {
    const form = node?.tagName === 'FORM' ? node : formOf(node)
    const inputs = deepInputs().filter(i => inScope(i, form))
    const filled = inputs.filter(i => i.type === 'password' && i.value)
    if (!filled.length) {
      // The first step of a login in two: the login typed is kept for the tab,
      // the offer at the end of the login needs it.
      const first = inputs.find(i => i.value && entryOf(i) && !entryOf(i).pass)
      if (first) send({ t: 'identifiant', identifiant: first.value.trim() })
      return
    }
    const fresh = filled.find(i => acOf(i).includes('new-password')) || filled[filled.length - 1]
    const user = userFieldFor(filled[0], form)
    send({ t: 'retenir', identifiant: user?.value?.trim() || '', mdp: fresh.value, nom: siteName() })
    // A login that stays on the page (an app that redraws itself) is looked at
    // again once its form had time to go away.
    setTimeout(propose, 1200)
    setTimeout(propose, 4000)
    accounts = null
  }

  /* A login is over when no password field is left on screen: the form went away,
     or the next page has none. A refused login shows the field again: nothing is
     offered, and the login typed next replaces the one kept. */
  async function propose () {
    if (panel || deepInputs().some(i => i.type === 'password' && visible(i))) return
    const r = await send({ t: 'proposer' })
    if (r?.ok && r.id && !panel) showPanel(r.id)
  }
})()
