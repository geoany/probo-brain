import { useEffect, useRef, useState } from 'react'
import { renderMarkdown, rawHtml, escapeHtml, noteHtml } from './markdown.js'
import { IconNote, IconClock, IconCalendar, IconOptionnelle } from './Icons.jsx'

/**
 * Keyboard-driven outliner, one line = one task in the database.
 *
 * Shortcuts (modelled on Dynalist, the "Keyboard shortcut reference" article
 * from its help centre):
 *   Enter             new line at the same level
 *   Ctrl+Enter        toggle the line's checkbox (Dynalist)
 *   Ctrl+Shift+Enter  new line under this one
 *   Shift+Enter       write (or edit) the note under the line
 *   Tab / Shift+Tab   indent / outdent
 *   Ctrl+Shift+C      toggle the checkbox (the historical shortcut here)
 *   Ctrl+Shift+X      number the selected lines
 *   Ctrl+B / Ctrl+I   bold / italic; Ctrl+` inline code
 *   Ctrl+Shift+H      toggle the heading (the markdown hashes)
 *   Ctrl+Up/Down      move up / down one step among siblings, batch included
 *   Ctrl+Shift+Backsp. delete the line
 *   Ctrl+K            choose the line's day (the home-made calendar)
 *   Ctrl+Shift+K      choose the line's time
 *   Alt+O             optional line ("si j'ai le temps") or not, batch included
 *   Ctrl+C / Ctrl+X   copy / cut the selected lines
 *   Ctrl+V            paste the batch (displayed day, or under the picked line)
 *   Ctrl+Z undoes, Ctrl+Y or Ctrl+Shift+Z redoes
 *   Backspace         on an empty line, deletes the line and moves up
 *
 * The text goes to the database on leaving the field or on Enter, not on every
 * keystroke: one request per character is avoided.
 *
 * A line displays as rendered markdown when not being edited, and turns back
 * into raw text as soon as you click into it. `editing` switches between the
 * two, and it is the only place where the field's content changes on its own.
 */
