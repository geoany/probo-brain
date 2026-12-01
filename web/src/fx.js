/*
 * Motion, from the design direction (DESIGN.md, "Motion").
 *
 * Every animation here says something: what got done, where a line went, who
 * wrote it. They are rectangles only (sweeps, segments, square waves, a 2 px
 * blue marker), they play once, and they never block a gesture: the state is
 * already final when they start, the animation only shows the way there.
 *
 * They run on the Web Animations API rather than CSS classes, on purpose:
 * React rewrites `className` on every render, which would cut a class-driven
 * animation short the moment anything else on the screen changes.
 *
 * Everything is skipped when the system asks for reduced motion.
 *
 * No arbitrary limit, anywhere: every animation works for any number of items.
 * A cascade is spread over a fixed time (the more lines, the shorter the step
 * between two of them), it is never cut at a count. A page of three lines and a
 * page of three hundred move the same way.
 */

/** The step between two items of a cascade: `max` ms at most, and the whole
    cascade fits in `total` ms however many items there are. */
const pas = (n, max, total) => Math.min(max, total / Math.max(1, n))

export const EASE = 'cubic-bezier(.22,.9,.28,1)'
export const EASE_IN = 'cubic-bezier(.6,0,.9,.4)'

const reduit = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
const rnd = (a, b) => a + Math.random() * (b - a)

/* A fixed layer over a rectangle of the screen, for pieces that must fly over
   everything (confetti, the line going to "À définir"). Removed when empty. */
function calque (rect = { left: 0, top: 0, width: innerWidth, height: innerHeight }) {
  const c = document.createElement('div')
  c.className = 'fx-calque'
  Object.assign(c.style, { left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px' })
  document.body.appendChild(c)
  return c
}

const COULEURS = ['var(--acc)', 'var(--ok)', 'var(--opt)', 'var(--warn)', 'var(--txt)']

/** Confetti made of rectangles. Full mode: two cannons from the bottom corners
    of `host`. Mini mode (`{ mini, x, y }` in viewport coordinates): a handful
    bursting from one point. */
export function confettis (host, o = {}) {
  if (reduit()) return
  const mini = !!o.mini
  const r = (host || document.body).getBoundingClientRect()
  const c = calque(r)
  const n = o.n || (mini ? 16 : 44)
  const couleurs = o.couleurs || COULEURS
  const dur = mini ? 800 : 1500
  let fini = 0
  for (let i = 0; i < n; i++) {
    const p = document.createElement('i')
    p.className = 'fx-piece'
    const w = mini ? rnd(4, 6) : rnd(5, 8)
    const h = mini ? rnd(8, 12) : rnd(9, 15)
    p.style.cssText = `width:${w}px;height:${h}px;background:${couleurs[i % couleurs.length]}`
    c.appendChild(p)
    let ox, oy, vx, up, fin
    if (mini) {
      ox = o.x - r.left; oy = o.y - r.top; vx = rnd(-64, 64); up = rnd(26, 64); fin = oy + rnd(14, 40)
    } else {
      const g = i % 2 === 0
      ox = g ? 8 : r.width - 8; oy = r.height - 4
      vx = (g ? 1 : -1) * rnd(0.08, 0.46) * r.width; up = rnd(0.42, 0.92) * r.height; fin = r.height + 24
    }
    const rot = rnd(-300, 300)
    const a = p.animate([
      { transform: `translate(${ox}px,${oy}px) rotate(0deg)`, opacity: 1, easing: EASE },
      { transform: `translate(${ox + vx * 0.55}px,${oy - up}px) rotate(${rot * 0.5}deg)`, opacity: 1, offset: 0.42, easing: EASE_IN },
      { transform: `translate(${ox + vx}px,${fin}px) rotate(${rot}deg)`, opacity: mini ? 0 : 1 }
    ], { duration: dur * rnd(0.85, 1.15), delay: rnd(0, mini ? 60 : 180), fill: 'forwards' })
    a.onfinish = () => { if (++fini === n) c.remove() }
  }
}

/** The day is won: the top edge is swept in blue, every segment of the
    progress bar stands up one after the other, then the cannons fire. */
export function journeeReussie (host, barre) {
  if (reduit() || !host) return
  if (barre) {
    ;[...barre.querySelectorAll('i:not(.bonus)')].forEach((seg, n) => seg.animate(
      [{ transform: 'none' }, { transform: 'scaleY(2.4)', offset: 0.4 }, { transform: 'none' }],
      { duration: 500, delay: 300 + n * 60, easing: EASE }))
  }
  const r = host.getBoundingClientRect()
  const c = calque({ left: r.left, top: r.top, width: r.width, height: 2 })
  const trait = document.createElement('i')
  trait.className = 'fx-trait'
  c.appendChild(trait)
  trait.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)', offset: 0.6 }, { transform: 'scaleX(1)', opacity: 0 }],
    { duration: 900, delay: 300, easing: EASE, fill: 'both' }).onfinish = () => c.remove()
  confettis(host)
}

/** An optional line is done: a few rectangles burst from its box, and a
    "+1 bonus" label rises from the bonus segment of the progress bar. */
