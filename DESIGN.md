# Design

The visual source of truth. Values live as variables in `web/src/styles.css`;
this file states the rules, not the values.

## The direction: right angles, three typefaces, a blue marker that moves

Probo Brain looks like an instrument, not a toy. Everything is a rectangle:
corners are 2 px, there are no round bubbles and nothing bounces. The one accent
is a blue marker 2 px wide. It goes down the side of the line under the pointer,
it marks the current entry in the navigation and the current day, and it travels
when something moves.

Two themes, same shapes:

| Theme | Ground | Accent |
|---|---|---|
| Graphite (dark, default) | `#0e0e11` | `#68a4f0` |
| Encre claire (light) | blue-tinted paper `#eef2f9` | `#2563d9` |

The colour families are accent (`--acc*`), warning (`--warn*`), danger
(`--danger*`), moved (`--moved*`), plus three DA tokens: `--seg` (an unlit
progress segment), `--opt` (optional lines and the bonus) and `--ok`.

## Typefaces: one role each

| Face | Role | Use |
|---|---|---|
| **Unbounded** 700 | the name, and only the name | "Probo Brain" in the sidebar, on the launch screen and the sign-in screen |
| **Archivo Narrow** 600–700 | titles | the day title (32 px, 28 on a phone), section heads |
| **Exo** 500–600 | the interface | navigation, buttons, tags, counters, times, shortcuts. Small (11.5 to 13.5 px), slightly spaced: read like an instrument |
| **Mulish** 450 | the text you read | task lines, notes, the assistant's answers. 15 px (16 on a phone), line height 1.5 |

The four are self-hosted (`web/public/fonts/`, SIL Open Font License) so that
the app works offline and calls no third party. CSS variables: `--fl`, `--fh`,
`--fu`, `--ft`.

## The rule: one scale, building blocks

Nothing is written raw. A new element uses the existing blocks; if it needs a
size that does not exist, the scale is what gets discussed, not one more
exception.

| Scale | Variables | Phone |
|---|---|---|
| Text | `--fs-xs` `--fs-sm` `--fs-md` `--fs-lg` `--fs-xl` | one step up (16 px base, or iOS zooms) |
| Control height | `--h-sm` `--h` | 32 and 40 px |
| Radius | `--r-sm` `--r` `--r-lg` `--r-pill`, all 2 px | same |
| Spacing | `--s1` to `--s5` (4, 8, 12, 16, 24) | same |

## The blocks

- **Button** `.btn`: one height, one radius, one border. Colour variants only:
  `prim`, `on`, `danger`; `nu` removes the frame; `ico` makes it square; `sm`
  uses the small height. No icon is a typed character: everything goes through
  `Icons.jsx`, single-weight line drawings.
- **Tag** `.tag`: one size, one shape (Exo 600, 11.5 px); the families (`warn`,
  `heure`, `rdv`, `st-*`) only change the colour.
- **Field** `.champ`: every input outside the line editor.
- **Pop-up** `Pop` (`Pickers.jsx`): anchored on a large screen, a bottom sheet on
  a phone. No native browser field.
- **Progress** `.prog`: one 5 px segment per line to check on the day; optional
  lines add dashed segments at the end, in `--opt`.

## Shell

The sidebar carries the elephant and the name ("Probo **Brain**", the second
word in the accent colour), then Today, Week and To decide with their counters,
then Knowledge, Vault and Assistant. The active entry gets the 2 px marker on
its left edge. The top bar: panel, previous / next, title, settings, theme, undo,
redo, go to a day. Settings (`Settings.jsx`) is one window for the whole
app (see Settings below); it opens from the top bar on every
layout, so the phone's bottom bar keeps its six entries. On a phone, the bottom bar has the same entries, and the marker sits
on top of the active one.

## Settings

A window over the app, like the settings of a desktop application, opened
from the top bar on every layout: a column of sections on the left (a search on
top, then one `.sitem` per section, with the blue marker on the open one), the
section's page on the right, its title and a cross at the top. Escape, a click
on the veil or the cross closes it; going to another view closes it too. On a
phone the window takes the whole screen: the column first, each entry with a
chevron, and a section opens over it with an arrow to go back.

A page holds nothing but **groups of rows** (`web/src/settings-ui.jsx`, CSS
`.rg-*` in `styles.css`):

