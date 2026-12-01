import { db, now, today } from './db.js'

/**
 * Times: a task can occupy a slot.
 *
 * A slot is NOT a separate object. It is an ordinary task (same table,
 * same group, same state, same trash, same checkbox) to which we have
 * added two columns, `start_at` and `duration_min`. A meeting that could
 * neither be checked, nor postponed, nor filed in a group would be a foreign
 * object in an application that can only do that.
 *
 * So this file contains only three things: understanding a dictated time in
 * French, filing it as local 'HH:MM', and answering the questions one asks
 * about a day (in what order, where are the gaps, what
 * overlaps, what is next).
 *
 * EVERYTHING is local, never UTC. The server runs in UTC and the user lives in Paris:
 * a slot at 15:00 must stay at 15:00, exactly as `today()` in db.js
 * reads the date on the local clock and never on `toISOString()`.
 */

/* A task placed at a time without a duration still occupies something on
   screen, and still overlaps with its neighbor. Half an hour is the
   implicit duration of everything one announces without thinking ("a 15:00 call with
   Paul"): enough to be seen, short enough not to invent a commitment. */
export const DUREE_DEFAUT = 30

/* The vague everyday words. These are not guesses: they are the
   times the user means when saying "tomorrow morning", and the agent can
   always correct them afterwards. Placing nothing at all would be worse, the dictated
   sentence would be lost. */
const MOMENTS = [
  [/\bmatin(?:ee)?\b/, '09:00'],
  [/\bmidi\b/, '12:00'],
  [/\bapres[- ]?midi\b/, '14:00'],
  [/\bsoir(?:ee)?\b/, '19:00'],
  [/\bminuit\b/, '00:00'],
  [/\bnuit\b/, '22:00'],
  [/\bdejeuner\b/, '12:30'],
  [/\bdiner\b/, '20:00'],
  [/\bpetit[- ]dejeuner\b/, '08:00']
]

const NUMBER_WORDS = {
  un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6, sept: 7, huit: 8,
  neuf: 9, dix: 10, onze: 11, douze: 12, treize: 13, quatorze: 14, quinze: 15,
  seize: 16, 'dix-sept': 17, 'dix-huit': 18, 'dix-neuf': 19, vingt: 20,
  'vingt-et-un': 21, 'vingt-et-une': 21, 'vingt-deux': 22, 'vingt-trois': 23,
  demi: 0.5, demie: 0.5
}

/**
 * The text as we can compare it: lowercase, without accents, uniform
 * apostrophes. Voice dictation gives "a 15h" and "15h" depending on the
 * transcriber's mood, and "l'apres-midi" with three different apostrophes depending on
 * the keyboard. So we always compare on this form, never on the raw one.
 */
const fold = s => String(s ?? '')
  .toLowerCase()
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[‘’‛`]/g, "'")
  .replace(/\s+/g, ' ')
  .trim()

/** Minutes since midnight for an 'HH:MM'. */
export function minutesDe (hm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hm || ''))
  if (!m) return null
  return Number(m[1]) * 60 + Number(m[2])
}

/** The inverse: 'HH:MM' from minutes since midnight, clamped to the day. */
export function hhmm (min) {
  const v = Math.max(0, Math.min(23 * 60 + 59, Math.round(min)))
  return `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`
}

/** The local time of now, in the same format as what we store. */
export function maintenant (d = new Date()) {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** How a time is read aloud: 15:00 says "15h", 15:30 "15h30". */
export const direHeure = hm => {
  const m = minutesDe(hm)
  if (m == null) return ''
  return m % 60 === 0 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`
}

/** A duration said the way a human says it: 60 becomes "1h", 45 "45 min". */
export function direDuree (min) {
  if (min == null) return ''
  const h = Math.floor(min / 60)
  const m = min % 60
  if (!h) return `${m} min`
  return m ? `${h}h${String(m).padStart(2, '0')}` : `${h}h`
}

/* ------------------------------------------------------------------ */
/* Understanding a dictated time                                      */
/* ------------------------------------------------------------------ */