export function bonus (caseEl, segment) {
  if (reduit() || !caseEl) return
  const cr = caseEl.getBoundingClientRect()
  confettis(document.body, { mini: true, x: cr.left + cr.width / 2, y: cr.top + cr.height / 2, couleurs: ['var(--opt)', 'var(--acc)', 'var(--opt)', 'var(--ok)'] })
  if (!segment) return
  const sr = segment.getBoundingClientRect()
  const c = calque()
  const t = document.createElement('i')
  t.className = 'fx-bonus'
  t.textContent = '+1 bonus'
  c.appendChild(t)
  const x = Math.max(4, sr.left + sr.width / 2 - t.offsetWidth / 2)
  t.animate([
    { transform: `translate(${x}px,${sr.top - 6}px)`, opacity: 0 },
    { transform: `translate(${x}px,${sr.top - 22}px)`, opacity: 1, offset: 0.25 },
    { transform: `translate(${x}px,${sr.top - 40}px)`, opacity: 0 }
  ], { duration: 1200, easing: EASE, fill: 'forwards' }).onfinish = () => c.remove()
}

/** A line checked: a square wave leaves the box. The fill, the check mark and
    the strike-through are CSS transitions on the final state. */
export function onde (caseEl) {
  if (reduit() || !caseEl) return
  const r = caseEl.getBoundingClientRect()
  const c = calque()
  const o = document.createElement('i')
  o.className = 'fx-onde'
  Object.assign(o.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' })
  c.appendChild(o)
  o.animate([{ opacity: 0.9, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(2.6)' }],
    { duration: 520, easing: 'ease-out', fill: 'forwards' }).onfinish = () => c.remove()
}

/** A line written from elsewhere (the assistant, an MCP client, another
    device) unrolls from the left, with a blue glow and a marker that fades. */
export function arrivee (ligne) {
  if (reduit() || !ligne) return
  ligne.animate([
    { clipPath: 'inset(0 100% 0 0)', transform: 'translateX(-12px)' },
    { clipPath: 'inset(0 0 0 0)', transform: 'none' }
  ], { duration: 420, delay: 120, easing: EASE, fill: 'backwards' })
  ligne.animate([
    { backgroundColor: 'color-mix(in srgb, var(--acc) 16%, transparent)', boxShadow: 'inset 2px 0 0 var(--acc)' },
    { boxShadow: 'inset 2px 0 0 var(--acc)', offset: 0.65 },
    { backgroundColor: 'transparent', boxShadow: 'inset 2px 0 0 transparent' }
  ], { duration: 1900, delay: 120, easing: 'linear' })
}

/** A line sent to "À définir": it is framed in blue, folds, and a blue
    rectangle flies to the "À définir" entry, which pulses once. It does not
    come back. `fantome` is a detached clone of the line, taken before it left
    the list; `cible` is the navigation entry. */
export function versADefinir (fantome, depart, cible) {
  if (reduit() || !fantome || !depart) return
  const c = calque()
  Object.assign(fantome.style, { position: 'fixed', left: depart.left + 'px', top: depart.top + 'px', width: depart.width + 'px', height: depart.height + 'px', margin: 0, pointerEvents: 'none' })
  fantome.classList.add('fx-fantome')
  c.appendChild(fantome)
  fantome.animate([
    { boxShadow: 'inset 0 0 0 1px transparent', backgroundColor: 'transparent' },
    { boxShadow: 'inset 0 0 0 1px var(--acc)', backgroundColor: 'var(--acc-bg)', offset: 0.35 },
    { boxShadow: 'inset 0 0 0 1px var(--acc)', backgroundColor: 'var(--acc-bg)', transform: 'scaleY(1)', opacity: 1, offset: 0.6 },
    { boxShadow: 'inset 0 0 0 1px var(--acc)', backgroundColor: 'var(--acc-bg)', transform: 'scaleY(0)', opacity: 0 }
  ], { duration: 640, easing: EASE, fill: 'forwards' })
  if (!cible) { setTimeout(() => c.remove(), 700); return }
  const t = cible.getBoundingClientRect()
  const p = document.createElement('i')
  p.className = 'fx-paquet'
  c.appendChild(p)
  const x0 = depart.left + 10, y0 = depart.top + depart.height / 2 - 3
  const x1 = t.left + t.width / 2 - 5, y1 = t.top + t.height / 2 - 3
  p.animate([
    { transform: `translate(${x0}px,${y0}px) scaleX(4)`, opacity: 0 },
    { transform: `translate(${x0}px,${y0}px) scaleX(4)`, opacity: 1, offset: 0.05 },
    { transform: `translate(${x1}px,${y1}px) scaleX(1)`, opacity: 1, offset: 0.9 },
    { transform: `translate(${x1}px,${y1}px) scaleX(1)`, opacity: 0 }
  ], { duration: 560, delay: 380, easing: EASE, fill: 'both' }).onfinish = () => {
    c.remove()
    cible.animate([
      { boxShadow: '0 0 0 0 transparent' },
      { boxShadow: '0 0 0 3px color-mix(in srgb, var(--acc) 40%, transparent)', offset: 0.4 },
      { boxShadow: '0 0 0 0 transparent' }
    ], { duration: 500, easing: EASE })
  }
}

/** Sub-lines opened under their parent: they slide down into place in one
    go, with the blue marker running along their edge. No text unrolling. */
export function deplier (lignes) {
  if (reduit() || !lignes.length) return
  const step = pas(lignes.length, 28, 260)
  lignes.forEach((l, i) => {
    l.animate([
      { clipPath: 'inset(0 0 100% 0)', transform: 'translateY(-6px)', opacity: 0 },
      { clipPath: 'inset(0 0 0 0)', transform: 'none', opacity: 1 }
    ], { duration: 300, delay: i * step, easing: EASE, fill: 'backwards' })
    l.animate([
      { boxShadow: 'inset 2px 0 0 var(--acc)' },
      { boxShadow: 'inset 2px 0 0 var(--acc)', offset: 0.7 },
      { boxShadow: 'inset 2px 0 0 transparent' }
    ], { duration: 700, delay: i * step })
  })
}

/* ------------------------------------------------------------------------
 * Changing day or view.
 *
 * The old page's TEXT leaves by the left, swept; the lines of the new one come
 * in from the right, one after the other (going back in time mirrors it). The
 * ground never moves: the background and the rules of the page stay put, only
 * what is written travels. React
 * has already replaced the old page when we learn about the change, so the
 * old page is captured as a clone just BEFORE the state changes (`capturer`),
 * then laid over the new one and animated out (`jouer`).
 * ---------------------------------------------------------------------- */

let capture = null

export function capturer (zone) {
  if (reduit() || !zone) { capture = null; return }
  const r = zone.getBoundingClientRect()
  const clone = zone.cloneNode(true)
  clone.removeAttribute('data-day')
  clone.querySelectorAll('[data-day],[data-id]').forEach(n => { n.removeAttribute('data-day'); n.removeAttribute('data-id') })
  clone.querySelectorAll('[contenteditable]').forEach(n => n.removeAttribute('contenteditable'))
  // Only the writing leaves: the clone carries no ground and no rule of its own,
  // the new page's stay in place underneath.
  clone.style.background = 'none'
  clone.querySelectorAll('.zh').forEach(n => { n.style.borderBottomColor = 'transparent' })
  capture = { clone, rect: r, scrollTop: zone.scrollTop }
}

export function oublierCapture () { capture = null }

/** `zone`: the new page; `sens`: 1 forward (next day, or a view further right
    in the navigation), -1 backward. `lignes`: selector of the items that
    enter one after the other. */
export function jouer (zone, sens = 1, lignes = '.orow') {
  const cap = capture
  capture = null
  if (reduit() || !zone) return
  if (cap) {
    const c = calque(cap.rect)
    c.classList.add('fx-page')
    c.appendChild(cap.clone)
    Object.assign(cap.clone.style, { position: 'absolute', inset: 0, margin: 0, overflow: 'hidden' })
    cap.clone.scrollTop = cap.scrollTop
    cap.clone.animate([
      { opacity: 1, transform: 'none', clipPath: 'inset(0 0 0 0)' },
      sens > 0
        ? { opacity: 0, transform: 'translateX(-16px)', clipPath: 'inset(0 100% 0 0)' }
        : { opacity: 0, transform: 'translateX(16px)', clipPath: 'inset(0 0 0 100%)' }
    ], { duration: 260, easing: EASE_IN, fill: 'forwards' }).onfinish = () => c.remove()
  }
  const items = [...zone.querySelectorAll(lignes)]
  const step = pas(items.length, lignes === '.col' ? 42 : 70, 560)
  items.forEach((el, i) => el.animate([
    sens > 0
      ? { opacity: 0, transform: 'translateX(16px)', clipPath: 'inset(0 0 0 100%)' }
      : { opacity: 0, transform: 'translateX(-16px)', clipPath: 'inset(0 100% 0 0)' },
    { opacity: 1, transform: 'none', clipPath: 'inset(0 0 0 0)' }
  ], { duration: 340, delay: (cap ? 200 : 60) + i * step, easing: EASE, fill: 'backwards' }))
}

/** The blue marker under the day title slides in from the side it comes from. */
export function repere (el, sens = 1) {
  if (reduit() || !el) return
  el.animate([
    { transform: `translateX(${sens > 0 ? 86 : -86}px) scaleX(.6)`, opacity: 0.4 },
    { transform: 'none', opacity: 1 }
  ], { duration: 320, easing: EASE })
}

/** The assistant's answer arrives: it is revealed from the top, and a square
    caret blinks at its end for a moment. */
export function reponse (bloc) {
  if (reduit() || !bloc) return
  bloc.animate([{ clipPath: 'inset(0 0 100% 0)' }, { clipPath: 'inset(0 0 0 0)' }],
    { duration: Math.min(900, 240 + bloc.offsetHeight * 2), easing: EASE, fill: 'backwards' })
}
