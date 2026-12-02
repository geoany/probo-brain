/**
 * The extension inside web pages.
 *
 * - On a login form, a small elephant sits in the fields; focusing one opens the
 *   accounts of this site (name and login only). Choosing one opens the passkey
 *   window, and the touched account comes back here to be filled in.
 * - On a "new password" field, it offers a generated password.
 * - When a form with a password is sent, the login and password are handed to the
 *   background, which asks the vault whether it knows them; if not (or if the
 *   password changed), a bar offers to save them.
 *
 * Everything drawn here lives in a CLOSED shadow root: the page cannot read the
 * list of accounts. Styles go through a constructed stylesheet, which a page's
 * Content-Security-Policy does not block. This script never sees the device
 * token, and the host it asks about is read by the background from the tab.
 */
(() => {
  if (window.top !== window || window.__proboBrain) return
  window.__proboBrain = true

  const send = m => chrome.runtime.sendMessage(m).catch(e => ({ ok: false, erreur: e.message }))
  const ELEPHANT = chrome.runtime.getURL('elephant.svg')
  const entries = []                  // { input, kind: 'login' | 'new', user, pass, form, badge }
  const known = new WeakSet()
  let shadow = null; let host = null
  let menu = null; let menuEntry = null
  let bar = null
  let target = null                   // the fields waiting for a filled account
  let accounts = null; let accountsAt = 0

  const CSS = `
    :host{all:initial}
    *{box-sizing:border-box}
    .badge{position:fixed;z-index:2;width:22px;height:22px;border:0;padding:0;margin:0;background:transparent;cursor:pointer;
      display:flex;align-items:center;justify-content:center;border-radius:2px;opacity:.8}
    .badge:hover{opacity:1;background:rgba(104,164,240,.16)}
    .badge img{width:18px;height:18px;display:block}
    .menu,.bar{font:500 13px/1.35 system-ui,-apple-system,'Segoe UI',sans-serif;color:#e6e7ec;background:#16161b;
      border:1px solid #2e2e38;border-radius:2px;box-shadow:0 14px 36px rgba(0,0,0,.45)}
    .menu{position:fixed;z-index:3;padding:6px;display:flex;flex-direction:column;gap:2px;min-width:260px;max-width:380px}
    .t{display:flex;align-items:center;gap:6px;padding:6px 8px 4px;font:600 11px/1 system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:#6d6f7d}
    .t img{width:14px;height:14px}
    .row{display:flex;align-items:center;gap:10px;width:100%;padding:8px;border:0;border-radius:2px;background:transparent;color:inherit;
      font:inherit;text-align:left;cursor:pointer}
    .row:hover,.row:focus{background:#1f1f27;box-shadow:inset 2px 0 0 #68a4f0;outline:0}
    .fav{flex:none;width:26px;height:26px;border-radius:2px;background:#f3f5f9;display:flex;align-items:center;justify-content:center;
      font:600 12px/1 system-ui,sans-serif;color:#5b6170;overflow:hidden}
    .fav img{width:16px;height:16px}
    .fav.de{background:transparent;border:1px solid #2e2e38;color:#68a4f0}
    .tx{display:flex;flex-direction:column;min-width:0}
    .tx b{font-weight:500;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .tx small{color:#9a9cab;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .gen{font:500 12.5px/1.3 ui-monospace,Consolas,monospace;color:#68a4f0;word-break:break-all}
    .msg{padding:8px;color:#9a9cab}
    .bar{position:fixed;z-index:4;top:12px;right:12px;width:390px;max-width:calc(100vw - 24px);padding:12px 14px;
      display:grid;grid-template-columns:auto 1fr;gap:10px 12px;align-items:center;
      border-color:rgba(104,164,240,.35);box-shadow:inset 0 2px 0 #68a4f0,0 14px 36px rgba(0,0,0,.45)}
    .bar b{color:#fff;font-weight:600}
    .boutons{grid-column:1/-1;display:flex;justify-content:flex-end;gap:8px}
    .btn{height:32px;padding:0 12px;border:1px solid #2e2e38;border-radius:2px;background:transparent;color:#c3c5cf;
      font:500 12.5px/1 system-ui,sans-serif;cursor:pointer}
    .btn:hover{border-color:#6d6f7d;color:#fff}
    .btn.prim{background:#2f6fd0;border-color:#2f6fd0;color:#fff}
    .btn.nu{border-color:transparent;color:#9a9cab}
  `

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
    addEventListener('scroll', place, true)
    addEventListener('resize', place)
    setInterval(place, 800)

    document.addEventListener('focusin', ev => { const en = entryOf(ev.target); if (en) openMenu(en, false) }, true)
    document.addEventListener('pointerdown', ev => { if (menu && !ev.composedPath().includes(host) && ev.target !== menuEntry?.input) closeMenu() }, true)
    document.addEventListener('keydown', ev => {
      if (ev.key === 'Escape') closeMenu()
      if (ev.key === 'Enter' && ev.target?.type === 'password') capture(ev.target.form || document)
    }, true)
    document.addEventListener('submit', ev => capture(ev.target), true)
    document.addEventListener('click', ev => {
      const b = ev.target?.closest?.('button, input[type=submit], [role=button]')
      if (b) capture(b.closest('form') || document)
    }, true)

    chrome.runtime.onMessage.addListener(m => {
      if (m?.t === 'rempli') fillAccount(m)
      if (m?.t === 'enregistre') showDone(m.texte)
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
    place()
  }

  function add (en) {
    const b = document.createElement('button')
    b.className = 'badge'; b.type = 'button'; b.title = 'Probo Brain'
    const img = document.createElement('img'); img.src = ELEPHANT; img.alt = ''
    b.appendChild(img)
    b.addEventListener('mousedown', ev => ev.preventDefault())
    b.addEventListener('click', () => { en.input.focus(); openMenu(en, true) })
    shadow.appendChild(b)
    en.badge = b
    entries.push(en)
  }

  const entryOf = el => entries.find(en => en.input === el)

  function place () {
    for (let i = entries.length - 1; i >= 0; i--) {
      const en = entries[i]
      if (!en.input.isConnected) { en.badge.remove(); entries.splice(i, 1); continue }
      const r = en.input.getBoundingClientRect()
      const show = visible(en.input) && r.bottom > 0 && r.top < innerHeight
      en.badge.style.display = show ? 'flex' : 'none'
      if (show) {
        en.badge.style.left = `${Math.round(r.right - 28)}px`
        en.badge.style.top = `${Math.round(r.top + (r.height - 22) / 2)}px`
      }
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

  /* The icons of the app (web/src/Icons.jsx): single-stroke drawings, never a typed character. */
  const ICONS = {
    de: '<rect x="4.5" y="4.5" width="15" height="15" rx="3" /><circle cx="9" cy="9" r=".6" fill="currentColor" /><circle cx="15" cy="15" r=".6" fill="currentColor" /><circle cx="15" cy="9" r=".6" fill="currentColor" /><circle cx="9" cy="15" r=".6" fill="currentColor" />',
    coche: '<path d="m4.5 12.5 5 5 10-11" />'
  }
  function icon (name) {
    const f = el('span', 'fav de')
    const svg = new DOMParser().parseFromString(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`,
      'image/svg+xml').documentElement
    f.appendChild(document.importNode(svg, true))
    return f
  }

  function favicon (siteHost, name) {
    const f = el('span', 'fav', (name || siteHost || '?').slice(0, 1).toUpperCase())
    if (siteHost) {
      send({ t: 'icone', hote: siteHost }).then(r => {
        if (!r?.url) return
        const img = el('img'); img.alt = ''
        img.onload = () => { f.textContent = ''; f.appendChild(img) }
        img.src = r.url
      })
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
    const img = el('img'); img.src = ELEPHANT; img.alt = ''
    t.append(img, document.createTextNode(`Probo Brain · ${location.hostname.replace(/^www\./, '')}`))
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
      row.append(icon('de'), tx)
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

  function fillAccount ({ identifiant, mdp }) {
    if (!target) return
    if (target.user && identifiant) setValue(target.user, identifiant)
    setValue(target.pass, mdp)
    target = null
  }

  function fillGenerated (en, mdp) {
    const scope = en.form || document
    const fields = [...scope.querySelectorAll('input[type=password]')]
      .filter(i => visible(i) && !(i.autocomplete || '').toLowerCase().includes('current-password'))
    for (const f of fields.length ? fields : [en.input]) setValue(f, mdp)
  }

  /* ------------------------------ saving ------------------------------ */

  function capture (node) {
    const scope = node?.tagName === 'FORM' ? node : (node?.closest?.('form') || document)
    const filled = [...scope.querySelectorAll('input[type=password]')].filter(i => i.value)
    if (!filled.length) return
    const fresh = filled.find(i => (i.autocomplete || '').toLowerCase().includes('new-password')) || filled[filled.length - 1]
    const user = userFieldFor(filled[0], scope)
    send({ t: 'retenir', identifiant: user?.value || '', mdp: fresh.value })
    setTimeout(propose, 1500)
  }

  async function propose () {
    if (bar) return
    const r = await send({ t: 'aProposer' })
    if (!r?.ok || !r.proposer || bar) return
    bar = el('div', 'bar')
    const text = el('span')
    if (r.etat === 'nouveau') {
      text.append('Enregistrer ', el('b', null, r.identifiant || 'ce compte'), ' sur ', el('b', null, r.hote), ' dans le coffre ?')
    } else {
      text.append('Mettre à jour le mot de passe de ', el('b', null, r.titre || r.hote), r.identifiant ? ` (${r.identifiant})` : '', ' ?')
    }
    const no = el('button', 'btn nu', 'Pas maintenant'); no.type = 'button'
    const yes = el('button', 'btn prim', r.etat === 'nouveau' ? 'Enregistrer' : 'Mettre à jour'); yes.type = 'button'
    const buttons = el('span', 'boutons'); buttons.append(no, yes)
    bar.append(favicon(r.hote, r.titre || r.hote), text, buttons)
    shadow.appendChild(bar)
    arrive(bar)
    no.addEventListener('click', () => { send({ t: 'oublier' }); bar.remove(); bar = null })
    yes.addEventListener('click', async () => {
      yes.disabled = true
      const s = await send({ t: 'enregistrer', etat: r.etat, compte: r.compte, titre: r.titre })
      if (!s?.ok) { text.textContent = s?.erreur || 'Échec de l\'enregistrement.'; yes.disabled = false; return }
      if (s.fait) showDone(`${r.hote} est dans le coffre.`)
      else { text.textContent = 'Touche ta passkey dans la fenêtre Probo Brain.'; buttons.remove() }
    })
  }

  /* The bar arrives from elsewhere, like a line in the app (web/src/fx.js, arrivee):
     it unrolls from the left with a blue glow and a marker that fades. Skipped when
     the system asks for reduced motion. */
  function arrive (node) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const ease = 'cubic-bezier(.22,.9,.28,1)'
    node.animate([
      { clipPath: 'inset(0 100% 0 0)', transform: 'translateX(-12px)' },
      { clipPath: 'inset(0 0 0 0)', transform: 'none' }
    ], { duration: 420, easing: ease, fill: 'backwards' })
    node.animate([
      { backgroundColor: '#1d2a3d' },
      { backgroundColor: '#16161b' }
    ], { duration: 1900, easing: 'linear' })
  }

  function showDone (texte) {
    if (!bar) { bar = el('div', 'bar'); shadow.appendChild(bar) }
    bar.replaceChildren(icon('coche'), el('span', null, texte))
    accounts = null
    setTimeout(() => { bar?.remove(); bar = null }, 3000)
  }
})()
