import { db, now } from './db.js'
import { gcalActif, syncGcal } from './gcal.js'
import { publier } from './bus.js'

/**
 * The internal clock: the process's little scheduler, for what does not deserve
 * a system cron. The external cron stays the night trigger (it survives a
 * process crash); the clock only handles the Google mirror.
 */

let lastGcal = 0

/* Every fifteen minutes. An appointment booked on the phone must show up in
   the day without anyone doing anything, but Google has no notification to push
   at us: so we go and look. Fifteen minutes is the compromise we settled on,
   below that we query Google for nothing most of the time. */
const GCAL_PERIOD = 15 * 60_000

export function demarrerHorloge () {
  const tick = setInterval(async () => {
    if (gcalActif() && now() - lastGcal > GCAL_PERIOD) {
      lastGcal = now()
      try {
        const r = await syncGcal()
        // We only ask the screen to refresh if something actually changed: a
        // refresh every fifteen minutes for nothing would make the week blink
        // before the user's eyes.
        if (r.ok && (r.crees || r.majs || r.supprimes)) publier('refresh', { raison: 'gcal' })
      } catch (e) { console.error('gcal :', e.message) }
    }
  }, 60_000)
  tick.unref?.()
}