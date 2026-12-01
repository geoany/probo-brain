import https from 'node:https'
import { createHash } from 'node:crypto'
import ICAL from 'ical.js'
import { db, now, logJournal } from './db.js'
import { getTask } from './tasks.js'
import { similar } from './text.js'

/**
 * The Google calendar, mirrored into the to-do app.
 *
 * What this file does, plainly: it fetches the user's calendar from Google as
 * an .ics file (the standard calendar format), it expands the appointments that
 * repeat (a class every week is written ONCE in the file, with its recurrence
 * rule), and it places each appointment of the current window as a row of the
 * to-do app.
 *
 * Three choices that are not negotiable:
 *
 * 1. A Google appointment is a TASK, not a new kind of object. The whole
 *    application knows only one data model, and the time grid, the outliner and
 *    the agent already know how to do everything with it. Adding an event table
 *    would have forced us to double every display.
 * 2. These tasks are CHECKED like the others (the sync never touches the
 *    `checked` column), but their DATE is a mirror: the truth lives in Google.
 *    The machine may not move them (guard in `moveTask`), and the next sync puts
 *    back the time Google announces. To cancel an appointment, you cancel it in
 *    Google.
 * 3. We NEVER touch a task outside the synchronized window. Without that rule,
 *    the first sync of an empty calendar would erase the whole history of past
 *    appointments.
 *
 * Two traps already paid for, not to be rediscovered:
 *
 * - Google answers 429 ("automated queries") on this server's IPv6 and 200 on
 *   its IPv4. Hence the forced `family: 4` lower down. Without it, the sync
 *   fails with an HTML error page instead of a calendar, permanently.
 * - An "all day" date has no time. Converting it by time
 *   zone shifts it by a day (an appointment on the 22nd becomes the 21st). So we
 *   read its raw fields, without going through the zone.
 */

const TZ = 'Europe/Paris'
const MAX_DURATION = 8 * 60          // beyond that, we do not occupy the grid: it is context, not a slot
const MAX_OCCURRENCES = 2000    // safety net against a malformed infinite recurrence rule

/** The .ics URLs to follow, comma-separated in the environment. */
export function sources () {
  return String(process.env.AGENDA_GCAL_ICS || '')
    .split(',').map(s => s.trim()).filter(Boolean)
}

export const gcalActif = () => sources().length > 0

/**
 * The short fingerprint of an .ics source: it files a mirror row under the
 * calendar that supplied it. We hash the whole URL (secret calendar
 * URLs are tokens, we do not want to copy them in plain text into the database)
 * into twelve hex characters, easily enough to tell two or three sources apart.
 */
export function empreinteSource (url) {
  return createHash('sha1').update(String(url)).digest('hex').slice(0, 12)
}

/**
 * Downloads a URL while forcing IPv4 (see the Google trap above).
 * No `fetch` here: it cannot choose the address family without
 * embedding a dispatcher, and that is exactly the only setting we need.
 */
function download (url, { timeoutMs = 20_000 } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      family: 4,
      headers: { 'user-agent': 'probo-brain/1.0', accept: 'text/calendar' }
    }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume()
        return download(res.headers.location, { timeoutMs }).then(resolve, reject)
      }
      if (res.statusCode !== 200) {
        res.resume()
        return reject(new Error(`HTTP ${res.statusCode}`))
      }
      let buf = ''
      res.setEncoding('utf8')
      res.on('data', c => { buf += c })
      res.on('end', () => resolve(buf))
    })
    req.on('error', reject)
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')))
  })
}

/* The day and time in Paris, whatever the server's time. The server may run in
   UTC: we never trust its clock to say "which day". */
