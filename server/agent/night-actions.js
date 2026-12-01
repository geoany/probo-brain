import { db, today, logJournal } from '../db.js'

/**
 * The whole night: it tidies, and that is all.
 *
 * TIDY UP (review.js): deterministic, free.
 *
 * No automatic gesture, no opinion: the night decides nothing beyond the tidy-up.
 */
export async function nuitComplete ({ day = null, dryRun = false, force = false } = {}) {
  const { runReview, dayToReview } = await import('./review.js')

  // The 01h UTC cron and a manual trigger can cross on the same day: without this
  // guard, each POST replayed the night. The journal is the only reliable trace,
  // same pattern as lastReviewDay in review.js. We only match the closing entry
  // "Nuit du ...": a night interrupted before its closing must be relaunchable.
  // The date is read from created_at (local day), not from the text: the day tidied
  // is the previous one before noon, not the one of the trigger.
  const jour = today()
  if (!force) {
    const last = db.prepare(`SELECT created_at FROM journal
                                 WHERE kind = 'nuit' AND summary LIKE 'Nuit du %'
                                 ORDER BY id DESC LIMIT 1`).get()
    if (last && today(new Date(last.created_at)) === jour) return { deja: true, jour }
  }

  const out = { erreurs: [] }
  try { out.plan = runReview({ day: day || dayToReview(), dryRun }) } catch (e) { out.erreurs.push(`rangement : ${e.message}`) }
  if (!dryRun) {
    logJournal('nuit', `Nuit du ${out.plan?.day || today()}.`,
      JSON.stringify({ erreurs: out.erreurs }))
  }
  return out
}
