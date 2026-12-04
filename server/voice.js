/**
 * Dictation: an audio recording in, plain text out (`POST /api/vocal`).
 *
 * The transcription is done by Mistral's Voxtral, never on this machine: a
 * speech model has no place on a small server. Without `MISTRAL_API_KEY` the
 * feature is off and the microphone button is not shown (`voixActive`).
 *
 * Chrome records in WebM, which Voxtral does not read: ffmpeg only changes the
 * container (`-c:a copy`, the Opus stream is not re-encoded), which takes a few
 * milliseconds. Safari records in MP4, sent as is.
 */
import { execFile } from 'node:child_process'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const URL_VOXTRAL = process.env.PB_VOXTRAL_URL || 'https://api.mistral.ai/v1/audio/transcriptions'
const MODELE = process.env.PB_VOXTRAL_MODEL || 'voxtral-mini-latest'
export const PLAFOND_VOCAL = 30 * 1024 * 1024

export const voixActive = () => Boolean(process.env.MISTRAL_API_KEY)

function remballer (octets) {
  return new Promise((resolve, reject) => {
    mkdtemp(join(tmpdir(), 'pb-vocal-')).then(async dossier => {
      const source = join(dossier, 'vocal.webm')
      const sortie = join(dossier, 'vocal.ogg')
      try {
        await writeFile(source, octets)
        execFile('ffmpeg', ['-y', '-loglevel', 'error', '-i', source, '-vn', '-c:a', 'copy', sortie], { timeout: 60_000 }, async err => {
          try {
            if (err) return reject(new Error('le son n’a pas pu être lu'))
            resolve(await readFile(sortie))
          } finally { rm(dossier, { recursive: true, force: true }) }
        })
      } catch (e) { rm(dossier, { recursive: true, force: true }); reject(e) }
    }, reject)
  })
}

/** Buffer + MIME type of the recording -> the text that was said. */
export async function transcrire (octets, type = '') {
  if (!voixActive()) throw new Error('La dictée n’est pas configurée (MISTRAL_API_KEY).')
  let nom = type.includes('ogg') ? 'vocal.ogg' : 'vocal.m4a'
  if (type.includes('webm')) { octets = await remballer(octets); nom = 'vocal.ogg' }
  const form = new FormData()
  form.append('model', MODELE)
  form.append('language', 'fr')
  form.append('file', new Blob([octets]), nom)
  const res = await fetch(URL_VOXTRAL, {
    method: 'POST',
    headers: { authorization: `Bearer ${process.env.MISTRAL_API_KEY}`, 'user-agent': 'probo-brain/1.0' },
    body: form,
    signal: AbortSignal.timeout(120_000)
  })
  if (!res.ok) throw new Error(`Voxtral ${res.status}`)
  return String((await res.json()).text || '').trim()
}