const parisFmt = new Intl.DateTimeFormat('fr-CA', {
  timeZone: TZ,
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hour12: false
})
function inParis (dateJs) {
  const p = Object.fromEntries(parisFmt.formatToParts(dateJs).map(x => [x.type, x.value]))
  return { day: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}` }
}

/**
 * The real instant of a calendar time written in a given zone.
 *
 * We seek the inverse of what `Intl` knows how to do: "14:00 on October 27 in
 * Paris, what instant is that?". We start from a first guess in UTC, we look
 * at what this zone would show at that instant, and correct by the offset.
 * Two passes suffice, the second only serving the times sitting right inside
 * the jump of a daylight-saving change.
 */
function instantInZone (y, mo, d, h, mi, tz) {
  const target = Date.UTC(y, mo - 1, d, h, mi)
  let t = target
  for (let i = 0; i < 2; i++) {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('fr-CA', {
        timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
      }).formatToParts(new Date(t)).map(x => [x.type, x.value])
    )
    const shown = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second)
    const offset = target - shown
    if (!offset) break
    t += offset
  }
  return t
}

/**
 * An appointment's time, brought back to Paris, WITHOUT depending on the
 * VTIMEZONE block.
 *
 * Trap paid for in testing: when the file does not declare the zone it uses
 * (which Google always does, but other emitters do not), the library treats
 * the time as UTC and the whole calendar shifts by two hours in summer, by one
 * in winter. So we do NOT read the computed instant: we read the digits written
 * in the file ("14:00") and the zone name beside them, and we do the conversion
 * ourselves. By far the most frequent case, a calendar already written in Paris
 * time, then requires no conversion at all, hence no chance of getting it wrong.
 */
function localTime (t) {
  const zone = t.zone?.tzid || (t.zone === ICAL.Timezone.utcTimezone ? 'UTC' : null)
  const dayStr = rawDay(t)
  const hm = `${pad(t.hour)}:${pad(t.minute)}`

  // Already in Paris, or a "floating" time (no zone, hence local by
  // definition): the digits in the file are already the right ones.
  if (!zone || zone === TZ || zone === 'floating') return { day: dayStr, hm, epoch: instantInZone(t.year, t.month, t.day, t.hour, t.minute, TZ) }

  const tz = zone === 'Z' ? 'UTC' : zone
  let epoch
  try {
    epoch = instantInZone(t.year, t.month, t.day, t.hour, t.minute, tz)
  } catch {
    // Zone unknown to Intl (a homegrown TZID from old software): we prefer
    // showing the written time rather than shifting it at random.
    return { day: dayStr, hm, epoch: instantInZone(t.year, t.month, t.day, t.hour, t.minute, TZ) }
  }
  return { ...inParis(new Date(epoch)), epoch }
}
const pad = n => String(n).padStart(2, '0')
const rawDay = t => `${t.year}-${pad(t.month)}-${pad(t.day)}`
const addDays = (iso, n) => {
  const [y, m, d] = iso.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + n))
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`
}

/**
 * Expands an .ics calendar into dated occurrences, over a closed window.
 *
 * We bound the window BEFORE expanding the recurrences: a weekly class
 * with no end date would otherwise produce an infinite sequence.
 */
export function occurrences (icsText, { debut, fin }) {
  const comp = new ICAL.Component(ICAL.parse(icsText))
  const nomCal = comp.getFirstPropertyValue('x-wr-calname') || null
  const boundStart = ICAL.Time.fromJSDate(new Date(`${debut}T00:00:00Z`), true)
  const boundEnd = ICAL.Time.fromJSDate(new Date(`${fin}T23:59:59Z`), true)
  const sorties = []

  for (const ve of comp.getAllSubcomponents('vevent')) {
    let ev
    try { ev = new ICAL.Event(ve) } catch { continue }
    // A recurrence exception ("the class of September 1 moves to 16:00")
    // is carried by the iterator of the master event: handling it here as
    // well would make it appear twice.
    if (ev.isRecurrenceException()) continue

    if (ev.isRecurring()) {
      let it
      try { it = ev.iterator() } catch { continue }
      let next, guard = 0
      while ((next = it.next()) && guard++ < MAX_OCCURRENCES) {
        if (next.compare(boundEnd) > 0) break
        if (next.compare(boundStart) < 0) continue
        let det
        try { det = ev.getOccurrenceDetails(next) } catch { continue }
        pushOccurrence(sorties, ev, det.item, det.startDate, det.endDate, next)
      }
    } else {
      if (!ev.startDate) continue
      if (ev.endDate && ev.endDate.compare(boundStart) < 0) continue
      if (ev.startDate.compare(boundEnd) > 0) continue
      pushOccurrence(sorties, ev, ev, ev.startDate, ev.endDate, null)
    }
  }
  return { nomCal, sorties }
}

