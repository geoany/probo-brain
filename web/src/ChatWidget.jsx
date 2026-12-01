import { useEffect, useRef, useState } from 'react'
import Chat from './Chat.jsx'
import { IconClose } from './Icons.jsx'

/**
 * The chat as an OS window.
 *
 * Three places, and the memory of the last one:
 *  - docked right or left: a column of the window, the content tightens
 *    on one side like in VS Code;
 *  - docked at the bottom: a band above the navigation bar;
 *  - free: a real floating window, grabbed by its header, placed where
 *    one drops it, resizable by its bottom-right corner.
 *
 * Dragging from a dock towards the middle makes it float at the drop point;
 * dragging a free window against an edge (within 24 pixels) re-docks it.
 * Everything is replayed on opening: last dock, last position, last
 * size. On a phone (< 861px), none of that exists: the chat stays a screen.
 *
 * The drag is driven here and not in `dragdrop.js`: that one carries agenda
 * targets (days, rows) in the DOM, an interface widget has none.
 * `touch-action:none` on the handle, as everywhere: the finger must take the
 * window, never scroll the list behind.
 */
export default function ChatWidget ({ state, reload, onClose, dock, setDock, fenetre, setFenetre }) {
  // The drag in progress: a pointer, an offset, and the kind of gesture (moving
  // the window or resizing it).
  const [drag, setDrag] = useState(null)
  const ref = useRef(null)

  /* The bounds of the free window: it never leaves the screen, and its size
     stays between a conversation card and three quarters of the screen. */
  const bounds = f => {
    const W = window.innerWidth
    const H = window.innerHeight
    const w = Math.min(Math.max(f.w, 300), Math.min(560, W - 40))
    const h = Math.min(Math.max(f.h, 320), H - 120)
    const x = Math.min(Math.max(f.x, 4), W - w - 4)
    const y = Math.min(Math.max(f.y, 52), H - h - 70)
    return { x, y, w, h }
  }

  const placed = dock === 'free' && fenetre ? bounds(fenetre) : null

  /**
   * An edge under the pointer: the place offered to it. The 24 pixels of the
   * edge trigger the dock, the middle leaves it free.
   */
  const edgeAt = (x, y) => {
    const W = window.innerWidth
    const H = window.innerHeight
    if (x <= 24) return 'left'
    if (x >= W - 24) return 'right'
    if (y >= H - 24) return 'bottom'
    return null
  }

  /** The dock target hovered during the drag: the ghost window says where it will go. */
  const [hoverEdge, setHoverEdge] = useState(null)

  const grab = e => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    // The handle is the chat header: the buttons it carries (threads, new,
    // close) keep their own click.
    if (e.target.closest('button')) return
    e.preventDefault()
    const r = ref.current?.getBoundingClientRect()
    if (!r) return
    const start = { x: e.clientX, y: e.clientY, ox: e.clientX - r.left, oy: e.clientY - r.top, w: r.width, h: r.height, fx: r.left, fy: r.top }
    let moved = false

    const move = ev => {
      if (!moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 5) return
      moved = true
      document.body.classList.add('dragging')
      const edge = edgeAt(ev.clientX, ev.clientY)
      setHoverEdge(edge)
      if (edge && edge !== dock) return    // the ghost follows, the dock changes on release
      if (edge) return
      setFenetre(f => bounds({
        x: ev.clientX - start.ox,
        y: ev.clientY - start.oy,
        w: start.w,
        h: start.h
      }))
      setDock('free')
    }
    const end = ev => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', cancel)
      document.body.classList.remove('dragging')
      setDrag(null)
      if (!moved) return
      const edge = edgeAt(ev.clientX, ev.clientY)
      if (edge) setDock(edge)
      else if (dock !== 'free') {
        // From dock to free: the window is born at the drop point, at the dock's size.
        setFenetre(f => bounds({ x: ev.clientX - start.ox, y: Math.min(ev.clientY - start.oy, window.innerHeight - 400), w: start.w || 380, h: start.h || 480 }))
        setDock('free')
      }
      setHoverEdge(null)
    }
    const cancel = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', cancel)
      document.body.classList.remove('dragging')
      setDrag(null)
      setHoverEdge(null)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', cancel)
    setDrag(start)
  }

  /** The bottom-right corner when free: one pulls, the window follows, always bounded. */
  const startResize = e => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const start = { x: e.clientX, y: e.clientY, f: { ...fenetre } }
    const move = ev => {
      document.body.classList.add('dragging')
      setFenetre(f => bounds({
        x: start.f.x,
        y: start.f.y,
        w: start.f.w + (ev.clientX - start.x),
        h: start.f.h + (ev.clientY - start.y)
      }))
    }
    const end = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      document.body.classList.remove('dragging')
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
  }

  /* The bounds follow the window: a browser resize must not
     leave the chat window off screen. */
  useEffect(() => {
    if (dock !== 'free' || !fenetre) return
    const recompute = () => setFenetre(f => f ? bounds(f) : f)
    window.addEventListener('resize', recompute)
    return () => window.removeEventListener('resize', recompute)
  }, [dock, fenetre])

  if (dock === 'bottom') {
    return (
      <div className="chatw chatw-bottom" ref={ref}>
        <Poignee onPrendre={grab} onClose={onClose} />
        <Chat state={state} reload={reload} onClose={onClose} />
      </div>
    )
  }
  if (dock === 'left' || dock === 'right') {
    return (
      <aside className={`chatw chatw-dock chatw-${dock}`} ref={ref}>
        <Poignee onPrendre={grab} onClose={onClose} />
        <Chat state={state} reload={reload} onClose={onClose} />
      </aside>
    )
  }
  // Free: positioned by the style, the header grabs, the corner pulls.
  return (
    <div
      className={`chatw chatw-free${hoverEdge ? ` vise-${hoverEdge}` : ''}`}
      ref={ref}
      style={placed ? { left: placed.x, top: placed.y, width: placed.w, height: placed.h } : undefined}
    >
      <Poignee onPrendre={grab} onClose={onClose} />
      <Chat state={state} reload={reload} onClose={onClose} />
      <span className="chatw-resize" onPointerDown={startResize} title="Redimensionner" />
    </div>
  )
}

/**
 * The widget's top bar: it carries the drag, the close button, and the current
 * place. The real thread buttons stay in the Chat, here we only add
 * what makes the window.
 */
function Poignee ({ onPrendre, onClose }) {
  return (
    <div className="chatw-bar" onPointerDown={onPrendre}>
      <span className="chatw-grip" title="Déplacer — lâcher contre un bord pour le dock">
        <i /><i /><i /><i /><i /><i />
      </span>
      <button className="btn ico sm nu chatw-close" onClick={onClose} title="Fermer"><IconClose size={14} /></button>
    </div>
  )
}