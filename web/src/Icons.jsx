/**
 * A set of icons drawn in strokes, a single thickness, with no external library.
 * They inherit the text colour (`currentColor`), so the active state is
 * handled in CSS without an icon variant.
 */
const S = ({ children, size = 18, ...rest }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none"
    stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"
    aria-hidden="true" {...rest}>{children}</svg>
)

export const IconWeek = p => (
  <S {...p}><rect x="3" y="4.5" width="18" height="15" rx="2" /><path d="M3 9h18M9 9v10.5M15 9v10.5" /></S>
)
export const IconToday = p => (
  <S {...p}><rect x="3" y="4.5" width="18" height="15" rx="2" /><path d="M3 9h18M8 2.5v4M16 2.5v4" /><circle cx="12" cy="14.5" r="2" fill="currentColor" stroke="none" /></S>
)
export const IconChat = p => (
  <S {...p}><path d="M20.5 12.5c0 3.9-3.8 7-8.5 7-1 0-2-.15-2.9-.42L4 20.5l1.5-3.4A6.6 6.6 0 0 1 3.5 12.5c0-3.9 3.8-7 8.5-7s8.5 3.1 8.5 7Z" /></S>
)
export const IconCalendar = p => (
  <S {...p}><rect x="3" y="4.5" width="18" height="15" rx="2" /><path d="M3 9.5h18M8 2.5v4M16 2.5v4" /><path d="M7.5 13h2M11 13h2M14.5 13h2M7.5 16.5h2M11 16.5h2" /></S>
)
export const IconSearch = p => (
  <S {...p}><circle cx="11" cy="11" r="6.5" /><path d="m20 20-3.6-3.6" /></S>
)
export const IconLeft = p => (<S {...p}><path d="m14.5 5-7 7 7 7" /></S>)
export const IconRight = p => (<S {...p}><path d="m9.5 5 7 7-7 7" /></S>)
export const IconMicro = p => (<S {...p}><rect x="9" y="3.5" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5v3" /></S>)
export const IconSend = p => (<S {...p}><path d="M12 19V5M6 11l6-6 6 6" /></S>)
export const IconPlus = p => (<S {...p}><path d="M12 5.5v13M5.5 12h13" /></S>)
export const IconUndo = p => (<S {...p}><path d="M4 9.5h10a5 5 0 0 1 0 10h-5" /><path d="m8 5.5-4 4 4 4" /></S>)

/** Side panel: the filled rectangle shows the side that collapses. */
export const IconPanelLeft = p => (
  <S {...p}><rect x="3" y="4.5" width="18" height="15" rx="2" /><path d="M9.5 4.5v15" /><rect x="3.8" y="5.3" width="5" height="13.4" rx="1.2" fill="currentColor" stroke="none" opacity=".45" /></S>
)
export const IconPanelRight = p => (
  <S {...p}><rect x="3" y="4.5" width="18" height="15" rx="2" /><path d="M14.5 4.5v15" /><rect x="15.2" y="5.3" width="5" height="13.4" rx="1.2" fill="currentColor" stroke="none" opacity=".45" /></S>
)

export const IconSun = p => (
  <S {...p}><circle cx="12" cy="12" r="4.2" /><path d="M12 2.5v2.2M12 19.3v2.2M4.2 4.2l1.6 1.6M18.2 18.2l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.2 19.8l1.6-1.6M18.2 5.8l1.6-1.6" /></S>
)
export const IconMoon = p => (
  <S {...p}><path d="M20 14.5A8.2 8.2 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" /></S>
)
/** Evening review: you go back over the day and check what is done. */
export const IconReview = p => (
  <S {...p}><path d="M4 6.5h9M4 12h9M4 17.5h5" /><path d="m15.5 16.2 2 2 4-4.4" /></S>
)
/** The streak of consecutive days. */
export const IconFlame = p => (
  <S {...p}><path d="M12 3s5 4.2 5 9a5 5 0 0 1-10 0c0-1.7.8-3.1 1.6-4.1.3 1 1 1.9 1.9 2.2C10.2 8 12 6 12 3Z" /></S>
)
export const IconCheck2 = p => (<S {...p}><path d="m4.5 12.5 5 5 10-11" /></S>)
/* Curved arrow forwards: a line that moves on to another day. */
export const IconReport = p => (<S {...p}><path d="M20 14.5H10a5 5 0 0 1 0-10h5" /><path d="m16.5 10.5 4 4-4 4" /></S>)
/** Application mark: three list lines, the first one checked. */
export const IconLogo = ({ size = 20 }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
    <rect width="24" height="24" rx="6" fill="url(#g)" />
    <defs><linearGradient id="g" x1="0" y1="0" x2="24" y2="24">
      <stop stopColor="#68a4f0" /><stop offset="1" stopColor="#2f6bbd" />
    </linearGradient></defs>
    <path d="m6 11.6 2 2 4-4.2" stroke="#0d1522" strokeWidth="1.9" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M6 17h12" stroke="#0d1522" strokeWidth="1.9" strokeLinecap="round" opacity=".65" />
  </svg>
)

/* The set of a line's gestures: one drawing per gesture, used identically
   by the hover buttons, the phone bar and the pop-ups. No more
   "×" or "+" typed on the keyboard as an icon. */
export const IconClose = p => (<S {...p}><path d="m6.5 6.5 11 11M17.5 6.5l-11 11" /></S>)
export const IconRedo = p => (<S {...p}><path d="M20 9.5H10a5 5 0 0 0 0 10h5" /><path d="m16 5.5 4 4-4 4" /></S>)
export const IconClock = p => (<S {...p}><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></S>)
export const IconNote = p => (<S {...p}><path d="M5 5.5h14M5 10h14M5 14.5h9" /><path d="m15.5 19 4-4" /></S>)
export const IconTrash = p => (<S {...p}><path d="M4.5 7h15M10 7V4.5h4V7M6.5 7l1 12.5h9l1-12.5" /></S>)
export const IconIndent = p => (<S {...p}><path d="M4 5.5h16M10 10h10M10 14h10M4 18.5h16" /><path d="m4 9.5 3 2.5-3 2.5" /></S>)
export const IconOutdent = p => (<S {...p}><path d="M4 5.5h16M10 10h10M10 14h10M4 18.5h16" /><path d="m7 9.5-3 2.5 3 2.5" /></S>)
export const IconUp = p => (<S {...p}><path d="M12 19V5M6 11l6-6 6 6" /></S>)
export const IconDown = p => (<S {...p}><path d="M12 5v14M6 13l6 6 6-6" /></S>)
export const IconOptionnelle = p => (<S {...p}><rect x="4" y="4" width="16" height="16" rx="3" strokeDasharray="3 2.6" /></S>)
export const IconCheckbox = p => (<S {...p}><rect x="4" y="4" width="16" height="16" rx="3" /><path d="m8 12.5 3 3 5-6" /></S>)
export const IconGraph = p => (
  <S {...p}><circle cx="6" cy="17.5" r="2.6" /><circle cx="17.5" cy="18" r="2.4" /><circle cx="12.5" cy="6.5" r="2.8" /><path d="m8 15.6 3-6.6M14.6 8.7l2.2 6.9" /></S>
)

/* The vault and the settings. */
export const IconCadenas = p => (<S {...p}><rect x="5" y="10.5" width="14" height="10" rx="2.5" /><path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3" /></S>)
export const IconCopie = p => (<S {...p}><rect x="8.5" y="8.5" width="11" height="11" rx="2" /><path d="M15.5 8.5v-2a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2" /></S>)
export const IconOeil = p => (<S {...p}><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="2.8" /></S>)
export const IconDe = p => (<S {...p}><rect x="4.5" y="4.5" width="15" height="15" rx="3" /><circle cx="9" cy="9" r=".6" fill="currentColor" /><circle cx="15" cy="15" r=".6" fill="currentColor" /><circle cx="15" cy="9" r=".6" fill="currentColor" /><circle cx="9" cy="15" r=".6" fill="currentColor" /></S>)
export const IconRetour = p => (<S {...p}><path d="M19 12H5m0 0 6-6m-6 6 6 6" /></S>)
export const IconReglages = p => (<S {...p}><path d="M4 7h9.5M18.5 7H20M4 17h1.5M10.5 17H20" /><rect x="13.5" y="4.5" width="5" height="5" rx="1" /><rect x="5.5" y="14.5" width="5" height="5" rx="1" /></S>)
export const IconOuvrir = p => (<S {...p}><path d="M8 16 16.5 7.5M10 7.5h6.5V14" /><path d="M18.5 13.5V18a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 18V7A1.5 1.5 0 0 1 6 5.5h4.5" /></S>)
export const IconModifier = p => (<S {...p}><path d="M5 19h4L19.5 8.5a2.1 2.1 0 0 0-3-3L6 16v3" /><path d="m14.5 7.5 2 2" /></S>)
export const IconUtilisateur = p => (<S {...p}><circle cx="12" cy="8.5" r="3.5" /><path d="M5 19.5c.8-3.4 3.7-5.5 7-5.5s6.2 2.1 7 5.5" /></S>)
export const IconCle = p => (<S {...p}><circle cx="8" cy="15" r="3.5" /><path d="m10.5 12.5 8-8M15.5 7.5l2.5 2.5M13 10l2 2" /></S>)
