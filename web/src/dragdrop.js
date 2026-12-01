import { useCallback, useRef, useState } from 'react'

/**
 * Moving a task with the handle, with a finger as with a mouse.
 *
 * A single system for both: the browser's native drag-and-drop
 * (`draggable`, `dataTransfer`) does NOT fire under a finger on mobile.
 * The application is used on the phone: native dragging was therefore dead
 * code there, and it is replaced here by `pointer` events, which the mouse
 * and the finger both emit.
 *
 * The gesture: you press on the rectangle to the left of the line and move.
 *  - released without moving  -> it is a click, the line gets selected;
 *  - released after moving    -> the line lands where you let go, ALONE
 *    (a line already selected with others carries the selection, and
 *    Shift+handle sweeps with the brush: batches are always explicit).
 * The six-pixel threshold stops a trembling finger from turning a selection
 * into a move.
 *
 * The target is read in the DOM under the pointer, not in React state: this
 * way we cross the week columns, the day view and the day
 * rail without those three screens needing to know each other.
 */

const THRESHOLD = 6      // pixels before a press becomes a move
const MARGIN = 64     // distance to an edge that triggers auto-scroll
const SPEED = 14   // pixels per auto-scroll frame

export function useTaskDrag ({ onTap, onDrop, onPaint }) {
  const [drag, setDrag] = useState(null)
  const raf = useRef(null)
  const pos = useRef({ x: 0, y: 0 })

  const stopScroll = () => {
    if (raf.current) cancelAnimationFrame(raf.current)
    raf.current = null
  }

  const scrollLoop = useCallback(() => {
    raf.current = requestAnimationFrame(scrollLoop)
    scrollNearEdge(pos.current.x, pos.current.y)
  }, [])

  const grab = useCallback((e, t) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()

    const start = { x: e.clientX, y: e.clientY }
    const mods = { range: e.shiftKey, toggle: e.ctrlKey || e.metaKey }
    let started = false
    const visited = new Set([t.id])
    pos.current = start

    const move = ev => {
      pos.current = { x: ev.clientX, y: ev.clientY }
      if (!started) {
        if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < THRESHOLD) return
        started = true
        // Prevents text selection and page scrolling while
        // carrying a line: without that, the finger scrolls the list.
        document.body.classList.add('dragging')
        scrollLoop()
      }
      const cible = targetUnder(ev.clientX, ev.clientY, t.id)
      if (cible?.type === 'row') visited.add(cible.id)
      setDrag({
        id: t.id, texte: t.content || '', x: ev.clientX, y: ev.clientY, cible,
        n: mods.range ? visited.size : 1
      })
    }

    const finish = ev => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', cancel)
      document.body.classList.remove('dragging')
      stopScroll()
      setDrag(null)
      if (!started) { onTap?.(t.id, mods); return }
      const cible = targetUnder(ev.clientX, ev.clientY, t.id)
      // Dropped on itself: the line does not move. Before, the carried line
      // was ignored under the pointer and the drop landed on the DAY that
      // contains it, so at the bottom of the list.
      if (cible?.type === 'self') return
      // Plain dragging is a PURE move of a single line: crossing lines on the
      // way no longer paints a selection and no longer brings the batch.
      // The old behaviour stole the destination (past two swept lines, the drop
      // became a selection and the line did not move).
      // Batch gestures remain reachable: Shift+handle sweeps with the brush
      // (or carries the sweep to a day), and dropping a line already
      // SELECTED carries the whole selection (handled in dropTask, in App).
      const toDay = cible?.type === 'day'
      if (mods.range && !toDay && visited.size > 1) { onPaint?.([...visited]); return }
      const aussi = mods.range && visited.size > 1 ? { aussi: [...visited] } : undefined
      if (cible) onDrop?.(t.id, cible, aussi)
    }

    const cancel = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', cancel)
      document.body.classList.remove('dragging')
      stopScroll()
      setDrag(null)
    }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', cancel)
  }, [scrollLoop, onDrop, onPaint, onTap])

  return { drag, grab }
}

/**
 * What is under the pointer, translated into a drop intention.
 *
 * The DOM is queried rather than state: the ghost is `pointer-events:none`,
 * so `elementFromPoint` really returns what is underneath. A line wins
 * over a day, otherwise a precise position inside a day could never be
 * aimed at.
 */
function targetUnder (x, y, carriedId) {
  const el = document.elementFromPoint(x, y)
  if (!el?.closest) return null

  const row = el.closest('.orow[data-id]')
  if (row) {
    if (Number(row.dataset.id) === carriedId) return { type: 'self' }
    return { type: 'row', id: Number(row.dataset.id), mode: zone(x, y, row) }
  }

  // Week column, day view, or day-rail pill:
  // any element carrying a day is a valid target.
  const dayZone = el.closest('[data-day]')
  if (!dayZone?.dataset.day) return null

  // Above the first line, the first place is wanted. Without that, aiming a
  // little too high sent the line to the BOTTOM of the day, opposite to the gesture.
  const firstRow = dayZone.querySelector('.orow[data-id]')
  if (firstRow && y < firstRow.getBoundingClientRect().top) {
    const id = Number(firstRow.dataset.id)
    return id === carriedId ? { type: 'self' } : { type: 'row', id, mode: 'before' }
  }
  return { type: 'day', day: dayZone.dataset.day }
}

/**
 * Where the line falls on the one being hovered: above, below, or as a
 * sub-task.
 *
 * The switch to sub-task is measured on the TEXT width, never on the line's:
 * a line fills the whole column, its middle falls far past the end of the
 * words and you would have to aim at the empty space on the right to indent. A
 * 35-pixel floor keeps a usable insertion area on a very short word,
 * otherwise "Test" would switch to sub-task from the second character.
 */
function zone (x, y, el) {
  const r = el.getBoundingClientRect()
  const texte = el.querySelector('.oedit')
  let pivot = r.left + r.width / 2
  if (texte) {
    const leftEdge = texte.getBoundingClientRect().left
    pivot = Math.min(leftEdge + Math.max(35, textWidth(texte) / 2), r.right - 24)
  }
  if (x > pivot) return 'child'
  return (y - r.top) / r.height < 0.5 ? 'before' : 'after'
}

/**
 * Width really occupied by the words, not by the block containing them: a
 * text field takes all the available room even if it only contains two
 * words.
 */
function textWidth (el) {
  const r = document.createRange()
  r.selectNodeContents(el)
  const rects = [...r.getClientRects()]
  if (!rects.length) return el.getBoundingClientRect().width
  const leftEdge = Math.min(...rects.map(x => x.left))
  const rightEdge = Math.max(...rects.map(x => x.right))
  return Math.max(40, rightEdge - leftEdge)
}

/**
 * Automatic scrolling when you come near an edge.
 *
 * Indispensable with a finger: the week scrolls horizontally and a busy day
 * scrolls vertically, yet during a move the finger can no longer scroll
 * anything itself.
 */
function scrollNearEdge (x, y) {
  const el = document.elementFromPoint(x, y)
  if (!el?.closest) return

  const h = el.closest('.board')
  if (h) {
    const r = h.getBoundingClientRect()
    if (x < r.left + MARGIN) h.scrollLeft -= SPEED
    else if (x > r.right - MARGIN) h.scrollLeft += SPEED
  }

  const v = el.closest('.colbody, .zoom')
  if (v) {
    const r = v.getBoundingClientRect()
    if (y < r.top + MARGIN) v.scrollTop -= SPEED
    else if (y > r.bottom - MARGIN) v.scrollTop += SPEED
  }
}
