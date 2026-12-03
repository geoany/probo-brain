import { db, today, addDays, logJournal } from '../db.js'
import {
  listDay, moveTask, getTask, aDuTravailRestant
} from '../tasks.js'
import { createConversation, listConversations } from './conversations.js'
import { jourDeSemaine } from './prompt.js'

/**
 * The end-of-day review.
 *
 * At the end of the day, we go over everything that is not ticked and send it to
 * tomorrow.
 *
 * Only two things stay behind: a fully ticked group stays on its day (it is the
 * title of the work done), and calendar appointments never move (moveTask guard).
 * Optional lines go back to "À définir".
 *
 * The night also catches up on EVERY earlier day, not only the reviewed one.
 * Reviewing a single day left anything it skipped stranded in the past for good,
 * since the next night looks at another day. Nothing unchecked stays behind.
 * (A former exception, leaving alone what the user had placed by hand in the last
 * 40 hours, stranded tasks exactly that way and was removed on 1 December 2026.)
 *
 * No model call here: tidying must be predictable and free. The model steps in
 * only if it is asked to comment on the review.
 */

/** The earlier days that still hold unchecked work, oldest first, whatever their age. */
function strandedDays (day) {
  return db.prepare(`SELECT DISTINCT day FROM tasks
                     WHERE day IS NOT NULL AND day < ? AND checked = 0 AND checkbox = 1
                       AND (source IS NULL OR source <> 'gcal')
                     ORDER BY day`).all(day).map(r => r.day)
}

export function planReview ({ day = today(), to = null } = {}) {
  const tomorrow = to || addDays(day, 1)
  const plan = {
    day,
    fait: [],
    reporte: [],
    traine: [],
    laisse: [],
    respecte: [],
    optionnelles: []
  }
  for (const d of [...strandedDays(day), day]) planDay(plan, d, d === day, tomorrow)
  plan.summary = summarize(plan)
  return plan
}

/** Sorts one day's lines into the plan; `reviewed` is the day under review
    (the others are caught up: their ticked lines are not reported again). */
function planDay (plan, day, reviewed, tomorrow) {
  const tasks = listDay(day)

  // An optional line ("if I have the time") not ticked is never carried over to
  // tomorrow: it goes into A definir, at any depth. Those sleeping under a ticked
  // line are finished with it. A calendar appointment does not move (moveTask
  // guard), so we do not count it.
  const byId = new Map(tasks.map(t => [t.id, t]))
  const underChecked = t => {
    for (let p = byId.get(t.parentId), n = 0; p && n < 50; p = byId.get(p.parentId), n++) if (p.checked) return true
    return false
  }
  const goToInbox = new Set()
  for (const t of tasks) {
    if (!t.optional || t.checked || t.source === 'gcal' || underChecked(t)) continue
    plan.optionnelles.push({ id: t.id, content: t.content, from: day })
    goToInbox.add(t.id)
  }

  for (const t of tasks) {
    if (t.parentId) continue // subtasks follow their parent
    if (goToInbox.has(t.id)) continue // already among the optional ones
    if (t.checked) { if (reviewed) plan.fait.push({ id: t.id, content: t.content }); continue }


    // A fully ticked group stays on its day: it serves as the title of the work
    // done, and pushing it back would only move an empty shell. It does not count
    // as a finished task, so it does not enter the report.
    if (!aDuTravailRestant(t.id)) { if (reviewed) plan.laisse.push({ id: t.id, content: t.content }); continue }
    // A calendar appointment never moves: moveTask would refuse it anyway.
    if (t.source === 'gcal') continue

    plan.reporte.push({ id: t.id, content: t.content, to: tomorrow, from: day })
    if (t.moveCount >= 3) plan.traine.push({ id: t.id, content: t.content, reports: t.moveCount })
  }
}

export function applyReview (plan, { dryRun = false } = {}) {
  if (dryRun) return plan
  // The optional ones first: taken out of their group, they do not leave with it.
  for (const o of plan.optionnelles || []) moveTask(o.id, null, { actor: 'auto', reason: 'optionnelle non faite' })
  for (const m of plan.reporte) moveTask(m.id, m.to, { auto: true, reason: 'revue' })
  // No journal line here: runReview writes the one line, with its thread. Both
  // wrote one until 3 December 2026, and every night showed up twice in list_reviews.
  return plan
}

/**
 * Runs the review and drops its report into a dedicated thread, so that the
 * history of previous evenings can be found instead of seeing it go by once.
 */
export function runReview ({ day = today(), dryRun = false } = {}) {
  const plan = applyReview(planReview({ day }), { dryRun })
  if (dryRun) return plan

  const threadTitle = `Revue du ${day}`
  const existing = listConversations(80).find(c => c.kind === 'revue' && c.title === threadTitle)
  const conv = existing || createConversation({ title: threadTitle, kind: 'revue' })
  logJournal('revue', plan.summary, JSON.stringify({ ...plan, conversationId: conv.id }))
  plan.conversationId = conv.id
  return plan
}

/* A group title is written "# Deep work" in the agenda: the hash has nothing to
   do in a report sentence. */