export default function Outliner ({
  tasks: allTasks, onPatch, onCreate, onDelete, onIndent, onMoveDay,
  onToggleCollapse, onGrab, dropHint, selection, onSelect, dense = false,
  // Move up or down one step (Ctrl+Up/Down), extend the selection
  // (Shift+Up/Down): the outliner says which line, App knows whether there is a
  // batch.
  onDecale, onExtend,
  // Set or change a line's time and day: the outliner only says WHICH line and
  // WHERE it is on screen (the rectangle serves as the pop-up's anchor). It is
  // App that opens the choice and writes.
  onSetHeure,
  // Alt+O: App knows whether there is a batch to toggle; here we only say WHICH line.
  onToggleOptional
}) {
  const refs = useRef(new Map())
  const noteRefs = useRef(new Map())
  const [editing, setEditing] = useState(null)

  // A collapsed line hides all its descendants. The list is cut here rather
  // than in the database: collapsing is a display comfort, the task still exists.
  const children = new Map()
  for (const t of allTasks) {
    const k = t.parentId ?? 0
    if (!children.has(k)) children.set(k, [])
    children.get(k).push(t)
  }
  const hidden = new Set()
  const hideUnder = id => {
    for (const c of children.get(id) || []) { hidden.add(c.id); hideUnder(c.id) }
  }
  for (const t of allTasks) if (t.collapsed) hideUnder(t.id)
  const tasks = allTasks.filter(t => !hidden.has(t.id))
  const childCount = id => (children.get(id) || []).length

  /**
   * Give the cursor to the line that has just been born.
   *
   * The request is placed in `window.__agendaFocus` by whoever creates the
   * line, and it is the outliner actually rendering it that consumes it.
   *
   * Trap paid for: in WEEK view, seven outliners are mounted at once and this
   * effect runs in ALL of them on every render. It cleared the request even
   * when it did not find the line, so the Monday column consumed in vain a
   * request meant for Sunday. As a result, the line appeared but the cursor
   * stayed on the old one: the first column worked, the last never did. **So
   * the request is only cleared when focus was really given.**
   *
   * Counterpart: a request nobody can satisfy (the line was filtered out, or
   * the user changed week in the meantime) would linger and steal the cursor
   * much later. It therefore expires after two seconds, plenty of time to let
   * a creation's renders through.
   */
  useEffect(() => {
    const want = window.__agendaFocus
    if (!want) return
    const map = want.note ? noteRefs.current : refs.current
    const id = want.id ?? want
    const el = map.get(id)
    if (el) {
      if (!want.note) setEditing(id)
      // A moved line that kept focus also keeps its caret.
      if (document.activeElement !== el) {
        el.focus()
        placeCaretEnd(el)
      }
      window.__agendaFocus = null
      window.__agendaFocusAt = null
      return
    }
    const t = window.__agendaFocusAt
    if (!t) { window.__agendaFocusAt = Date.now(); return }
    if (Date.now() - t > 2000) { window.__agendaFocus = null; window.__agendaFocusAt = null }
  })

  const commit = (t, el) => {
    const v = el.innerText.replace(/\n+$/, '')
    if (v !== t.content) onPatch(t.id, { content: v })
  }

  const handleKey = (e, t, idx) => {
    const el = e.currentTarget

    // Ctrl+Enter: the checkbox, as in Dynalist. The application's most
    // frequent gesture is done from any line, without aiming at the small box
    // with a finger. The second press unchecks.
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.shiftKey && t.checkbox) {
      e.preventDefault()
      onPatch(t.id, { content: el.innerText.replace(/\n+$/, ''), checked: !t.checked })
      return
    }
    // Ctrl+Shift+Enter: a new line under this one, at the same level.
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.shiftKey) {
      e.preventDefault()
      commit(t, el)
      onCreate({ afterId: t.id })
      return
    }
    if (e.key === 'Enter' && e.shiftKey) {
      // Opens the note under the line, even if it is empty for now.
      e.preventDefault()
      commit(t, el)
      const rowKey = t.uid ?? t.id
      window.__agendaFocus = { id: rowKey, note: true }
      if (!t.note) onPatch(t.id, { note: ' ' })
      else queueMicrotask(() => noteRefs.current.get(rowKey)?.focus())
      return
    }
    // Enter on an EMPTY line moves up one step instead of stacking one more
    // empty sibling. You go down into "Deep work" to write, you reach the end
    // of what you had to put there, and Enter pops back out: one more press and
    // you are at the root of the day. It is every outliner's gesture, and it
    // avoids the detour through Shift+Tab, which does not exist on a phone
    // keyboard. At the root there is nothing left to move up to: Enter resumes
    // its normal meaning and creates the next line.
    if (e.key === 'Enter' && el.innerText.trim() === '' && t.parentId != null) {
      e.preventDefault()
      commit(t, el)
      onIndent(t, -1, { seule: true })
      // Reposed afterwards: `indent` targets `t.id`, but a line that has just
      // been born still only has a temporary id and is found by its `uid`.
      // Without this line the cursor leaves the field and the next keystroke
      // goes nowhere.
      window.__agendaFocus = t.uid ?? t.id
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      commit(t, el)
      onCreate({ afterId: t.id })
      return
    }
    if (e.key === 'Tab') {
      e.preventDefault()
      commit(t, el)
      onIndent(t, e.shiftKey ? -1 : 1)
      return
    }
    // Ctrl+Up / Ctrl+Down: one step among siblings. The computation lives in
    // `opsDecalage` and applies to the line as well as to the batch. One move
    // per press: the line goes up one step at a time and Ctrl+Z reads clearly.
    if (e.ctrlKey && !e.shiftKey && !e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault()
      commit(t, el)
      onDecale?.(t.id, e.key === 'ArrowUp' ? -1 : 1)
      return
    }
    if (e.ctrlKey && e.shiftKey && (e.key === 'Backspace' || e.key === 'backspace')) {
      e.preventDefault()
      onDelete(t)
      const prev = tasks[idx - 1]
      if (prev) window.__agendaFocus = prev.uid ?? prev.id
      return
    }
    if (e.key === 'Backspace' && el.innerText.trim() === '') {
      e.preventDefault()
      const prev = tasks[idx - 1]
      onDelete(t)
      if (prev) window.__agendaFocus = prev.uid ?? prev.id
      return
    }
    if (e.ctrlKey && e.shiftKey && (e.key === 'C' || e.key === 'c')) {
      e.preventDefault()
      commit(t, el)
      onPatch(t.id, { checkbox: !t.checkbox })
      return
    }
    if (e.ctrlKey && e.shiftKey && (e.key === 'H' || e.key === 'h')) {
      e.preventDefault()
      const v = el.innerText.replace(/\n+$/, '')
      const isHeading = /^(#{1,3})\s+/.test(v)
      const bare = isHeading ? v.replace(/^(#{1,3})\s+/, '') : `## ${v}`
      onPatch(t.id, { content: bare })
      return
    }
    if (e.ctrlKey && (e.key === '`' || e.key === 'Backquote')) {
      e.preventDefault()
      const v = el.innerText
      const wrapped = /`([^`]+)`/.exec(v)
      onPatch(t.id, { content: wrapped ? v.replace(/`([^`]*)`/g, '$1') : `${v}\`` })
      return
    }
    if (e.ctrlKey && !e.shiftKey && (e.key === 'b' || e.key === 'i')) {
      e.preventDefault()
      wrapSelection(el, e.key === 'b' ? '**' : '*')
      onPatch(t.id, { content: el.innerText })
      return
    }
    // Alt+O: optional line. `code` covers keyboards where Alt+O types another
    // character ("ø" on Mac).
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === 'o' || e.key === 'O' || e.code === 'KeyO')) {
      e.preventDefault()
      commit(t, el)
      onToggleOptional?.(t.id)
      return
    }
    // Ctrl+K: the day; Ctrl+Shift+K: the time. The same key for both
    // "when" questions.
    if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
      e.preventDefault()
      commit(t, el)
      const anchor = el.closest('.orow')?.getBoundingClientRect()
      if (e.shiftKey) onSetHeure?.(t, anchor)
      else onMoveDay(t, anchor)
    }
  }

  const handleNoteKey = (e, t) => {
    const el = e.currentTarget
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      onPatch(t.id, { note: el.innerText.trim() })
      window.__agendaFocus = t.uid ?? t.id
      return
    }
    if (e.key === 'Backspace' && el.innerText === '') {
      e.preventDefault()
      onPatch(t.id, { note: '' })
      window.__agendaFocus = t.uid ?? t.id
    }
  }

  /**
   * Selection at the keyboard, like Dynalist: Shift+Up takes the line and the
   * previous one, Shift+Down extends it to the next, all while staying in the
   * field. The text caret does not move (preventDefault): LINES are selected,
   * not letters.
   */
  const handleRangeKey = (e, t) => {
    if (!e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return false
    e.preventDefault()
    onExtend?.(t.id, e.key === 'ArrowUp' ? -1 : 1, tasks.map(x => x.id))
    return true
  }

  /* ---------------------------------------------------------------- */
  /* Moving with the handle                                            */
  /* ---------------------------------------------------------------- */
  /* The whole gesture lives in `dragdrop.js` and is driven by App, which   */
  /* alone knows all the days: a line can therefore be carried from one      */
  /* day to another. Here we only do two things: place the handle and show   */
  /* the outline when the line is hovered.                                   */

  return (
    <div className={`outliner${dense ? ' dense' : ''}`}>
      {tasks.map((t, idx) => {
        // Stable key: a new line changes id as soon as the server answers.
        // Everything that follows a line while it is being edited (its React
        // key, its DOM reference, the "being edited" state) must rely on that
        // key, otherwise the field is recreated or rewritten mid-typing and
        // the typed text disappears.
        const k = t.uid ?? t.id
        const sel = selection?.has(t.id)
        const h = dropHint?.id === t.id ? dropHint.mode : null
        // An appointment comes from the Google calendar mirror. It is an
        // ordinary task in the database, but not a task you organize: it is
        // IMPOSED. It can be checked ("I went") and it does not move.
        const isAppointment = t.source === 'gcal'
        return (
          <div
            key={k}
            data-id={t.id}
            className={`orow${t.checked ? ' done' : ''}${t.optional ? ' opt' : ''}${sel ? ' sel' : ''}${h ? ` drop-${h}` : ''}${isAppointment ? ' rdv' : ''}`}
            /* `--prof` feeds the indent guides: the CSS derives from it the
               number of vertical guides to draw before the line. */
            style={{ paddingLeft: 4 + t.depth * (dense ? 12 : 22), '--prof': t.depth }}
          >
            {/* Move handle, next to the checkbox and not on top of it: clicking
                the box must check it, that is the most frequent gesture. You grab
                it and carry the line wherever you want; a simple press, without
                moving, selects the line as before.

                On an appointment, the handle gives way to a fixed marker:
                carrying the line elsewhere would be undone at the next
                synchronization, so the gesture must be impossible and not
                merely discouraged. */}
            {isAppointment
              ? <span className="grip fixe" title="Rendez-vous du calendrier Google : il ne se déplace pas ici" />
              : (
                <span
                  className="grip"
                  title="Attraper la ligne pour la déplacer, ou appuyer pour la sélectionner"
                  onPointerDown={e => onGrab?.(e, t)}
                />
                )}

            {/* The chevron only appears on a line that has sub-tasks. */}
            {childCount(t.id) > 0
              ? (
                <button
                  className={`fold${t.collapsed ? ' on' : ''}`}
                  tabIndex={-1}
                  onClick={() => onToggleCollapse?.(t)}
                  title={t.collapsed ? `Déplier (${childCount(t.id)} sous-tâches)` : 'Replier'}
                >{t.collapsed ? '▸' : '▾'}</button>
                )
              : <span className="fold empty" />}

            {t.checkbox
              ? <span className={`cb${t.checked ? ' on' : ''}${t.optional ? ' opt' : ''}`} onClick={() => onPatch(t.id, { checked: !t.checked })} />
              : <span className="bullet">•</span>}

            {/* A timed line carries its pill, clickable: it reopens the time
                choice to change or remove it. */}
            {t.startAt
              ? (
                <button
                  className="tag heure"
                  tabIndex={-1}
                  title={t.durationMin ? `${sayTime(t.startAt)}, ${t.durationMin} min : changer ou retirer` : `${sayTime(t.startAt)} : changer ou retirer`}
                  onClick={e => onSetHeure?.(t, e.currentTarget.getBoundingClientRect())}
                >{sayTime(t.startAt)}</button>
                )
              : null}

            <div className="otext">
              <Champ
                className="oedit"
                spellCheck={false}
                repos={renderMarkdown(t.content)}
                brut={rawHtml(t.content)}
                refCb={el => { el ? refs.current.set(k, el) : refs.current.delete(k) }}
                onKeyDown={e => { if (!handleRangeKey(e, t)) handleKey(e, t, idx) }}
                onFocus={() => setEditing(k)}
                onBlur={e => { commit(t, e.currentTarget); setEditing(null) }}
                onMouseDown={e => {
                  // Shift+click or ctrl+click on the text selects the line instead
                  // of editing it: that is the expected gesture to take a range.
                  if (e.shiftKey || e.ctrlKey || e.metaKey) {
                    e.preventDefault()
                    onSelect?.(t.id, { range: e.shiftKey, toggle: e.ctrlKey || e.metaKey })
                    return
                  }
                  // A link stays clickable when reading: without that the field
                  // takes focus, the address turns back into raw text and the click is lost.
                  const a = e.target.closest?.('a')
                  if (a && editing !== k) { e.preventDefault(); window.open(a.href, '_blank', 'noopener') }
                  // Native text selection cannot span two separate fields: it
                  // therefore stopped at the first line. As soon as the pointer
                  // reaches ANOTHER line, the gesture becomes a selection of LINES
                  // (anchor range -> hovered line), recomputed on each line crossed
                  // to follow back-and-forth moves. Staying inside the line changes
                  // nothing: native text selection keeps control.
                  if (e.button === 0) {
                    const anchor = t.id
                    let previous = null
                    const move = ev => {
                      const row = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.('.orow[data-id]')
                      const id = row ? Number(row.dataset.id) : null
                      if (id == null || id === previous || id === anchor) return
                      if (previous == null) {
                        window.getSelection()?.removeAllRanges()
                        document.activeElement?.blur?.()
                        document.body.classList.add('dragging')
                      }
                      previous = id
                      onSelect?.(anchor, {})
                      onSelect?.(id, { range: true })
                    }
                    const up = () => {
                      window.removeEventListener('mousemove', move)
                      window.removeEventListener('mouseup', up)
                      document.body.classList.remove('dragging')
                    }
                    window.addEventListener('mousemove', move)
                    window.addEventListener('mouseup', up)
                  }
                }}
              />

              {t.note !== '' && t.note != null
                ? (
                  <Champ
                    className="onote"
                    repos={noteHtml(t.note)}
                    brut={escapeHtml(t.note)}
                    refCb={el => { el ? noteRefs.current.set(k, el) : noteRefs.current.delete(k) }}
                    onKeyDown={e => handleNoteKey(e, t)}
                    onMouseDown={e => {
                      // As on the line: a link in the note opens on click
                      // as long as it is not being edited.
                      const a = e.target.closest?.('a')
                      if (a && document.activeElement !== e.currentTarget) { e.preventDefault(); window.open(a.href, '_blank', 'noopener') }
                    }}
                    onBlur={e => {
                      const v = e.currentTarget.innerText.trim()
                      if (v !== t.note) onPatch(t.id, { note: v })
                    }}
                  />
                  )
                : null}
            </div>

            {/* A line's gestures, on hover: the note, the time, the day.
                Three buttons of the same size and drawing, laid OVER the end of
                the line: they take no room from the text, in week column as in
                day view. On the phone, the bottom bar carries the same gestures
                (see BarreLigne in App.jsx). */}
            {isAppointment
              ? null
              : (
                <span className="racts">
                  <button className="btn ico sm nu" tabIndex={-1} title="Note sous la ligne (maj + entrée)"
                    onClick={() => { window.__agendaFocus = { id: t.uid ?? t.id, note: true }; if (!t.note) onPatch(t.id, { note: ' ' }) }}>
                    <IconNote size={14} />
                  </button>
                  <button className="btn ico sm nu" tabIndex={-1} title="Heure (ctrl + maj + K)"
                    onClick={e => onSetHeure?.(t, e.currentTarget.getBoundingClientRect())}>
                    <IconClock size={14} />
                  </button>
                  <button className="btn ico sm nu" tabIndex={-1} title="Jour (ctrl + K)"
                    onClick={e => onMoveDay?.(t, e.currentTarget.getBoundingClientRect())}>
                    <IconCalendar size={14} />
                  </button>
                  {/* Optional, "si j'ai le temps": the same gesture as Alt+O, in plain sight. */}
                  <button className={`btn ico sm nu${t.optional ? ' on' : ''}`} tabIndex={-1}
                    title={t.optional ? 'Plus optionnelle (alt + O)' : "Optionnelle, si j'ai le temps (alt + O)"}
                    onClick={() => onToggleOptional?.(t.id)}>
                    <IconOptionnelle size={14} />
                  </button>
                </span>
                )}

            {/* What the line IS reads before what happened to it: an
                appointment is not a thing to do, it is a booked time. */}
            {isAppointment ? <span className="tag rdv" title="Rendez-vous importé du calendrier Google">rendez-vous</span> : null}
          </div>
        )
      })}
      <button className="oadd btn sm nu" onClick={() => onCreate({})}>+ ajouter</button>
    </div>
  )
}

