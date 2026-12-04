/**
 * Dictation: speak to the assistant instead of typing.
 *
 * Taken from AutoResto's chat, where it has been used for months: a short
 * rising tone, a waveform that follows the voice, then three ways out of it:
 * drop the recording, keep the text in the field to fix it, or send it as is.
 * The audio goes to the server, which has it transcribed by Voxtral (Mistral)
 * and returns plain text: nothing is transcribed in the browser, and no model
 * runs on the server.
 *
 * No framework: the same file serves Probo Brain (React) and the pages built
 * from the UI kit (plain JS). The caller draws the buttons; this module only
 * drives the microphone, the sound and the waveform.
 *
 *   const d = await dicter({ canvas, transcrire: blob => fetch(...) })
 *   ... later, on a button:  const { issue, texte } = await d.finir('envoyer')
 *
 * `issue` is 'supprimer', 'garder' or 'envoyer'. `texte` is empty for
 * 'supprimer'. A refused microphone or an unsupported browser throws an Error
 * whose message can be shown to the user as is.
 */

let audio = null

/** Two short notes: rising when the microphone opens, falling when it closes. */
function son (monte) {
  if (!audio) return
  const t = audio.currentTime
  ;[[monte ? 523 : 784, 0], [monte ? 784 : 523, 0.09]].forEach(([f, d]) => {
    const o = audio.createOscillator()
    const g = audio.createGain()
    o.type = 'sine'
    o.frequency.value = f
    g.gain.setValueAtTime(0, t + d)
    g.gain.linearRampToValueAtTime(0.16, t + d + 0.015)
    g.gain.exponentialRampToValueAtTime(0.001, t + d + 0.14)
    o.connect(g).connect(audio.destination)
    o.start(t + d)
    o.stop(t + d + 0.16)
  })
}

export const dicteePossible = () => !!(navigator.mediaDevices && window.MediaRecorder)

/**
 * Opens the microphone and starts recording. Returns the controller once the
 * user has granted access.
 */
export async function dicter ({ canvas, transcrire }) {
  if (!dicteePossible()) throw new Error('Ce navigateur ne permet pas la dictée.')
  audio = audio || new (window.AudioContext || window.webkitAudioContext)()
  audio.resume()
  let flux
  try { flux = await navigator.mediaDevices.getUserMedia({ audio: true }) } catch {
    throw new Error('Le micro est bloqué. Autorise-le dans les réglages du navigateur.')
  }
  son(true)
  const analyseur = audio.createAnalyser()
  analyseur.fftSize = 1024
  const source = audio.createMediaStreamSource(flux)
  source.connect(analyseur)
  const morceaux = []
  const enregistreur = new MediaRecorder(flux)
  enregistreur.ondataavailable = ev => morceaux.push(ev.data)

  // The waveform: one bar per slice of time, scrolling from the right, in the
  // accent colour of the page.
  let niveaux = []
  let dessin = null
  const dessiner = () => {
    const c = canvas
    if (c && c.isConnected) {
      const x = c.getContext('2d')
      const r = devicePixelRatio || 1
      if (c.width !== c.clientWidth * r) { c.width = c.clientWidth * r; c.height = c.clientHeight * r }
      const donnees = new Uint8Array(analyseur.fftSize)
      analyseur.getByteTimeDomainData(donnees)
      let somme = 0
      for (const v of donnees) somme += ((v - 128) / 128) ** 2
      const niveau = Math.min(1, Math.sqrt(somme / donnees.length) * 4.5)
      const pas = 5 * r
      const n = Math.floor(c.width / pas)
      niveaux.push(niveau)
      if (niveaux.length > n) niveaux = niveaux.slice(-n)
      x.clearRect(0, 0, c.width, c.height)
      x.fillStyle = getComputedStyle(c).getPropertyValue('--acc').trim() || '#68a4f0'
      niveaux.forEach((v, i) => {
        const h = Math.max(2 * r, v * c.height)
        x.fillRect(c.width - (niveaux.length - i) * pas, (c.height - h) / 2, 3 * r, h)
      })
    }
    dessin = requestAnimationFrame(dessiner)
  }

  const couper = () => {
    cancelAnimationFrame(dessin)
    flux.getTracks().forEach(p => p.stop())
    source.disconnect()
  }

  enregistreur.start()
  dessiner()

  return {
    /** The canvas may be mounted after the recording starts (React): set it here. */
    set canvas (c) { canvas = c },
    finir (issue) {
      return new Promise((resolve, reject) => {
        if (enregistreur.state !== 'recording') return resolve({ issue: 'supprimer', texte: '' })
        son(false)
        enregistreur.onstop = async () => {
          couper()
          if (issue === 'supprimer') return resolve({ issue, texte: '' })
          const type = enregistreur.mimeType || 'audio/webm'
          try {
            const texte = String(await transcrire(new Blob(morceaux, { type }), type) || '').trim()
            if (!texte) return reject(new Error("Aucune parole n'a été entendue. Réessaie."))
            resolve({ issue, texte })
          } catch (e) {
            reject(new Error(e?.message || "La dictée n'a pas pu être transcrite. Réessaie."))
          }
        }
        enregistreur.stop()
      })
    }
  }
}