function pushOccurrence (acc, ev, item, start, end, occId) {
  // A cancelled appointment stays present in the file with that status: without
  // this test, it would keep occupying the slot after its cancellation.
  const status = item.component?.getFirstPropertyValue('status')
  if (String(status || '').toUpperCase() === 'CANCELLED') return

  const titre = String(item.summary || '').trim() || '(sans titre)'
  const lieu = String(item.location || '').trim()
  const journee = start.isDate

  if (journee) {
    // A three-day all-day event must be seen on all three days, otherwise
    // the user believes their Saturday is free. The end date of an .ics is exclusive.
    const d0 = rawDay(start)
    const d1 = end ? rawDay(end) : d0
    let j = d0, guard = 0
    do {
      acc.push({ uid: ev.uid, occId: j, day: j, startAt: null, durationMin: null, titre, lieu, journee: true })
      j = addDays(j, 1)
    } while (j < d1 && guard++ < 30)
    return
  }

  const l = localTime(start)
  const f = end ? localTime(end) : null
  let duree = f ? Math.round((f.epoch - l.epoch) / 60_000) : null
  if (!(duree > 0)) duree = null
  if (duree > MAX_DURATION) duree = null
  const base = occId ? occId.toICALString() : `${l.day}T${l.hm}`

  acc.push({
    uid: ev.uid,
    occId: base,
    day: l.day,
    startAt: l.hm,
    durationMin: duree,
    titre,
    lieu,
    journee: false
  })

  // A timed appointment can last SEVERAL DAYS: "a three-day holiday, from the
  // 8th to the 16th" is written as a single event that starts at 8:00 on the 8th and ends
  // at 18:00 on the 16th. Placed on the departure day alone, it disappeared from the whole
  // following week, and yet it is the most important information of
  // that week. So we spread it over the days it crosses, as all-day
  // entries: beyond the first day, the start time no longer means anything.
  if (!f || f.day <= l.day) return
  // An end at midnight sharp belongs to the previous day: an appointment from 22:00
  // to midnight does not spill over into the next day.
  const last = f.hm === '00:00' ? addDays(f.day, -1) : f.day
  let j = addDays(l.day, 1), guard = 0
  while (j <= last && guard++ < 60) {
    acc.push({
      uid: ev.uid,
      occId: `${base}#${j}`,
      day: j,
      startAt: null,
      durationMin: null,
      titre,
      lieu,
      journee: true,
      suite: true
    })
    j = addDays(j, 1)
  }
}

/** The stable identity of an occurrence: it survives a daylight-saving change. */
const externalKey = o => `gcal:${o.uid}::${o.occId}`

/** The text shown in the to-do app. The location sits on the same line, in grey. */
const contentOf = o => (o.lieu ? `${o.titre} · ${o.lieu}` : o.titre)

/**
 * Synchronizes the configured calendars in the requested window.
 *
 * The principle is a reconciliation, not an empty followed by a refill: we
 * compare the existing data to what Google says and touch only what differs.
 * Without it, each pass would change every appointment's identifier and the
 * whole grid would blink every fifteen minutes.
 */