/**
 * An input field whose content comes from state, but which nothing rewrites
 * while you type in it.
 *
 * This is the delicate point of the whole editor: the current typing lives in
 * the DOM, not in state. With React's usual rendering, any change elsewhere in
 * the list (a neighbouring line receiving its server id, for example) rewrites
 * this field and erases the sentence in progress. Here the field is only
 * written to when it does not have focus, and only once per value.
 *
 * Two content states: `repos`, the rendered markdown you read, and `brut`, the
 * source text you edit. Switching from one to the other happens on focus, and
 * only if the two differ, otherwise the caret would jump to the end on every
 * click in a line without formatting.
 */
function Champ ({ repos, brut, refCb, className, onFocus, ...props }) {
  const el = useRef(null)
  const painted = useRef(null)

  useEffect(() => {
    const n = el.current
    if (!n || document.activeElement === n) return
    if (painted.current === repos) return
    n.innerHTML = repos
    painted.current = repos
  })

  return (
    <div
      {...props}
      className={className}
      contentEditable
      suppressContentEditableWarning
      ref={n => { el.current = n; refCb?.(n) }}
      onFocus={e => {
        if (painted.current !== brut) {
          e.currentTarget.innerHTML = brut
          painted.current = brut
          placeCaretEnd(e.currentTarget)
        }
        onFocus?.(e)
      }}
    />
  )
}

/** "15h" or "15h30", never "15:00" which reads like data and not like a
    time. Same rule as on the server, sayTime in agenda.js. */
const sayTime = hm => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hm || ''))
  if (!m) return ''
  return m[2] === '00' ? `${Number(m[1])}h` : `${Number(m[1])}h${m[2]}`
}

function placeCaretEnd (el) {
  const r = document.createRange()
  r.selectNodeContents(el)
  r.collapse(false)
  const s = getSelection()
  s.removeAllRanges()
  s.addRange(r)
}

function wrapSelection (el, marker) {
  const sel = getSelection()
  if (!sel.rangeCount) return
  const range = sel.getRangeAt(0)
  const selected = range.toString()
  if (!selected) return
  range.deleteContents()
  range.insertNode(document.createTextNode(`${marker}${selected}${marker}`))
  el.normalize()
}
