import { db, today, addDays } from '../db.js'
import { getTask, moveTask } from '../tasks.js'
import {
  parseHeure, parseDuree, analyserHoraire, appliquerHoraire, lireCreneau,
  creneauxDuJour, trierJournee, chevauchements, signalChevauchement, trous,
  prochainCreneau, direHeure, direDuree, hhmm, maintenant, DUREE_DEFAUT
} from '../schedule.js'

/**
 * The agent's time tools.
 *
 * Same shape as server/agent/tools.js: a `defs` array of triples
 * [name, description, properties], a `handlers` object, and the two annexes
 * `labels` (what is displayed in the chat while the tool runs) and `writers` (the
 * tools after which the interface refreshes). The aggregation with the general
 * tools happens in tools.js, not here.
 *
 * WARNING: everything written in the descriptions and in the answers goes to the
 * model and must be ACCENTED. A model mimics the style of its prompt: fed with
 * French without accents, it answers without accents. Code comments, on the other
 * hand, stay without accents as everywhere in the project.
 *
 * A slot remains an ORDINARY task: these tools create nothing, they put a time on
 * a line that already exists and that keeps its group, its state, its checkbox
 * and its trash.
 */

const num = v => (v === '' || v == null ? null : Number(v))
const withoutHash = s => String(s || '').replace(/^\s*#+\s*/, '')

const DAY_NAMES = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi']
const dayOf = iso => {
  const [y, m, d] = String(iso).split('-').map(Number)
  return DAY_NAMES[new Date(y, m - 1, d).getDay()]
}

/** "15h-16h", or just "15h" when the duration was never given. */
const range = c => (c.durationMin
  ? `${direHeure(c.startAt)}-${direHeure(hhmm(c.fin))}`
  : direHeure(c.startAt))

/** "in 20 minutes", "in 1h30": never a raw number of minutes. */
const inMinutes = min => {
  if (min <= 0) return 'maintenant'
  if (min < 60) return `dans ${min} minutes`
  return `dans ${direDuree(min)}`
}

/* ------------------------------------------------------------------ */
/* Declarations sent to the model                                      */
/* ------------------------------------------------------------------ */

export const defs = [
  ['schedule_task', "Donne une HEURE à une tâche qui existe déjà, ou change celle qu'elle a. À appeler dès que l'utilisateur parle d'un moment précis : « à 15h j'ai un call avec Paul », « le dentiste c'est mardi 9h30 », « bloque-moi deux heures ce matin ». La tâche garde son groupe, son état et sa case à cocher : un créneau reste une tâche ordinaire, jamais un objet à part. Deux créneaux qui se chevauchent sont SIGNALÉS, jamais refusés.", {
    id: ['number', 'identifiant de la tâche à laquelle donner une heure', true],
    at: ['string', "l'heure, telle qu'elle est dite : « 15h », « 15h30 », « midi », « 8h du soir », « de 14h a 16h »", true],
    duration: ['string', "combien de temps ça prend, tel que c'est dit : « une heure », « 45 min », « 1h30 ». Inutile si l'heure de fin est déjà dans at."],
    day: ['string', 'AAAA-MM-JJ, seulement si le créneau change aussi de jour']
  }],
  ['unschedule_task', "Enlève l'heure d'une tâche : elle reste dans sa journée et dans son groupe, mais elle n'occupe plus de créneau. À utiliser quand un rendez-vous devient « un jour cette semaine », jamais pour annuler une tâche.", {
    id: ['number', '', true]
  }],
  ['day_schedule', "La journée vue comme un emploi du temps : les créneaux dans l'ordre de l'horloge, les trous entre eux, les chevauchements, puis ce qui n'a pas d'heure. À appeler quand l'utilisateur demande à quoi ressemble sa journée, quand il reste du temps, ou avant de poser un créneau pour savoir où le mettre.", {
    day: ['string', "AAAA-MM-JJ, aujourd'hui par défaut"],
    from: ['string', "borne de début de la journée, « 8h » par défaut"],
    to: ['string', "borne de fin de la journée, « 20h » par défaut"]
  }],
  ['next_slot', "Le prochain créneau et dans combien de temps il commence, à partir de l'heure qu'il est vraiment. À appeler quand l'utilisateur demande « c'est quoi la suite », « j'ai le temps de faire quoi », « il me reste combien de temps ».", {
    day: ['string', "AAAA-MM-JJ, aujourd'hui par défaut"]
  }]
]

/* ------------------------------------------------------------------ */
/* Execution                                                           */
/* ------------------------------------------------------------------ */

export const handlers = {
  /**
   * Setting a time, or moving it.
   *
   * The time is understood in natural language rather than asked in 'HH:MM'
   * format: the model copies what the user said, and it is the code that
   * normalizes it. Asking it to convert "8h du soir" into "20:00" itself is
   * exactly the operation it gets wrong one time out of five, and a wrong time
   * moves an appointment without anyone noticing.
   */
  schedule_task: ({ id, at, duration, day }, ctx) => {
    const targetId = num(id)
    const t = getTask(targetId)
    if (!t) return `Tâche #${id} introuvable`

    // The whole sentence is analyzed, not just the `at` field: the model often
    // copies "de 14h a 16h" in one block, the end time is then in the same string
    // and counts as duration.
    const parsed = analyserHoraire(at)
    const startTime = parsed.startAt || parseHeure(at)
    if (!startTime) {
      return `RIEN CHANGÉ. Je n'ai pas compris « ${at} » comme une heure. Redonne-la sous une forme simple : « 15h », « 15h30 », « midi », « de 14h a 16h ».`
    }
    const span = parseDuree(duration) ?? parsed.durationMin ?? null

    // The day first, the time next: `moveTask` recomputes a position and takes
    // the descendants along, and it does not know the time columns. Setting the
    // time before the move would also work, but the move log would tell the day
    // out of order.
    let jour = t.day
    const targetDay = day || (parsed.jour != null ? addDays(today(), parsed.jour) : null)
    const moved = targetDay && targetDay !== t.day
    if (moved) {
      moveTask(targetId, targetDay, { actor: 'agent', reason: 'créneau posé dans le chat' })
      jour = targetDay
    }

    const c = appliquerHoraire(targetId, { at: startTime, duration: span })
    if (!c) return `Tâche #${id} introuvable`
    if (!jour) {
      return `#${c.id} « ${c.content} » est notée à ${direHeure(startTime)}${span ? ` pour ${direDuree(span)}` : ''}, mais elle est encore dans le bac, sans jour. Donne-moi le jour pour qu'elle apparaisse dans la grille.`
    }
    const whenLabel = jour === today() ? "aujourd'hui" : `${dayOf(jour)} ${jour}`
    return `#${c.id} « ${c.content} » est calée ${whenLabel} de ${direHeure(c.startAt)} à ${direHeure(hhmm(c.fin))}${span ? '' : ` (durée non précisée, je compte ${DUREE_DEFAUT} minutes)`}${signalChevauchement(jour, c.id)}`
  },

  unschedule_task: ({ id }, ctx) => {
    const before = lireCreneau(num(id))
    if (!before) return `Tâche #${id} introuvable`
    if (!before.startAt) return `#${before.id} « ${before.content} » n'avait déjà pas d'heure, rien à enlever.`
    appliquerHoraire(num(id), { at: null, duration: null })
    return `#${before.id} « ${before.content} » n'a plus d'heure. Elle reste sur son jour et dans son groupe, elle n'occupe simplement plus de créneau.`
  },

  /**
   * The day as a timetable.
   *
   * The gaps matter as much as the slots: it is the real question of the user
   * when they ask about their day, "where can I fit this". We compute them here
   * rather than letting the model subtract hours, which it gets wrong almost
   * every time.
   */
  day_schedule: ({ day, from, to }) => {
    const d = day || today()
    const slots = creneauxDuJour(d)
    const live = slots
    const out = [`${dayOf(d)} ${d}`]

    if (!live.length) {
      out.push("Aucun créneau posé ce jour-là, la journée entière est libre.")
    } else {
      for (const c of trierJournee(live)) {
        const doneTag = c.checked ? ' [fait]' : ''
        out.push(`  ${range(c)} · #${c.id} ${c.content}${doneTag}`)
      }
      const pairs = chevauchements(live)
      if (pairs.length) {
        out.push(`Chevauchements (${pairs.length}), je ne bloque rien, c'est à toi de trancher :`)
        for (const [a, b] of pairs) out.push(`  « ${a.content} » ${range(a)} et « ${b.content} » ${range(b)}`)
      }
      const free = trous(live, {
        debut: parseHeure(from) || '08:00',
        fin: parseHeure(to) || '20:00'
      })
      out.push(free.length
        ? `Trous : ${free.map(g => `${direHeure(g.debut)}-${direHeure(g.fin)} (${direDuree(g.minutes)})`).join(', ')}`
        : 'Aucun trou utilisable entre les bornes de la journée.')
    }

    // What has no time never disappears from the answer: without this line, the
    // agent would believe the day empty when it carries eight tasks.
    const timeless = trierJournee(withoutTime(d))
    if (timeless.length) {
      out.push(`Sans heure (${timeless.length}) : ${timeless.map(t => `#${t.id} ${withoutHash(t.content)}`).join(', ')}`)
    }
    return out.join('\n')
  },

  next_slot: ({ day }) => {
    const d = day || today()
    const p = prochainCreneau(creneauxDuJour(d), { a: maintenant() })
    if (!p) {
      const pending = creneauxDuJour(d).filter(c => !c.checked).length
      return pending
        ? `Il est ${direHeure(maintenant())}, plus aucun créneau devant toi ${d === today() ? "aujourd'hui" : `le ${d}`}.`
        : `Il est ${direHeure(maintenant())}, aucun créneau posé ${d === today() ? "aujourd'hui" : `le ${d}`}.`
    }
    const c = p.creneau
    if (p.enCours) {
      return `Il est ${direHeure(maintenant())} : « ${c.content} » (#${c.id}) est EN COURS, ${range(c)}, il reste ${direDuree(p.resteMin)}.`
    }
    return `Il est ${direHeure(maintenant())} : le prochain créneau c'est « ${c.content} » (#${c.id}) à ${direHeure(c.startAt)}, ${inMinutes(p.dansMin)}.`
  }
}

/**
 * The lines of a day that have no time and that really count.
 *
 * We set aside the group titles and the lines that carry children: they are boxes,
 * not tasks, and listing them as "without time" would fill the answer with noise.
 */
function withoutTime (day) {
  return db.prepare(`
    SELECT id, content FROM tasks t
    WHERE t.day = ? AND t.start_at IS NULL AND t.checked = 0
      AND t.content <> '' AND TRIM(t.content) NOT LIKE '#%'
      AND NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parent_id = t.id)
    ORDER BY t.position ASC`).all(day)
}

/** Readable label displayed live in the chat while the tool runs. */
export const labels = {
  schedule_task: 'pose un créneau',
  unschedule_task: "enlève l'heure",
  day_schedule: "lit l'emploi du temps",
  next_slot: 'regarde la suite'
}

/** The tools that write: the interface refreshes only after those. */
export const writers = ['schedule_task', 'unschedule_task']