const clean = s => String(s || '').replace(/^\s*#+\s*/, '')

/* Beyond a few names, an enumeration no longer reads: we cut and say how many
   remain. A thirty-line report is no longer read at all. */
function enumerate (items, max = 6) {
  const v = items.map(s => String(s || '').trim()).filter(Boolean)
  if (v.length <= max) return v.join(', ')
  return `${v.slice(0, max).join(', ')} et ${v.length - max} autres`
}

function whenText (iso, day) {
  if (!iso) return 'récemment'
  if (iso === day) return "aujourd'hui"
  if (iso === addDays(day, -1)) return 'hier'
  return `le ${iso}`
}

/**
 * The report.
 *
 * It is not a log of the database, it is what an actor says about its night: what
 * it did, and why when there is a why (the user's gesture respected). It fits in
 * about ten lines, otherwise it is no longer read, and what is not read corrects
 * nothing.
 */
function summarize (plan) {
  const l = []
  l.push(`Revue du ${plan.day} (${jourDeSemaine(plan.day)}).`)

  l.push(plan.fait.length
    ? `Tu as coché : ${enumerate(plan.fait.map(f => clean(f.content)))}.`
    : "Rien de coché aujourd'hui.")

  if (plan.reporte.length) {
    l.push(`J'ai repoussé à demain (${plan.reporte[0].to}) : ${enumerate(plan.reporte.map(r => clean(r.content)))}.`)
  }
  const caughtUp = plan.reporte.filter(r => r.from && r.from !== plan.day)
  if (caughtUp.length) {
    l.push(`Dont ${caughtUp.length === 1 ? '1 ligne restée' : `${caughtUp.length} lignes restées`} sur un jour d'avant : ${enumerate(caughtUp.map(r => `${clean(r.content)} (${r.from})`))}.`)
  }

  const opt = plan.optionnelles || []
  if (opt.length === 1) {
    l.push(`1 optionnelle rentre dans À définir : ${clean(opt[0].content)}.`)
  } else if (opt.length > 1) {
    l.push(`${opt.length} optionnelles rentrent dans À définir : ${enumerate(opt.map(o => clean(o.content)))}.`)
  }

  const res = plan.respecte || []
  if (res.length === 1) {
    l.push(`Je ne touche pas à "${clean(res[0].content)}", tu l'as remise là toi-même ${whenText(res[0].quand, plan.day)}.`)
  } else if (res.length > 1) {
    l.push(`Je ne touche pas à ${res.length} lignes que tu as replacées toi-même : ${enumerate(res.map(r => clean(r.content)))}.`)
  }


  if (plan.traine.length) {
    l.push(`Ça traîne depuis longtemps : ${enumerate(plan.traine.map(t => `${clean(t.content)} (${t.reports} reports)`))}. À garder ou à jeter, mais pas à promener indéfiniment.`)
  }
  return l.join('\n')
}

/** Last review recorded, so as not to run it twice the same evening. */
export function lastReviewDay () {
  const r = db.prepare("SELECT summary, created_at FROM journal WHERE kind = 'revue' ORDER BY id DESC LIMIT 1").get()
  if (!r) return null
  const m = r.summary.match(/Revue du (\d{4}-\d{2}-\d{2})/)
  return m ? m[1] : null
}

/**
 * The history of the reviews, with enough detail to understand and to undo. We
 * only keep those that really moved something: a blank review teaches nothing and
 * would clutter the list.
 */
export function listReviews (limit = 30) {
  return db.prepare("SELECT id, summary, detail, created_at FROM journal WHERE kind = 'revue' ORDER BY id DESC LIMIT ?")
    .all(limit)
    .map(r => {
      let plan = {}
      try { plan = JSON.parse(r.detail) } catch {}
      const movedCount = (plan.reporte?.length || 0) + (plan.optionnelles?.length || 0)
      return {
        id: r.id,
        day: plan.day,
        createdAt: r.created_at,
        summary: r.summary,
        moved: movedCount,
        fait: plan.fait || [],
        reporte: plan.reporte || [],
        optionnelles: plan.optionnelles || [],
        traine: plan.traine || [],
        respecte: plan.respecte || [],
        undone: !!plan.undone
      }
    })
    // A review that moved nothing teaches nothing: it would clutter the list
    // without anything being doable with it.
    .filter(r => r.moved > 0)
}

/**
 * Undoes a review: every moved task returns to its original day.
 * Indispensable, because a review launched by mistake empties the current day,
 * and finding by hand what was where is unbearable.
 */
export function undoReview (journalId) {
  const row = db.prepare("SELECT detail FROM journal WHERE id = ? AND kind = 'revue'").get(journalId)
  if (!row) return { ok: false, error: 'revue introuvable' }
  let plan
  try { plan = JSON.parse(row.detail) } catch { return { ok: false, error: 'revue illisible' } }
  if (plan.undone) return { ok: false, error: 'revue deja annulee' }

  const rendus = []
  for (const m of (plan.reporte || [])) {
    const t = getTask(m.id)
    if (!t) continue
    moveTask(m.id, m.from || plan.day)
    // The carry-over is erased: this task never really dragged an extra day.
    db.prepare('UPDATE tasks SET moved_from = NULL, move_count = CASE WHEN move_count > 0 THEN move_count - 1 ELSE 0 END WHERE id = ?')
      .run(m.id)
    rendus.push(m.content)
  }
  // The optional ones that went into A definir also return to their day.
  for (const o of (plan.optionnelles || [])) {
    if (!getTask(o.id)) continue
    moveTask(o.id, o.from || plan.day)
    rendus.push(o.content)
  }
  db.prepare('UPDATE journal SET detail = ? WHERE id = ?')
    .run(JSON.stringify({ ...plan, undone: true }), journalId)
  logJournal('revue-annulee', `Revue du ${plan.day} annulée, ${rendus.length} tâche(s) rendue(s) à leur jour.`)
  return { ok: true, day: plan.day, rendus }
}

/**
 * The day that must be reviewed when nobody specifies it.
 * Before noon, we review the previous day: the review runs in the early morning
 * so as not to empty the current day while the user is still working in the
 * evening.
 */
export function dayToReview (now = new Date()) {
  return now.getHours() < 12 ? addDays(today(), -1) : today()
}
