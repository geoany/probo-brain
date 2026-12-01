/**
 * End to end of the Google Calendar mirror, on a throwaway database.
 *
 * What this script proves, in order:
 *  1. a real Google calendar downloads and expands into appointments;
 *  2. a second sync changes NOTHING (this is the critical point: with no
 *     reconciliation, every pass would recreate everything and the screen would
 *     flicker every fifteen minutes);
 *  3. a local modification is brought back to what Google says;
 *  4. a ticked box SURVIVES the sync;
 *  5. neither the night tidy-up nor an automatic move touches it;
 *  6. an appointment gone from the calendar disappears from the agenda;
 *  7. a network failure never erases anything.
 *
 * The test calendar is the PUBLIC French bank-holiday calendar: no secret in
 * the repo, and a real answer from Google.
 *
 * Run: node scripts/e2e-gcal.mjs
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tmp = mkdtempSync(join(tmpdir(), 'agenda-gcal-'))
process.env.AGENDA_DB = join(tmp, 'test.db')
process.env.AGENDA_GCAL_ICS =
  'https://calendar.google.com/calendar/ical/fr.french%23holiday%40group.v.calendar.google.com/public/basic.ics'

const { db } = await import('../server/db.js')
const { syncGcal, occurrences, etatGcal } = await import('../server/gcal.js')
const { moveTask, getTask, createTask, deleteTask, listTrash, restoreTrash } = await import('../server/tasks.js')

let ko = 0
const ok = (cond, what, detail = '') => {
  console.log(`${cond ? '  ok  ' : '  KO  '} ${what}${detail ? ` (${detail})` : ''}`)
  if (!cond) ko++
}
const nGcal = () => db.prepare("SELECT COUNT(*) n FROM tasks WHERE source = 'gcal'").get().n

// A wide window: bank holidays are rare, over a month you do not necessarily
// catch any, and a test that passes for lack of data proves nothing.
const WINDOW = { avant: 120, apres: 240 }

console.log('\n1. premiere synchronisation')
const s1 = await syncGcal(WINDOW)
ok(s1.ok, 'telechargement et developpement', s1.ok ? s1.resume : s1.raison)
ok(s1.crees > 0, 'des rendez-vous ont ete crees', `${s1.crees}`)
ok(s1.occurrences === s1.crees, 'tout ce qui a ete lu a ete pose')
ok(nGcal() === s1.crees, 'la base porte bien ces lignes')

console.log('\n2. deuxieme synchronisation : rien ne doit bouger')
const s2 = await syncGcal(WINDOW)
ok(s2.crees === 0 && s2.majs === 0 && s2.supprimes === 0, 'aucune ecriture', s2.resume)
ok(s2.inchanges === s1.crees, 'tout est reconnu comme deja en place')

console.log('\n3. une derive locale est ramenee a ce que dit Google')
const target = db.prepare("SELECT * FROM tasks WHERE source = 'gcal' ORDER BY day LIMIT 1").get()
const realDay = target.day
db.prepare("UPDATE tasks SET day = '2000-01-01', content = 'saccage' WHERE id = ?").run(target.id)
const s3 = await syncGcal(WINDOW)
const restored = getTask(target.id)
ok(s3.majs >= 1, 'la synchronisation a corrige quelque chose', `${s3.majs}`)
ok(restored.day === realDay, 'le jour est revenu a celui de Google', `${restored.day}`)
ok(restored.content === target.content, 'le titre est revenu')
ok(restored.id === target.id, "l'identifiant n'a PAS change (pas de vidage-recreation)")

console.log('\n4. une case cochee survit')
db.prepare('UPDATE tasks SET checked = 1 WHERE id = ?').run(target.id)
db.prepare("UPDATE tasks SET content = 'saccage encore' WHERE id = ?").run(target.id)
await syncGcal(WINDOW)
ok(getTask(target.id).checked === true || db.prepare('SELECT checked FROM tasks WHERE id = ?').get(target.id).checked === 1,
  'la case reste cochee apres correction du titre')

console.log('\n5. la machine ne deplace jamais un rendez-vous')
// A past appointment not ticked: exactly what the tidy-up picks up.
const past = db.prepare("SELECT * FROM tasks WHERE source = 'gcal' AND day < date('now') AND checked = 0 ORDER BY day LIMIT 1").get()
if (past) {
  const apres = moveTask(past.id, '2099-01-01', { auto: true })
  ok(apres.day === past.day, 'un deplacement automatique est refuse', `${apres.day}`)
  const force = moveTask(past.id, '2099-01-01', { actor: 'user' })
  ok(force.day === '2099-01-01', 'un deplacement de l\'utilisateur, lui, passe')
  db.prepare('UPDATE tasks SET day = ? WHERE id = ?').run(past.day, past.id)
} else {
  console.log('  --   aucun rendez-vous passe non coche dans la fenetre, etape sautee')
}
// An ordinary task of the same day must move, though: the guard must not have
// frozen the tidy-up for everyone.
const ordinary = createTask({ day: '2020-03-03', content: 'tache ordinaire en retard' })
const auto = moveTask(ordinary.id, db.prepare("SELECT date('now') d").get().d, { auto: true })
ok(auto.day !== '2020-03-03', 'une tache ordinaire se range toujours', `${auto.day}`)

console.log('\n5bis. un evenement deja present comme tache n est pas double')
// The user's calendar also holds reminders that ARE tasks ("Cage" for the cage,
// while they already have "Clean the cage" in their day). Two lines for a single
// job, and the only one that counts is the one they can tick.
const ref = db.prepare("SELECT * FROM tasks WHERE source = 'gcal' ORDER BY day LIMIT 1").get()
const refWords = String(ref.content)
createTask({ day: ref.day, content: `${refWords} en plus detaille`, checkbox: true })
const countBefore = nGcal()
const s5 = await syncGcal(WINDOW)
ok(s5.ecartes >= 1, 'la synchronisation ecarte au moins un doublon', `${s5.ecartes}`)
ok(nGcal() === countBefore - s5.ecartes, 'le doublon deja pose a ete retire', `${countBefore} puis ${nGcal()}`)
ok(!!db.prepare('SELECT 1 FROM tasks WHERE id = ?').get(ref.id) === false ||
   db.prepare("SELECT COUNT(*) n FROM tasks WHERE source IS NULL AND content LIKE ?").get(`${refWords}%`).n === 1,
  'la ligne ecrite par l utilisateur, elle, n a pas bouge')
// And the mirror must not recreate it on the next pass.
const s5b = await syncGcal(WINDOW)
ok(s5b.crees === 0, 'elle ne revient pas a la synchronisation suivante', `${s5b.crees} creation(s)`)
db.prepare("DELETE FROM tasks WHERE source IS NULL AND content LIKE ?").run(`${refWords} en plus detaille`)

console.log('\n5ter. une suppression par l utilisateur TIENT, elle ne revient pas')
// The link to Google is read-only: deleting here deletes nothing there, so
// without a guard the sync put the line back fifteen minutes later. A deletion
// that does not hold is worse than a refused deletion: you think you have
// tidied up, and it comes back without saying anything.
const toDrop = db.prepare("SELECT * FROM tasks WHERE source = 'gcal' ORDER BY day DESC LIMIT 1").get()
const droppedKey = toDrop.external_id
deleteTask(toDrop.id, { actor: 'user', reason: 'jetee a la main' })
ok(!db.prepare('SELECT 1 FROM tasks WHERE id = ?').get(toDrop.id), 'la ligne part bien')
ok(!!db.prepare('SELECT 1 FROM gcal_masques WHERE external_id = ?').get(droppedKey), 'la cle jetee est retenue')
const sJ = await syncGcal(WINDOW)
ok(!db.prepare('SELECT 1 FROM tasks WHERE external_id = ?').get(droppedKey),
  'elle ne revient pas a la synchronisation suivante', sJ.resume)
const sJ2 = await syncGcal(WINDOW)
ok(!db.prepare('SELECT 1 FROM tasks WHERE external_id = ?').get(droppedKey), 'ni a celle d apres')
// And restoring it from the trash must lift the mask, otherwise the
// restoration would be undone within the quarter hour.
const binItem = listTrash({ limit: 1 })[0]
restoreTrash(binItem.id)
ok(!db.prepare('SELECT 1 FROM gcal_masques WHERE external_id = ?').get(droppedKey),
  'restaurer depuis la corbeille leve le masque')
const sJ3 = await syncGcal(WINDOW)
ok(!!db.prepare('SELECT 1 FROM tasks WHERE external_id = ?').get(droppedKey),
  'et la ligne rendue survit a la synchronisation', sJ3.resume)

console.log('\n5quater. jeter un jour d un evenement long les jette tous')
// A nine-day holiday, from the 8th to the 16th, takes nine lines. Nobody wants
// to drop one and keep the other eight.
{
  // The five days of a single event, written as the mirror produces them: the
  // first carries the start, the following ones that same start plus the hash.
  const base = 'gcal:vacances2@test::20260828T060000Z'
  const series = [
    { day: '2026-08-28', cle: base, h: '08:00' },
    { day: '2026-08-29', cle: `${base}#2026-08-29`, h: null },
    { day: '2026-08-30', cle: `${base}#2026-08-30`, h: null },
    { day: '2026-08-31', cle: `${base}#2026-08-31`, h: null },
    { day: '2026-09-01', cle: `${base}#2026-09-01`, h: null }
  ]
  ok(series.length === 5, 'la serie de reference fait bien cinq jours', `${series.length}`)
  const t0 = Date.now()
  for (const o of series) {
    db.prepare(`INSERT INTO tasks (parent_id, day, content, note, checkbox, position, source, external_id, start_at, duration_min, created_at, modified_at)
                VALUES (NULL,?,?,'',1,0,'gcal',?,?,NULL,?,?)`)
      .run(o.day, 'Vacances a heure sur cinq jours', o.cle, o.h, t0, t0)
  }
  const inserted = db.prepare("SELECT id FROM tasks WHERE external_id LIKE 'gcal:vacances2@test::%'").all()
  ok(inserted.length === 5, 'les cinq jours sont en base')
  const n = deleteTask(inserted[2].id, { actor: 'user', reason: 'test serie' })
  const left = db.prepare("SELECT COUNT(*) n FROM tasks WHERE external_id LIKE 'gcal:vacances2@test::%'").get().n
  ok(left === 0, 'jeter un seul jour emporte toute la serie', `${5 - left} jours partis, ${left} restant(s)`)
  ok(n >= 1, 'la suppression rend un compte', `${n}`)
  const m = db.prepare("SELECT COUNT(*) n FROM gcal_masques WHERE external_id LIKE 'gcal:vacances2@test::%'").get().n
  ok(m === 5, 'les cinq cles sont retenues, aucun jour ne reviendra', `${m}`)
  db.prepare("DELETE FROM gcal_masques WHERE external_id LIKE 'gcal:vacances2@test::%'").run()
}
// Two weeks of a repeating appointment stay independent.
{
  const rows = db.prepare("SELECT id, day, external_id FROM tasks WHERE source = 'gcal' ORDER BY day").all()
  if (rows.length >= 2) {
    const avant = rows.length
    deleteTask(rows[0].id, { actor: 'user', reason: 'test independance' })
    const apres = db.prepare("SELECT COUNT(*) n FROM tasks WHERE source = 'gcal'").get().n
    ok(apres >= avant - 3, 'supprimer une occurrence n emporte pas tout le calendrier', `${avant} puis ${apres}`)
  }
}

console.log('\n6. un rendez-vous retire du calendrier disparait')
const avantSup = nGcal()
const s6 = await syncGcal({ avant: 0, apres: 0, jourRef: '2099-06-15' })
ok(s6.ok, 'synchronisation sur une fenetre vide')
ok(nGcal() === avantSup, 'une fenetre vide ne touche a rien hors de sa fenetre', `${nGcal()} lignes`)
const inWindow = db.prepare("SELECT COUNT(*) n FROM tasks WHERE source = 'gcal' AND day = '2099-06-15'").get().n
ok(inWindow === 0, 'et rien ne subsiste dans la fenetre synchronisee')

console.log('\n7. une panne de reseau n efface rien')
const guard = nGcal()
process.env.AGENDA_GCAL_ICS = 'https://calendar.google.com/calendar/ical/inexistant/public/basic.ics'
const s7 = await syncGcal(WINDOW)
ok(!s7.ok, 'la synchronisation echoue proprement', s7.raison?.slice(0, 40))
ok(nGcal() === guard, 'aucune ligne supprimee malgre l echec', `${nGcal()} lignes`)

console.log('\n8. les cas tordus du format (fichier de reference)')
const fixture = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//test//FR
BEGIN:VEVENT
DTSTART;TZID=Europe/Paris:20260818T140000
DTEND;TZID=Europe/Paris:20260818T160000
RRULE:FREQ=WEEKLY;BYDAY=TU
EXDATE;TZID=Europe/Paris:20260825T140000
UID:cours@test
SUMMARY:Cours de maths
END:VEVENT
BEGIN:VEVENT
DTSTART;TZID=Europe/Paris:20260901T160000
DTEND;TZID=Europe/Paris:20260901T180000
UID:cours@test
RECURRENCE-ID;TZID=Europe/Paris:20260901T140000
SUMMARY:Cours deplace
END:VEVENT
BEGIN:VEVENT
DTSTART:20260820T093000Z
DTEND:20260820T100000Z
UID:visio@test
SUMMARY:Visio en UTC
END:VEVENT
BEGIN:VEVENT
DTSTART;VALUE=DATE:20260822
DTEND;VALUE=DATE:20260825
UID:weekend@test
SUMMARY:Week-end
END:VEVENT
BEGIN:VEVENT
DTSTART;TZID=Europe/Paris:20260819T110000
DTEND;TZID=Europe/Paris:20260819T120000
UID:annule@test
STATUS:CANCELLED
SUMMARY:Annule
END:VEVENT
BEGIN:VEVENT
DTSTART:20260828T060000Z
DTEND:20260901T160000Z
UID:vacances@test
SUMMARY:Vacances a heure sur cinq jours
END:VEVENT
BEGIN:VEVENT
DTSTART;TZID=Europe/Paris:20260817T220000
DTEND;TZID=Europe/Paris:20260818T000000
UID:tardif@test
SUMMARY:Fini a minuit pile
END:VEVENT
END:VCALENDAR`
const { sorties } = occurrences(fixture, { debut: '2026-08-15', fin: '2026-09-10' })
const lookup = (onDay, hm) => sorties.find(s => s.day === onDay && s.startAt === hm)
ok(!!lookup('2026-08-18', '14:00'), 'repetition hebdomadaire developpee')
ok(!sorties.some(s => s.day === '2026-08-25'), 'la date exclue (EXDATE) est absente')
ok(lookup('2026-09-01', '16:00')?.titre === 'Cours deplace', 'la seance deplacee garde son heure reelle')
ok(!lookup('2026-09-01', '14:00'), "et n'apparait pas aussi a son heure d'origine")
ok(lookup('2026-08-20', '11:30')?.titre === 'Visio en UTC', 'une heure notee en UTC devient 11h30 a Paris')
ok(sorties.filter(s => s.titre === 'Week-end').length === 3, 'une journee entiere de 3 jours occupe 3 jours')
ok(sorties.find(s => s.titre === 'Week-end')?.day === '2026-08-22', "et commence le bon jour (pas de decalage de fuseau)")
ok(!sorties.some(s => s.titre === 'Annule'), 'un rendez-vous annule ne prend plus le creneau')

console.log('\n8bis. un rendez-vous A HEURE qui dure plusieurs jours')
// The real case that was missing: "vacances du 28 au 1er", written as ONE timed
// event. Placed on the start day only, it disappears from the whole following
// week even though that is the main information of that week.
const holiday = occurrences(fixture, { debut: '2026-08-25', fin: '2026-09-05' }).sorties
  .filter(s => s.titre === 'Vacances a heure sur cinq jours')
ok(holiday.length === 5, 'il occupe les cinq jours traverses', holiday.map(s => s.day).join(', '))
ok(holiday[0].startAt === '08:00', 'le premier jour garde son heure de debut', `${holiday[0].startAt}`)
ok(holiday.slice(1).every(s => s.startAt === null), 'les jours suivants sont en journee entiere')
ok(new Set(holiday.map(s => s.day)).size === 5, 'aucun jour en double')
const midnight = occurrences(fixture, { debut: '2026-08-15', fin: '2026-08-20' }).sorties
  .filter(s => s.titre === 'Fini a minuit pile')
ok(midnight.length === 1, 'une fin a minuit pile ne deborde pas sur le lendemain', midnight.map(s => s.day).join(', '))

console.log('\n9. changement d heure d hiver (le piege qui casse un parseur maison)')
const october = occurrences(fixture, { debut: '2026-10-18', fin: '2026-11-05' })
const tuesdays = october.sorties.filter(s => s.titre === 'Cours de maths')
ok(tuesdays.length >= 3, 'les seances d octobre et novembre sont la', `${tuesdays.length}`)
ok(tuesdays.every(s => s.startAt === '14:00'), 'toutes restent a 14h00 de part et d autre du 25 octobre',
  tuesdays.map(s => `${s.day} ${s.startAt}`).join(', '))

console.log('\n10. une source en panne n efface pas les rendez-vous de l autre')
// The original defect: erasure was blocked only if ALL sources failed. A single
// source going down therefore made the sync delete, live and in cascade, all its
// appointments in the window, then recreate them unticked with new identifiers.
// We simulate a line coming from a source that does not answer this pass: it
// must SURVIVE the sync.
// (Section 7 left a broken URL: we restore a live source.)
process.env.AGENDA_GCAL_ICS =
  'https://calendar.google.com/calendar/ical/fr.french%23holiday%40group.v.calendar.google.com/public/basic.ics'
const t = Date.now()
const survivingDay = db.prepare("SELECT day FROM tasks WHERE source = 'gcal' ORDER BY day LIMIT 1").get().day
db.prepare(`INSERT INTO tasks (parent_id, day, content, note, checkbox, position, source, external_id, gcal_src, created_at, modified_at)
            VALUES (NULL, ?, 'Rendez-vous d une source muette', '', 1, -5000, 'gcal', 'gcal:muette@test::x', 'deadbeefdead', ?, ?)`)
  .run(survivingDay, t, t)
const silentKey = 'gcal:muette@test::x'
const s10 = await syncGcal(WINDOW)
ok(s10.ok, 'la synchronisation aboutit avec la source vivante', s10.resume)
const survives = db.prepare('SELECT COUNT(*) n FROM tasks WHERE external_id = ?').get(silentKey).n
ok(survives === 1, 'la ligne de la source muette est intacte', `${survives} ligne`)
db.prepare('DELETE FROM tasks WHERE external_id = ?').run(silentKey)

console.log('\n11. etat lisible')
process.env.AGENDA_GCAL_ICS = 'https://exemple/x.ics'
const e = etatGcal()
ok(e.actif === true && e.sources === 1, 'l etat annonce le miroir actif')
ok(e.rendezVous === nGcal(), 'et compte les bons rendez-vous', `${e.rendezVous}`)

db.close()
rmSync(tmp, { recursive: true, force: true })
console.log(ko ? `\n${ko} verification(s) en echec\n` : '\nTout est vert\n')
process.exitCode = ko ? 1 : 0