/**
 * The time, as it comes out of a dictated sentence.
 *
 * We accept everything the user really says: "15h", "15h30", "15:30",
 * "quinze heures", "midi", "midi et demi", "3h de l'apres-midi", "8h du
 * soir", "demain matin". Return null rather than guessing anything:
 * a wrong time is worse than a task without a time, it moves an appointment
 * without anyone noticing.
 *
 * The detail that counts: "du soir" and "de l'apres-midi" add twelve
 * hours, unless the said time already passes noon. Without that "8h du soir" placed
 * a slot at eight in the morning, and the whole day went awry.
 */
export function parseHeure (txt) {
  const r = locateTime(fold(typeof txt === 'number' && Number.isFinite(txt) ? `${txt}h` : txt))
  return r ? r.hm : null
}

/**
 * The same reading, but which ALSO says where it found the time in the sentence.
 *
 * This locating is not an implementation detail: without it, "a 15h, une
 * heure" reread "15h" as a fifteen-hour duration, or erased the
 * duration along with the time. So we remove from the sentence exactly the
 * characters that carried the start time, no more and no less.
 */
function locateTime (t) {
  if (!t) return null

  let h = null
  let m = 0
  let span = null

  // An already normalized 'HH:MM' comes first: it is what the interface sends.
  const direct = /(\d{1,2}):(\d{2})(?!\d)/.exec(t)
  const glued = /(\d{1,2})\s*h\s*(\d{1,2})?(?!\d)/.exec(t)
  const written = /(\d{1,2})\s*heures?\b(?:\s*(\d{1,2})(?!\d))?/.exec(t)
  const word = /\b([a-z-]+)\s+heures?\b/.exec(t)

  if (direct) {
    h = Number(direct[1]); m = Number(direct[2]); span = [direct.index, direct.index + direct[0].length]
  } else if (written && (!glued || written.index <= glued.index)) {
    h = Number(written[1]); m = written[2] ? Number(written[2]) : 0; span = [written.index, written.index + written[0].length]
  } else if (glued) {
    h = Number(glued[1]); m = glued[2] ? Number(glued[2]) : 0; span = [glued.index, glued.index + glued[0].length]
  } else if (word && NUMBER_WORDS[word[1]] >= 1) {
    // "quinze heures": the number is written out in letters.
    h = NUMBER_WORDS[word[1]]; span = [word.index, word.index + word[0].length]
  }

  if (h == null) {
    // No number: the moments of the day remain, "demain matin" included.
    for (const [re, value] of MOMENTS) {
      const hit = re.exec(t)
      if (!hit) continue
      const base = minutesDe(value)
      const bonus = (/\bet demie?\b/.test(t) ? 30 : 0) + (/\bet quart\b/.test(t) ? 15 : 0)
      return { hm: hhmm(base + bonus), span: [hit.index, hit.index + hit[0].length] }
    }
    return null
  }

  if (!m && /\bet demie?\b/.test(t)) m = 30
  if (!m && /\bet quart\b/.test(t)) m = 15
  if (/\bmoins le quart\b/.test(t)) { h -= 1; m = 45 }

  // The twelve-hour system is still much spoken, and "8h du
  // soir" without this switch fell in the morning, twelve hours too early.
  if (/\b(?:du soir|de l'apres[- ]?midi|apres[- ]?midi|de la nuit)\b/.test(t) && h < 12) h += 12
  if (/\bdu matin\b/.test(t) && h === 12) h = 0
  if (h === 24) h = 0

  if (!Number.isFinite(h) || h < 0 || h > 23 || m < 0 || m > 59) return null
  return { hm: hhmm(h * 60 + m), span }
}

/**
 * The duration, as it comes out of a dictated sentence.
 *
 * "une heure", "1h30", "45 min", "une demi-heure", "trois quarts
 * d'heure", "deux heures". A bare number is understood in minutes: it is what
 * the interface sends, and it is also what the user says when saying "90".
 */
export function parseDuree (txt) {
  if (txt == null) return null
  if (typeof txt === 'number' && Number.isFinite(txt)) return txt > 0 ? Math.round(txt) : null
  const t = fold(txt)
  if (!t) return null

  if (/\btrois[- ]quarts? d'heure\b/.test(t)) return 45
  if (/\bdemi[- ]?heure\b|\bune demie?\b(?! heure)/.test(t)) return 30
  if (/\bquart d'heure\b/.test(t)) return 15

  // "1h30" first: otherwise the rule for hours alone would swallow the "1h" and
  // lose the thirty minutes.
  const hm = /(\d{1,2})\s*h\s*(\d{1,2})(?!\d)/.exec(t)
  if (hm) return Number(hm[1]) * 60 + Number(hm[2])

  const mn = /(\d{1,3})\s*(?:min\b|mn\b|minutes?\b)/.exec(t)
  if (mn) return Number(mn[1])

  const hr = /(\d{1,2})(?:[.,](\d))?\s*(?:h\b|heures?\b)/.exec(t)
  if (hr) return Math.round(Number(hr[1]) * 60 + (hr[2] ? Number(`0.${hr[2]}`) * 60 : 0))

  const word = /\b([a-z-]+)\s+heures?\b/.exec(t)
  if (word && NUMBER_WORDS[word[1]] != null) {
    return Math.round(NUMBER_WORDS[word[1]] * 60) + (/\bet demie?\b/.test(t) ? 30 : 0)
  }

  const bare = /^(\d{1,3})$/.exec(t)
  if (bare) return Number(bare[1])
  return null
}

/**
 * A whole sentence, from which we draw the start, the duration and the targeted day.
 *
 * The reading order is not negotiable. We look FIRST for a range ("de
 * 14h a 16h", "entre 14h et 16h", "14h-16h"): without that the final "16h"
 * was read as a second start time and the slot lasted zero minutes.
 * Then only the start time, then the duration.
 *
 * `jour` is an offset in days, never a date: it is the caller that knows
 * which day we start from, and only it must do the addition with `addDays`.
 */
export function analyserHoraire (phrase) {
  const t = fold(phrase)
  const out = { startAt: null, durationMin: null, jour: null }
  if (!t) return out

  if (/\bapres[- ]?demain\b/.test(t)) out.jour = 2
  else if (/\bdemain\b/.test(t)) out.jour = 1
  else if (/\baujourd'hui\b|\bce soir\b|\bcet apres[- ]?midi\b|\bce matin\b/.test(t)) out.jour = 0

  const range = /\b(?:de|des|entre)\s+(.{1,22}?)\s+(?:a|à|jusqu'a|et)\s+(.{1,22}?)(?:\s|$|[,.])/.exec(t) ||
                /(\d{1,2}\s*h(?:\s*\d{1,2})?)\s*-\s*(\d{1,2}\s*h(?:\s*\d{1,2})?)/.exec(t)
  if (range) {
    const a = parseHeure(range[1])
    const b = parseHeure(range[2])
    if (a && b) {
      out.startAt = a
      // A range that ends before it starts crosses midnight: we add
      // the day rather than returning a negative duration, which would break all
      // the downstream display.
      const d = minutesDe(b) - minutesDe(a)
      out.durationMin = d > 0 ? d : d + 24 * 60
      return out
    }
  }

  const located = locateTime(t)
  out.startAt = located ? located.hm : null

  // The sentence amputated of its start time. This is the only way not to
  // reread that same time as a duration: "a 15h, une heure" otherwise gave
  // a fifteen-hour slot.
  const remaining = located && located.span
    ? `${t.slice(0, located.span[0])} ${t.slice(located.span[1])}`
    : t

  const led = /\b(?:pendant|durant|pour|ca prend|ca dure|duree de|duree)\s+(.{1,26})/.exec(remaining)
  out.durationMin = (led && parseDuree(led[1])) || null
  if (out.durationMin == null) {
    // Without a lead word, a duration is recognized only by its shape: "une
    // heure", "45 min", "1h30", "une demi-heure".
    const alone = /\bdemi[- ]?heure\b|\bquart d'heure\b|\btrois[- ]quarts? d'heure\b|\b[a-z-]+\s+heures?\b|\b\d{1,3}\s*(?:min\b|mn\b|minutes?\b)|\b\d{1,2}\s*h\s*\d{1,2}\b|\b\d{1,2}\s*h\b/.exec(remaining)
    if (alone) out.durationMin = parseDuree(alone[0])
  }
  return out
}

/* ------------------------------------------------------------------ */
/* The day seen as slots                                              */
/* ------------------------------------------------------------------ */

const toSlot = r => ({
  id: r.id,
  content: String(r.content || '').replace(/^\s*#+\s*/, ''),
  day: r.day,
  checked: !!r.checked,
  startAt: r.start_at || null,
  durationMin: r.duration_min ?? null,
  debut: r.start_at ? minutesDe(r.start_at) : null,
  fin: r.start_at ? minutesDe(r.start_at) + (r.duration_min || DUREE_DEFAUT) : null
})

/** A row, with just what is needed to talk about its slot. */
export function lireCreneau (id) {
  const r = db.prepare('SELECT id, content, day, checked, state, start_at, duration_min FROM tasks WHERE id = ?').get(id)
  return r ? toSlot(r) : null
}

/** All the rows of a day that have a time, in chronological order. */
export function creneauxDuJour (day) {
  return db.prepare(`
    SELECT id, content, day, checked, state, start_at, duration_min
    FROM tasks WHERE day = ? AND start_at IS NOT NULL
    ORDER BY start_at ASC`).all(day).map(toSlot)
}

/**
 * The display order of a day: what has a time first, in clock
 * order, then all the rest in its original order.
 *
 * A pure function over a list: it is the same rule on the server and on the screen,
 * and it is the only way they never diverge. Above all we do not sort
 * the untimed part by time, it keeps the order the user gave it by
 * hand, which is information in itself.
 */
export function trierJournee (tasks) {
  const keyOf = t => t.startAt ?? t.start_at ?? null
  const timed = []
  const untimed = []
  for (const t of tasks) (keyOf(t) ? timed : untimed).push(t)
  timed.sort((a, b) => {
    const d = minutesDe(keyOf(a)) - minutesDe(keyOf(b))
    if (d) return d
    // At equal time, the shorter one comes first: it is the one that blocks
    // the rest of the day the least.
    const da = a.durationMin ?? a.duration_min ?? DUREE_DEFAUT
    const db2 = b.durationMin ?? b.duration_min ?? DUREE_DEFAUT
    return da - db2
  })
  return [...timed, ...untimed]
}

/**
 * The pairs of slots that walk over each other.
 *
 * We NEVER block an overlap, we signal it. Two appointments at the
 * same time, it happens and is sometimes intended (a commute during a call):
 * an agent that refuses becomes an obstacle that gets worked around, and the user said
 * so explicitly. The signal, for its part, is glued at the end of the sentence.
 *
 * A checked row no longer overlaps anything: it is done, it belongs to the
 * past of the day.
 */
export function chevauchements (slots) {
  const list = slots
    .filter(c => c.debut != null && !c.checked)
    .sort((a, b) => a.debut - b.debut)
  const out = []
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      // The list is sorted: as soon as a neighbor starts after the end of the current one,
      // all the ones after start even later.
      if (list[j].debut >= list[i].fin) break
      out.push([list[i], list[j]])
    }
  }
  return out
}

/**
 * The overlap warning, glued to the end of a tool response.
 *
 * One sentence at the end of the response, never a refusal. We name only the first conflict, the one concerning the
 * row just placed: listing the six pairs of a busy day
 * produces a wall nobody reads anymore.
 */
export function signalChevauchement (day, id = null) {
  const pairs = chevauchements(creneauxDuJour(day))
  if (!pairs.length) return ''
  const relevant = (id != null && pairs.find(p => p[0].id === id || p[1].id === id)) || pairs[0]
  const [a, b] = relevant
  const others = pairs.length > 1 ? `, et ${pairs.length - 1} autre chevauchement${pairs.length > 2 ? 's' : ''} ce jour-là` : ''
  return `. Attention, ça se chevauche : « ${a.content} » ${direHeure(a.startAt)}-${direHeure(hhmm(a.fin))} et « ${b.content} » ${direHeure(b.startAt)}-${direHeure(hhmm(b.fin))}${others}. Je n'ai rien bloqué, dis-moi si tu veux que j'en décale un.`
}

/**
 * The gaps of a day, between two bounds.
 *
 * We first merge the slots that touch or overlap, otherwise an
 * overlap invented a negative gap. Crumbs of less than a quarter
 * of an hour are not gaps: nobody fits anything in ten
 * minutes between two appointments.
 */
export function trous (slots, { debut = '08:00', fin = '20:00', minimum = 15 } = {}) {
  const d0 = minutesDe(debut)
  const f0 = minutesDe(fin)
  const busy = slots
    .filter(c => c.debut != null && !c.checked)
    .map(c => [Math.max(d0, c.debut), Math.min(f0, c.fin)])
    .filter(([a, b]) => b > a)
    .sort((a, b) => a[0] - b[0])

  const merged = []
  for (const [a, b] of busy) {
    const last = merged[merged.length - 1]
    if (last && a <= last[1]) last[1] = Math.max(last[1], b)
    else merged.push([a, b])
  }

  const out = []
  let cursor = d0
  for (const [a, b] of merged) {
    if (a - cursor >= minimum) out.push({ debut: hhmm(cursor), fin: hhmm(a), minutes: a - cursor })
    cursor = Math.max(cursor, b)
  }
  if (f0 - cursor >= minimum) out.push({ debut: hhmm(cursor), fin: hhmm(f0), minutes: f0 - cursor })
  return out
}

/**
 * The next slot, and in how long.
 *
 * A slot already started and not finished wins over the next one: when
 * asking "what's next" at 15:10 with a call from 15:00 to 16:00, the useful
 * answer is the ongoing call, not the 17:00 appointment.
 */
export function prochainCreneau (slots, { a = maintenant() } = {}) {
  const m = minutesDe(a)
  const live = slots
    .filter(c => c.debut != null && !c.checked)
    .sort((x, y) => x.debut - y.debut)
  const ongoing = live.find(c => c.debut <= m && c.fin > m)
  if (ongoing) return { creneau: ongoing, dansMin: 0, enCours: true, resteMin: ongoing.fin - m }
  const next = live.find(c => c.debut > m)
  if (!next) return null
  return { creneau: next, dansMin: next.debut - m, enCours: false, resteMin: null }
}

/* ------------------------------------------------------------------ */
/* Writing                                                            */
/* ------------------------------------------------------------------ */

/**
 * Sets or changes the time of an existing task.
 *
 * The write is direct and not passed through `updateTask`: the list of fields
 * it accepts is closed and does not know the two time columns. We keep
 * the promise of `updateTask` nonetheless by pushing `modified_at`, otherwise the
 * row would look like it never moved.
 *
 * `at` at null REMOVES the time: it is the same gesture as taking a block off the
 * grid, it must not require a second tool.
 */
export function appliquerHoraire (id, { at, duration } = {}) {
  const t = lireCreneau(id)
  if (!t) return null

  let time = t.startAt
  if (at !== undefined) time = at === null || at === '' ? null : parseHeure(at)
  let mins = t.durationMin
  if (duration !== undefined) mins = duration === null || duration === '' ? null : parseDuree(duration)
  // A duration without a start time means nothing and would make the sorting
  // unpredictable: we drop it along with the time.
  if (!time) mins = null

  db.prepare('UPDATE tasks SET start_at = ?, duration_min = ?, modified_at = ? WHERE id = ?')
    .run(time, mins, now(), id)
  return lireCreneau(id)
}

/** The server's day, exposed here so the tools need only one import. */
export const aujourdHui = today