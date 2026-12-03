/*
 * The building blocks of the settings (DESIGN.md, "Settings"). A section's page
 * is made of groups; a group is a small label over a card of rows; a row says
 * what it is on the left (a title, one line of description) and holds its
 * control on the right. Every new setting is a <Ligne> in a <Groupe>: no other
 * layout, so that the whole screen reads the same way.
 */

/** A labelled card of rows, with an optional note under it. */
export function Groupe ({ titre, note, children }) {
  return (
    <div className="rg-groupe">
      {titre ? <h3 className="rg-label">{titre}</h3> : null}
      <div className="rg-carte">{children}</div>
      {note ? <p className="rg-note">{note}</p> : null}
    </div>
  )
}

/**
 * One setting. `children` is the control (a button, a .seg, a value); `pile`
 * puts it under the text, full width (a small form). `devant` sits before the
 * text (an initial, an icon, a time). `onClick` makes the whole row a button,
 * with the blue marker under the pointer.
 */
export function Ligne ({ titre, desc, children, devant, pile, onClick, className = '' }) {
  const cls = `rg-ligne${pile ? ' pile' : ''}${onClick ? ' clic' : ''} ${className}`.trim()
  return (
    <div className={cls} onClick={onClick} role={onClick ? 'button' : undefined} tabIndex={onClick ? 0 : undefined}
      onKeyDown={onClick ? e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(e) } } : undefined}>
      {devant ? <div className="rg-devant">{devant}</div> : null}
      <div className="rg-tx">
        {titre ? <b>{titre}</b> : null}
        {desc ? <small>{desc}</small> : null}
      </div>
      {children ? <div className="rg-ctl">{children}</div> : null}
    </div>
  )
}