- `<Groupe titre note>`: a small label (Exo, capitals, `--dimmer`) over a card
  (`.rg-carte`, the card ground, one `--line2` border, rules between rows), and
  an optional note in `--dim` under it.
- `<Ligne titre desc devant pile onClick>`: what it is on the left, a title in
  Mulish and one or two lines of description in `--dim`; its control on the
  right (a `.btn sm`, a `.seg`, a plain value in Exo). `devant` sits before the
  text (an icon, an initial, a time). `pile` puts the control under the text,
  full width, for a small form. `onClick` makes the whole row a button, with the
  blue marker under the pointer.

To add a setting: find its section, add a `<Ligne>` to the right `<Groupe>`,
and add its words to the section's `mots` in `SECTIONS` so the search finds it.
To add a section: one entry in `SECTIONS` (id, title, icon from `Icons.jsx`,
words), one component built from these two blocks. Never a free layout, a
second card style or a control on the left: the whole screen must read the same
way, a title and its control on one line.

## Vault

A site's icon sits on a light tile (`.cofav`) in both themes: icons are drawn
for light browser tabs, and a black one disappears on Graphite. Without an
icon, the tile is dark and carries the initial.

## Outliner

Line `.orow`, handle `.grip`, square box `.cb`. Hovering a line runs the blue
marker down its left edge. On hover, three `.btn.ico.sm.nu` buttons (note, time,
day) sit over the end of the line (`.racts`). Tags on the right. On a phone, the
gesture bar (`.barreligne`) replaces the navigation while editing.

## Motion (`web/src/fx.js`, `web/src/motion.css`)

A movement says something (who wrote, where a line goes, what is done) and never
decorates. It plays once, about a third of a second while working, and is
skipped entirely when the system asks for reduced motion. It has no limit of
count: a cascade is spread over a fixed time, so a page of three hundred lines
enters as smoothly as a page of three. Only the writing travels: the ground of
the page (its veil, its rules) never moves. The state is always
final before the animation starts: motion never delays a gesture.

| Moment | What moves |
|---|---|
| Check a line | the square box fills, the tick draws itself, a square wave leaves it, the text is struck, one progress segment lights up |
| A line arrives from elsewhere | it unrolls from the left with a blue glow and a marker that fades (a task, a new account in the vault, a device asking to join, an account the extension's window offers to save) |
| A line goes to To decide | it is framed in blue, folds, and a blue rectangle flies to the To decide entry, which pulses |
| Change day or view | the old page leaves to the left, swept; the new lines come in from the right one after the other; the marker under the title slides. The vault enters the same way; in the settings window, a section's blocks do |
| Open the settings | the veil darkens, the window rises a few pixels into place |
| Open sub-lines | they slide down into place in one go, the marker running along their edge |
| The day is won | every segment stands up in turn, a blue line sweeps the top edge, two cannons of rectangles fire from the corners |
| An optional line done | a few rectangles burst from its box, its dashed segment fills, "+1 bonus" rises and fades |
| The assistant works, or a passkey is awaited | three squares beat (the only loop), then the answer is revealed with a square caret |
| Launch | the elephant traces itself, the eye appears, the name unrolls, the ear flaps once (about 2 s, a tap skips it) |

## Knowledge: folder colours

Assigned hues, not hashed (`Kb.jsx`): knowledge orange (28), platforms green
(145), memory red (0), archives blue (220), root blue (210). The top-level folder
is vivid; files and sub-folders are lighter, same hue.

The notebook gives each KIND of note its own hue, on its icon tile and its
editor label: text blue (210), checklist teal (168), drawing orange (28), mind
map violet (280). A rule separates two notes in the list, so a row reads at a
glance as one note. A TLDR colours its table rows and cards in turn (28, 168,
210, 330, 48, 265); its callout is the warning colour.

## Files

- Scale, blocks, shell, outliner, chat: `web/src/styles.css`
- Motion and brand: `web/src/fx.js`, `web/src/motion.css`, `web/src/Brand.jsx`
- Pop-ups: `web/src/Pickers.jsx`
- Settings: `web/src/Settings.jsx`, its blocks `web/src/settings-ui.jsx`
- Knowledge: `web/src/Kb.jsx`, `web/src/kb.css`
