/**
 * The vault database: data/coffre.db, separate from todo.db.
 *
 * Separate so that nothing that reads the agenda's database (agenda MCP, KB, night
 * scripts) can fall on it through an over-broad query.
 *
 * Two floors, never mixed:
 * - `elements`: the user's secrets. The server only sees ciphertext from them
 *   (AES-GCM under the vault key, which only lives in the browser, unlocked by the
 *   passkey). No column in clear, not even the name.
 * - `partages`: what the user has entrusted to the agents. Encrypted with the server
 *   master key (crypto.js), since the agents must use them without the user.
 */
import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const COFFRE_DB = process.env.COFFRE_DB || resolve(here, '../../data/coffre.db')
mkdirSync(dirname(COFFRE_DB), { recursive: true })

export const cdb = new Database(COFFRE_DB)
cdb.pragma('journal_mode = WAL')
cdb.pragma('foreign_keys = ON')

cdb.exec(`
CREATE TABLE IF NOT EXISTS reglages (
  cle    TEXT PRIMARY KEY,
  valeur TEXT NOT NULL
);

-- The user's passkeys. The input of the PRF extension is ONE shared value
-- (setting sel_prf, not secret): each passkey derives a different output from
-- it, and only the passkey can compute it.
CREATE TABLE IF NOT EXISTS passkeys (
  id          TEXT PRIMARY KEY,          -- credential id, base64url
  cle_pub     BLOB NOT NULL,
  compteur    INTEGER NOT NULL DEFAULT 0,
  transports  TEXT NOT NULL DEFAULT '[]',
  nom         TEXT NOT NULL DEFAULT '',
  cree_le     INTEGER NOT NULL,
  vu_le       INTEGER
);

-- La cle du coffre, enveloppee. Une ligne par facon de l'ouvrir : une passkey
-- (cle tiree du PRF), la cle de secours, un appareil sans PRF.
-- type : passkey | secours | appareil ; ref : id de passkey ou d'appareil.
-- part : pour un appareil, la moitie gardee par le serveur (rendue apres passkey).
CREATE TABLE IF NOT EXISTS enveloppes (
  type     TEXT NOT NULL,
  ref      TEXT NOT NULL,
  sel      TEXT NOT NULL,
  iv       TEXT NOT NULL,
  ct       TEXT NOT NULL,
  part     TEXT,
  cree_le  INTEGER NOT NULL,
  PRIMARY KEY (type, ref)
);

CREATE TABLE IF NOT EXISTS elements (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  iv        TEXT NOT NULL,
  ct        TEXT NOT NULL,
  cree_le   INTEGER NOT NULL,
  modifie_le INTEGER NOT NULL
);

-- Ce qui est confie aux agents. slug : le nom par lequel un agent le designe.
-- mode : libre (sans demander) | accord (passkey a chaque acces).
-- hotes : JSON, les domaines vers lesquels coffre_http peut l'envoyer.
-- champs : JSON chiffre par la cle maitre ({identifiant, mdp, ...}).
CREATE TABLE IF NOT EXISTS partages (
  slug       TEXT PRIMARY KEY,
  element_id INTEGER REFERENCES elements(id) ON DELETE CASCADE,
  titre      TEXT NOT NULL DEFAULT '',
  mode       TEXT NOT NULL DEFAULT 'accord',
  hotes      TEXT NOT NULL DEFAULT '[]',
  noms_champs TEXT NOT NULL DEFAULT '[]',
  champs     TEXT NOT NULL,
  modifie_le INTEGER NOT NULL
);

-- Demandes d'acces des agents et accords en cours.
-- etat : attente | accorde | refuse | expire
CREATE TABLE IF NOT EXISTS demandes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  slug       TEXT NOT NULL,
  client     TEXT NOT NULL,
  raison     TEXT NOT NULL DEFAULT '',
  minutes    INTEGER NOT NULL DEFAULT 15,
  etat       TEXT NOT NULL DEFAULT 'attente',
  cree_le    INTEGER NOT NULL,
  decide_le  INTEGER,
  expire_le  INTEGER
);
CREATE INDEX IF NOT EXISTS demandes_slug ON demandes(slug, client, etat);

-- Un appareil qui demande a rejoindre le coffre (un PC sans la passkey du
-- telephone). pub : sa cle publique ECDH ; le telephone y chiffre la cle du
-- coffre apres une touche de passkey (enveloppe). secret : empreinte du jeton que
-- seul l'appareil demandeur connait. etat : attente | approuve | refuse | fini
CREATE TABLE IF NOT EXISTS ajouts (
  id         TEXT PRIMARY KEY,
  nom        TEXT NOT NULL,
  pub        TEXT NOT NULL,
  code       TEXT NOT NULL,
  secret     TEXT NOT NULL,
  etat       TEXT NOT NULL DEFAULT 'attente',
  enveloppe  TEXT,
  cree_le    INTEGER NOT NULL
);

-- Qui a utilise quoi. Jamais de valeur ici.
CREATE TABLE IF NOT EXISTS journal (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  ts       INTEGER NOT NULL,
  client   TEXT NOT NULL,
  slug     TEXT,
  geste    TEXT NOT NULL,
  detail   TEXT NOT NULL DEFAULT '',
  ok       INTEGER NOT NULL DEFAULT 1
);
`)

export const reglage = {
  lire: key => cdb.prepare('SELECT valeur FROM reglages WHERE cle = ?').get(key)?.valeur ?? null,
  ecrire: (key, valeur) => cdb.prepare(
    'INSERT INTO reglages (cle, valeur) VALUES (?, ?) ON CONFLICT(cle) DO UPDATE SET valeur = excluded.valeur'
  ).run(key, String(valeur))
}

export function noter (client, slug, action, detail = '', ok = true) {
  cdb.prepare('INSERT INTO journal (ts, client, slug, geste, detail, ok) VALUES (?, ?, ?, ?, ?, ?)')
    .run(Date.now(), client, slug || null, action, String(detail).slice(0, 500), ok ? 1 : 0)
}