export async function syncGcal ({ avant = 7, apres = 28, dryRun = false, jourRef = null } = {}) {
  const urls = sources()
  const t0 = Date.now()
  if (!urls.length) return { ok: false, raison: 'aucune source configuree (AGENDA_GCAL_ICS)' }

  const anchor = jourRef || inParis(new Date()).day
  const debut = addDays(anchor, -Math.abs(avant))
  const fin = addDays(anchor, Math.abs(apres))

  const batch = []
  const erreurs = []
  let nomCal = null
  // The sources that ANSWERED. This is what bounds the deletion: a failing
  // source must not make it erase the other's appointments, and without this
  // list we would not know who owns a row absent from the batch.
  const sourcesOk = new Set()
  for (const url of urls) {
    const src = empreinteSource(url)
    try {
      const icsText = await download(url)
      if (!/BEGIN:VCALENDAR/.test(icsText)) throw new Error('reponse sans calendrier (Google a peut-etre refuse la requete)')
      const r = occurrences(icsText, { debut, fin })
      nomCal = nomCal || r.nomCal
      batch.push(...r.sorties.map(o => ({ ...o, src })))
      sourcesOk.add(src)
    } catch (e) {
      erreurs.push(`${url.slice(0, 60)}… : ${e.message}`)
    }
  }
  // A download failure must NEVER translate into an erasure:
  // "Google did not answer" and "the user has no appointment left" are
  // opposites, and only the second allows deleting.
  if (erreurs.length && !batch.length) {
    return { ok: false, raison: erreurs.join(' | '), duree: Date.now() - t0 }
  }

  // Two appointments can share a key if the calendar is inconsistent:
  // the last one read wins, rather than a uniqueness violation that breaks the pass.
  const byKey = new Map()
  for (const o of batch) byKey.set(externalKey(o), o)

  // The reconciliation is done on the WHOLE mirror, with no day bound: the external
  // key is unique across the whole table, and a row pushed outside the
  // window (by a gesture of the user, or by an appointment postponed by a month
  // at Google) must be found and corrected, not recreated as a duplicate.
  const existingRows = db.prepare(
    "SELECT id, external_id, day, content, start_at, duration_min, gcal_src FROM tasks WHERE source = 'gcal'"
  ).all()
  const existingByKey = new Map(existingRows.map(r => [r.external_id, r]))

  /**
   * The user's calendar does not contain only appointments: it also holds
   * reminders that ARE tasks ("Laundry", while "Do the laundry" is already in the day). When the task
   * already exists in the day, importing it a second time gives two rows for a
   * single job, and only the one they can check counts. So we set the occurrence
   * aside, without ever writing on THEIR row: the mirror has no business
   * modifying what the user typed, it just has to not double it.
   *
   * The matching is textual and deterministic (`similar`, the same brick that
   * already deduplicates rules and facts), not a model call: it
   * runs every fifteen minutes, it must be instant and give the same result
   * twice. Measured on real data: the reminder matches its task, and the other
   * 89 pairs of the same day are left alone.
   */
  // What the user threw away from the mirror does not come back. The link to Google
  // being read-only, the deletion can only be local: without this list,
  // it would be undone the next quarter of an hour.
  const masks = new Set(db.prepare('SELECT external_id FROM gcal_masques').all().map(r => r.external_id))

  const alreadyInDay = (dayStr, rowText) => {
    const rows = db.prepare(
      "SELECT content FROM tasks WHERE day = ? AND source IS NULL AND content <> ''"
    ).all(dayStr)
    return rows.some(l => similar(rowText, l.content))
  }

  const tally = { crees: 0, majs: 0, supprimes: 0, inchanges: 0, ecartes: 0 }
  const detail = { crees: [], majs: [], supprimes: [], ecartes: [] }

  const insert = db.prepare(`
    INSERT INTO tasks (parent_id, day, content, note, checkbox, position, source, external_id, start_at, duration_min, gcal_src, created_at, modified_at)
    VALUES (NULL, ?, ?, '', 1, ?, 'gcal', ?, ?, ?, ?, ?, ?)
  `)
  const update = db.prepare(
    'UPDATE tasks SET day = ?, content = ?, start_at = ?, duration_min = ?, gcal_src = ?, modified_at = ? WHERE id = ?'
  )
  const removeRow = db.prepare("DELETE FROM tasks WHERE id = ? AND source = 'gcal'")

  const apply = db.transaction(() => {
    const t = now()
    for (const [key, o] of byKey) {
      const rowText = contentOf(o)
      const oldRow = existingByKey.get(key)
      // The task already exists in this day: we do not make a second
      // one. The test runs BEFORE creation as before update, so that an
      // already-placed duplicate disappears too (it will not be in the kept
      // keys, so the deletion loop below takes it away).
      if (masks.has(key) || alreadyInDay(o.day, rowText)) {
        byKey.delete(key)
        tally.ecartes++
        detail.ecartes.push(`${o.day} ${o.titre}`)
        continue
      }
      if (!oldRow) {
        // Position: above everything already placed that day. A fixed
        // appointment is read first, the rest of the day arranges itself
        // around it.
        const min = db.prepare('SELECT MIN(position) p FROM tasks WHERE day = ? AND parent_id IS NULL').get(o.day)?.p
        const pos = min == null ? 0 : min - 1000
        insert.run(o.day, rowText, pos, key, o.startAt, o.durationMin, o.src, t, t)
        tally.crees++
        detail.crees.push(`${o.day} ${o.startAt || 'jour'} ${o.titre}`)
        continue
      }
      const change = oldRow.day !== o.day || oldRow.content !== rowText ||
        (oldRow.start_at || null) !== (o.startAt || null) ||
        (oldRow.duration_min ?? null) !== (o.durationMin ?? null) ||
        (oldRow.gcal_src || null) !== (o.src || null)
      if (change) {
        update.run(o.day, rowText, o.startAt, o.durationMin, o.src, t, oldRow.id)
        tally.majs++
        detail.majs.push(`${o.day} ${o.startAt || 'jour'} ${o.titre}`)
      } else tally.inchanges++
    }
    // The deletion, for its part, stays bounded to the window: outside the window
    // we asked Google nothing, so the absence of an appointment proves nothing.
    // Without this bound, the first sync would erase the whole history
    // of past appointments.
    //
    // And it touches ONLY the sources that answered this pass: a failing
    // source said nothing about its appointments, so its silence does not prove
    // they disappeared. Without this bound, a single source going down erased
    // in cascade (without the trash) all the other's appointments over −7/+28 d,
    // then recreated them unchecked with new identifiers. A row whose
    // source is not in `sourcesOk` (a source unknown from before the field,
    // included) is therefore left as is.
    for (const [key, oldRow] of existingByKey) {
      if (byKey.has(key)) continue
      if (!oldRow.gcal_src || !sourcesOk.has(oldRow.gcal_src)) continue
      if (!oldRow.day || oldRow.day < debut || oldRow.day > fin) continue
      removeRow.run(oldRow.id)
      tally.supprimes++
      detail.supprimes.push(`${oldRow.day} ${oldRow.start_at || 'jour'} ${oldRow.content}`)
    }
  })

  if (!dryRun) apply()

  const resume = `${tally.crees} cree(s), ${tally.majs} mis a jour, ${tally.supprimes} retire(s), ${tally.inchanges} inchange(s)` +
    (tally.ecartes ? `, ${tally.ecartes} ecarte(s) car deja dans la journee` : '')
  if (!dryRun && (tally.crees || tally.majs || tally.supprimes || tally.ecartes)) {
    logJournal('gcal', `Calendrier synchronise : ${resume}`, JSON.stringify(detail))
  }
  return {
    ok: true,
    calendrier: nomCal,
    fenetre: { debut, fin },
    occurrences: byKey.size,
    ...tally,
    detail,
    erreurs,
    resume,
    duree: Date.now() - t0
  }
}

/** True if this task comes from the Google calendar (hence untouchable). */
export function estGcal (idOrTask) {
  const t = typeof idOrTask === 'object' ? idOrTask : getTask(idOrTask)
  return !!t && t.source === 'gcal'
}

/** The readable state of the mirror, for the API and for the agent. */
export function etatGcal () {
  const urls = sources()
  const n = db.prepare("SELECT COUNT(*) n FROM tasks WHERE source = 'gcal'").get().n
  const lastRow = db.prepare("SELECT summary, created_at FROM journal WHERE kind = 'gcal' ORDER BY id DESC LIMIT 1").get()
  return {
    actif: urls.length > 0,
    sources: urls.length,
    rendezVous: n,
    derniereSync: lastRow ? { resume: lastRow.summary, at: lastRow.created_at } : null
  }
}
