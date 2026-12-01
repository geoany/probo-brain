import { today, addDays, weekStart, db } from '../db.js'
import {
  listDay, listWeek, listInbox, getTask, createTask, updateTask, deleteTask,
  moveTask, reorderTask, numberTasks,
  stalest, dayGroups, usualGroups, resolveGroup,
  restoreTrash, listTrash, verifierArbre
} from '../tasks.js'
import { listReviews, undoReview, runReview } from './review.js'
import { renameConversation } from './conversations.js'
import { annuler as annulerGeste, avecGeste } from '../history.js'
import { analyserHoraire, appliquerHoraire, direHeure, signalChevauchement } from '../schedule.js'
/*
 * The tools of the parallel workstreams live in their own files and graft
 * themselves here. The model sees a single list; this file stays readable
 * without having to re-read four hundred lines of CRUD to find a tool, and
 * several agents could write at the same time without stepping on each other.
 */
import * as agenda from './tools-agenda.js'
import * as kb from './tools-kb.js'

const GRAFTS = [agenda, kb]

/**
 * The agent's tools, in OpenAI's function-calling format (what OpenCode Go
 * understands). They hit directly the same SQLite database as the application:
 * what the agent does is visible in the interface at once.
 *
 * Each tool returns short and readable TEXT, not raw JSON: the model re-reads its
 * own output on the next turn, a clear sentence costs it fewer tokens and reads
 * better than a structure.
 */

const fmt = tasks => tasks.length
  ? tasks.map(t => `${'  '.repeat(t.depth || 0)}[${t.checked ? 'x' : ' '}] #${t.id} ${t.content}${t.note ? ` // ${t.note}` : ''}${t.optional ? ' (optionnelle)' : ''}${t.movedFrom ? ` (reporté de ${t.movedFrom})` : ''}`).join('\n')
  : '(rien)'

const withoutHash = s => String(s || '').replace(/^\s*#+\s*/, '')

const formatStamp = ms => {
  const d = new Date(ms)
  return `${today(d)} à ${String(d.getHours()).padStart(2, '0')}h${String(d.getMinutes()).padStart(2, '0')}`
}

const RACCOURCIS = `Raccourcis de l'éditeur de l'agenda :
- Entrée : nouvelle ligne au même niveau
- Ctrl+Entrée : mettre ou enlever la case à cocher de la ligne
- Ctrl+Maj+Entrée : nouvelle ligne juste en dessous
- Maj+Entrée : écrire la note sous la ligne
- Tab / Maj+Tab : indenter / désindenter la ligne, ou toutes les lignes sélectionnées
- Ctrl+Haut / Ctrl+Bas : monter / descendre d'un cran parmi ses sœurs, ou toutes les lignes sélectionnées ; au bord du groupe, une sous-tâche en sort
- Maj+Haut / Maj+Bas : étendre la sélection à la ligne d'au-dessus / d'en-dessous
- Ctrl+Maj+C : mettre ou enlever la case à cocher
- Ctrl+Maj+X : numéroter les lignes sélectionnées dans l'ordre
- Ctrl+B / Ctrl+I : gras / italique (markdown, rendu directement)
- Ctrl+\` : code inline sur la ligne
- Ctrl+Maj+H : mettre ou enlever le titre (les dièses du markdown)
- Ctrl+Maj+Retour arrière : supprimer la ligne
- Ctrl+K : choisir le jour de la ligne (calendrier, ou « À définir »)
- Ctrl+Maj+K : choisir l'heure de la ligne
- Alt+O : mettre ou enlever « optionnelle » (« si j'ai le temps ») sur la ligne ou les lignes sélectionnées : case en pointillé, texte grisé, jamais comptée, et la nuit elle rentre dans À définir au lieu d'être reportée
- Ctrl+C / Ctrl+X : copier / couper les lignes sélectionnées (leur texte part aussi
  dans le presse-papiers du système, une tâche par ligne)
- Ctrl+V : coller le lot dans le jour affiché, ou sous la dernière ligne sélectionnée
- Ctrl+Z : annuler le dernier geste (de l'utilisateur ou de l'assistant) ; Ctrl+Y ou Ctrl+Maj+Z : rétablir
- j / k : jour suivant / jour précédent (hors frappe)
- Retour arrière sur une ligne vide : supprime la ligne

À la souris comme au doigt : le petit rectangle à gauche de chaque ligne est une poignée.
On l'attrape et on porte la ligne où l'on veut. Lâcher sur la moitié haute d'une autre
ligne insère au-dessus, sur la moitié basse en dessous, et au-delà du milieu du texte
la range en sous-tâche. En vue journée, une barre des sept jours apparaît en bas pendant
le déplacement : lâcher dessus envoie la tâche à ce jour-là. Un simple appui sur la
poignée, sans bouger, sélectionne la ligne ; lâcher une ligne sur elle-même ne la bouge pas.
Au téléphone, quand on écrit dans une ligne, une barre de boutons en bas reprend ces
raccourcis : désindenter, indenter, monter, descendre, cocher, note, heure, jour,
optionnelle, supprimer, annuler, rétablir.`

/* ------------------------------------------------------------------ */
/* Declarations sent to the model                                      */
/* ------------------------------------------------------------------ */

const defs = [
  ['current_date', "La date d'aujourd'hui, de demain, et le jour de la semaine.", {}],
  ['list_day', "Liste les tâches d'un jour. Sans argument, aujourd'hui.", {
    day: ['string', 'AAAA-MM-JJ']
  }],
  ['list_week', 'Liste toute la semaine contenant ce jour.', { day: ['string', 'AAAA-MM-JJ'] }],
  ['list_inbox', "Liste les tâches sans date (le bac où l'on jette ce qui n'a pas de jour).", {}],
  ['search_tasks', 'Cherche des tâches par mot, tous jours confondus. Sert à retrouver un identifiant.', {
    query: ['string', 'mot ou morceau de phrase', true]
  }],
  ['stale_tasks', 'Les tâches les plus souvent reportées, celles qui traînent.', { limit: ['number', ''] }],

  ['add_task', "Ajoute une tâche DANS UN GROUPE. group est le nom du groupe où elle doit vivre (« deep work », « courses »…) : c'est le paramètre important, une tâche posée hors d'un groupe est mal rangée. Sans day, elle part dans le bac. ", {
    content: ['string', 'texte de la tâche', true],
    group: ['string', 'nom du groupe où la ranger', true],
    day: ['string', 'AAAA-MM-JJ'],
    parentId: ['number', 'identifiant précis du parent, à la place de group si tu le connais'],
    note: ['string', 'note sous la ligne'],
    optional: ['boolean', "vrai pour une tâche « si j'ai le temps » : elle n'est jamais reportée à demain, la nuit elle rentre dans À définir"],
    at: ['string', "l'heure du créneau, telle qu'elle est dite : « 15h », « 15h30 », « midi », « de 14h à 16h ». À remplir dès que l'utilisateur annonce un moment précis."],
    duration: ['string', "combien de temps ça prend : « une heure », « 45 min », « 1h30 »"]
  }],
  ['update_task', "Modifie le texte, la note, ou coche/décoche une tâche. Peut aussi la rendre optionnelle (« si j'ai le temps ») ou lui retirer ce statut.", {
    id: ['number', '', true], content: ['string', ''], note: ['string', ''], checked: ['boolean', ''],
    optional: ['boolean', "vrai : tâche « si j'ai le temps », jamais reportée, la nuit elle rentre dans À définir ; faux : tâche normale"]
  }],
  ['move_task', "Déplace une tâche vers un autre jour, ses sous-tâches suivent. day vide = renvoyer dans le bac.", {
    id: ['number', '', true], day: ['string', 'AAAA-MM-JJ, ou vide pour le bac']
  }],
  ['reorder_task', "Range une tâche dans un groupe (group, par son nom) ou sous un parent précis (parentId), et/ou juste après une autre (afterId).", {
    id: ['number', '', true],
    group: ['string', 'nom du groupe où la ranger, il est créé s\'il manque ce jour-là'],
    parentId: ['number', 'nouveau parent, 0 pour la remonter à la racine'],
    afterId: ['number', 'la placer juste après cette tâche']
  }],
  ['number_tasks', 'Numérote des tâches dans l ordre donné : 1. 2. 3. Une numérotation existante est remplacée.', {
    ids: ['array', 'identifiants dans l ordre voulu', true], start: ['number', 'premier numéro, 1 par défaut']
  }],
  ['delete_task', "Supprime une tâche. Si elle porte des sous-tâches que tu n'as pas créées toi-même à l'instant, l'outil refuse et te les liste : vide-la d'abord, ou déplace ce qu'il y a dedans. Rien n'est jamais perdu, une suppression part en corbeille et se répare avec undo_last.", {
    id: ['number', '', true],
    force: ['boolean', "supprimer quand même avec tout ce qu'il y a dedans, uniquement si l'utilisateur l'a confirmé"]
  }],
  ['add_many', "Ajoute PLUSIEURS tâches d'un coup dans le même groupe, en un seul appel. C'est l'outil à utiliser dès que l'utilisateur en dicte plusieurs à la suite : une seule action, aucune oubliée en route, et le groupe est créé tout seul s'il n'existe pas encore ce jour-là. N'enchaîne jamais cinq add_task quand celui-ci fait le travail.", {
    tasks: ['taches', "les tâches, une par entrée, dans l'ordre : un texte, ou un objet {content, optional} quand une tâche est « si j'ai le temps »", true],
    group: ['string', 'nom du groupe qui les accueille toutes, créé au besoin', true],
    day: ['string', 'AAAA-MM-JJ, sinon elles partent dans le bac']
  }],
  ['reorganize', "RÉORGANISER en un seul geste : à utiliser dès que l'utilisateur demande de revoir plusieurs jours, de tout redistribuer, de remettre sa semaine d'aplomb. Tu décris TOUT le plan en une fois dans `ops` et l'outil l'applique d'un bloc : soit tout passe, soit rien ne bouge. N'enchaîne JAMAIS quinze move_task pour faire ça, tu en oublies la moitié en route et l'agenda finit à moitié rangé. Le lot entier s'annule ensuite d'un seul undo_last.", {
    ops: ['ops', 'la liste des opérations, dans l ordre. Chaque entrée est un objet : {"op":"add","content":"...","day":"AAAA-MM-JJ","group":"..."} pour créer, {"op":"move","id":12,"day":"AAAA-MM-JJ","group":"..."} pour déplacer ou ranger (group seul range sans changer de jour), {"op":"rename","id":12,"content":"..."} pour réécrire, {"op":"check","id":12} pour cocher, {"op":"delete","id":12} pour supprimer (part en corbeille)', true],
    why: ['string', 'en une phrase, ce que cette réorganisation vise']
  }],
  ['undo_last', "Annule le dernier geste groupé : les tâches retournent à leur jour et à leur boîte d'avant, ce qui avait été supprimé ressort de la corbeille, ce qui venait d'être créé repart. C'est la réponse à « annule », « remets comme c'était », « t'as fait n'importe quoi ».", {}],
  ['list_trash', "Ce qui a été supprimé récemment et qu'on peut encore récupérer, avec combien de lignes sont parties à chaque fois.", {
    limit: ['number', 'combien d entrées, 10 par défaut']
  }],
  ['restore_task', "Ressort de la corbeille une suppression précise, avec toutes ses sous-tâches et leurs identifiants d'origine.", {
    id: ['number', "le numéro donné par list_trash", true]
  }],
  ['why_moved', "Pourquoi cette tâche est là où elle est : les cinq derniers déplacements, qui les a faits (la nuit, l'utilisateur, toi) et pourquoi.", {
    id: ['number', '', true]
  }],
  ['end_day', "Clôture une journée : tout ce qui n'est pas coché part au lendemain. Les tâches cochées restent sur leur jour, elles ne suivent pas. À appeler dès qu'il dit « passe tout à demain », « je ne ferai rien aujourd'hui », « clôture ma journée ».", {
    day: ['string', "le jour à clôturer, AAAA-MM-JJ, aujourd'hui par défaut"],
    dryRun: ['boolean', 'annoncer sans rien déplacer']
  }],
  ['list_reviews', 'Les rangements de nuit récents, avec ce que chacun a déplacé et son numéro.', {
    limit: ['number', 'combien de rangements, 5 par défaut']
  }],
  ['undo_review', "Annule un rangement de nuit : chaque tâche retourne à son jour d'origine. Sans numéro, annule le dernier rangement qui a déplacé quelque chose.", {
    id: ['number', 'le numéro du rangement, celui donné par list_reviews']
  }],
  ['keyboard_help', "La liste des raccourcis clavier de l'application. À appeler dès que l'utilisateur demande comment faire quelque chose au clavier.", {}],
  ['rename_thread', 'Renomme la discussion en cours pour qu on la retrouve.', { title: ['string', '', true] }],
]

/*
 * `ops` describes an array of heterogeneous objects: a reorganization mixes
 * creations, moves and rewrites. We declare it deliberately open
 * (additionalProperties) rather than as a strict union: an open model respects a
 * union poorly and would lose a whole turn getting its call refused, whereas the
 * handler itself knows how to ignore what it does not understand.
 */
const JS_TYPE = {
  array: { type: 'array', items: { type: 'string' } },
  taches: {
    type: 'array',
    items: {
      anyOf: [
        { type: 'string' },
        { type: 'object', properties: { content: { type: 'string' }, optional: { type: 'boolean' } }, required: ['content'] }
      ]
    }
  },
  ops: {
    type: 'array',
    items: {
      type: 'object',
      additionalProperties: true,
      properties: {
        op: { type: 'string', enum: ['add', 'move', 'rename', 'check', 'delete'] },
        id: { type: 'number' },
        content: { type: 'string' },
        day: { type: 'string' },
        group: { type: 'string' },
        note: { type: 'string' }
      },
      required: ['op']
    }
  }
}

// The declarations grafted before the schemas are computed: `toolSchemas` is frozen
// at module evaluation, a later graft would be invisible to the model.
for (const g of GRAFTS) defs.push(...(g.defs || []))

export const toolSchemas = defs.map(([name, description, props]) => ({
  type: 'function',
  function: {
    name,
    description,
    parameters: {
      type: 'object',
      properties: Object.fromEntries(Object.entries(props).map(([k, [t, d]]) => [
        k, { ...(JS_TYPE[t] || { type: t }), ...(d ? { description: d } : {}) }
      ])),
      required: Object.entries(props).filter(([, v]) => v[2]).map(([k]) => k)
    }
  }
}))

/* ------------------------------------------------------------------ */
/* Execution                                                           */
/* ------------------------------------------------------------------ */

const num = v => (v === '' || v == null ? null : Number(v))

const handlers = {
  current_date: () => {
    const d = today()
    const names = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi']
    const [y, m, dd] = d.split('-').map(Number)
    return `aujourd'hui ${d} (${names[new Date(y, m - 1, dd).getDay()]}), demain ${addDays(d, 1)}`
  },
  list_day: ({ day }) => `${day || today()}\n${fmt(listDay(day || today()))}`,
  list_week: ({ day }) => Object.entries(listWeek(weekStart(day || today())))
    .map(([d, ts]) => `## ${d}\n${fmt(ts)}`).join('\n\n'),
  list_inbox: () => fmt(listInbox()),
  search_tasks: ({ query }) => {
    const rows = db.prepare("SELECT id, content, day, checked, optional FROM tasks WHERE content LIKE ? ORDER BY day DESC LIMIT 25")
      .all(`%${String(query || '')}%`)
    return rows.length
      ? rows.map(r => `#${r.id} ${r.content} (${r.day || 'bac'})${r.optional ? ' (optionnelle)' : ''}${r.checked ? ' [fait]' : ''}`).join('\n')
      : `Rien qui contienne "${query}"`
  },
  stale_tasks: ({ limit }) => stalest(num(limit) || 5)
    .map(s => `#${s.id} ${s.content}, ${s.move_count} report(s), actuellement le ${s.day}`).join('\n') || '(aucune)',

  /**
   * The tidy-up is imposed here, not hoped for from the model.
   *
   * Without a group, the task landed at the root of the day and the day became a
   * flat list. We therefore refuse the bare addition as long as a possible group
   * remains, by returning the list of the day's groups: the model re-reads this
   * answer and calls the tool again with the right name. The escape hatch
   * group="racine" exists for cases where no group really fits, otherwise a
   * legitimate addition might never go through.
   */
  add_task: ({ content, day, group, parentId, note, optional, at, duration }, ctx) => {
    const onDay = day || null
    let parent = num(parentId)
    const groupName = String(group || '').trim()
    const freeform = /^(racine|aucun|rien|none|null)$/i.test(groupName)

    if (!parent && onDay && !freeform) {
      if (groupName) parent = resolveGroup(onDay, groupName)
      else {
        // A still-empty day has no group: we then offer those of the previous days,
        // otherwise nothing would prevent the day from starting flat again.
        const available = dayGroups(onDay)
        const names = (available.length ? available : usualGroups({ from: onDay }))
          .map(g => `"${g.content.replace(/^#+\s*/, '')}"`)
        if (names.length) {
          return `RIEN AJOUTÉ. Il manque le groupe. Groupes ${available.length ? `du ${onDay}` : 'habituels'} : ${names.join(', ')}. Rappelle add_task avec group = celui qui convient, un nouveau nom de groupe si aucun ne convient, ou group="racine" si cette tâche ne va vraiment dans aucun groupe.`
        }
      }
    }

    // All the tasks born in the same turn carry the same session mark: a sentence
    // dictated while walking sometimes produces nine at once, which counts as nine
    // wins when it is often one burst. The mark blocks nothing, it just makes the
    // volley recognizable later.
    const t = createTask({ content, day: onDay, parentId: parent, note: note || '', optional: !!optional, sessionId: ctx?.sessionId || null })
    const underParent = t.parentId ? ` sous "${getTask(t.parentId)?.content.replace(/^#+\s*/, '')}"` : ''
    // The time is set in the same turn as the addition. In two separate calls, it is
    // one more turn per appointment, and one omission out of three.
    let timeTag = ''
    if (at) {
      const parsed = analyserHoraire(at)
      if (parsed.startAt) {
        appliquerHoraire(t.id, { at: parsed.startAt, duration: duration ?? parsed.durationMin })
        timeTag = ` à ${direHeure(parsed.startAt)}`
      }
    }
    return `Ajouté #${t.id} "${t.content}"${t.optional ? ' (optionnelle)' : ''}${underParent}${t.day ? ` le ${t.day}` : ' dans le bac'}${timeTag}${timeTag ? signalChevauchement(t.day, t.id) : ''}`
  },
  update_task: ({ id, ...patch }, ctx) => {
    const clean = {}
    for (const k of ['content', 'note', 'checked', 'optional']) if (patch[k] !== undefined) clean[k] = patch[k]
    const t = updateTask(num(id), clean)
    return t ? `Mise à jour #${t.id} "${t.content}"${t.checked ? ' (cochée)' : ''}${t.optional ? ' (optionnelle)' : ''}` : `Tâche #${id} introuvable`
  },
  move_task: ({ id, day }) => {
    // actor 'agent' and not 'user': the gesture really comes from them, but it
    // went through speech. The journal must be able to tell WHO moved the line,
    // otherwise "why is it there" always answers the same thing.
    // The day of BEFORE is read before the move: that is the one the Google sync
    // will restore, and announcing it afterwards would give the new date, hence a
    // message that contradicts itself.
    const originalDay = getTask(num(id))?.day
    const t = moveTask(num(id), day || null, { actor: 'agent', reason: 'demandé dans le chat' })
    if (!t) return `Tâche #${id} introuvable`
    // A Google Calendar appointment lets itself be moved when the user asks for it,
    // but the sync will put it back within the quarter hour: this must be SAID,
    // otherwise the agent announces a success that will be undone before its eyes
    // and loses credibility on the only subject it deals with.
    if (t.source === 'gcal') {
      return `#${t.id} "${t.content}" déplacée vers ${t.day || 'le bac'}, MAIS c'est un rendez-vous du calendrier Google : ` +
        `la synchronisation le remettra au ${originalDay} dans les quinze minutes. Pour le changer vraiment, il faut le déplacer dans Google Agenda.`
    }
    return `#${t.id} "${t.content}" déplacée vers ${t.day || 'le bac'}`
  },
  reorder_task: ({ id, group, parentId, afterId }, ctx) => {
    const cur = getTask(num(id))
    if (!cur) return `Tâche #${id} introuvable`
    let p = parentId === undefined ? undefined : (Number(parentId) === 0 ? null : num(parentId))
    // The group name wins: that is what the agent handles best, and it creates the
    // box if it is still missing that day.
    if (p === undefined && group) p = resolveGroup(cur.day, String(group))
    const t = reorderTask(num(id), {
      parentId: p === undefined ? cur.parentId ?? null : p,
      afterId: num(afterId),
      actor: 'agent',
      reason: 'rangé depuis le chat'
    })
    const groupName = t?.parentId ? getTask(t.parentId)?.content.replace(/^#+\s*/, '') : null
    return t ? `#${t.id} "${t.content}" rangée${groupName ? ` sous "${groupName}"` : ' à la racine'}` : `Tâche #${id} introuvable`
  },
  number_tasks: ({ ids, start }, ctx) => {
    const idList = (Array.isArray(ids) ? ids : String(ids || '').split(/[,\s]+/)).map(Number).filter(Boolean)
    const before = idList.map(i => { const t = getTask(i); return t ? { id: t.id, champs: { content: t.content }, libelle: t.content } : null }).filter(Boolean)
    const out = numberTasks(idList, { start: num(start) || 1 })
    return out.length ? `Numérotées : ${out.map(t => t.content).join(' | ')}` : 'Aucune tâche à numéroter'
  },
  /**
   * The missing guardrail, and it cost fourteen tasks.
   *
   * The agent had moved lines without detaching their parent, the Thursday group
   * therefore looked empty, it deleted it, and the cascade took away everything that
   * lived elsewhere but still belonged to it. The original cause is fixed in
   * moveTask, but we no longer let a model decide alone to empty a box it did not
   * fill: what it did not create in THIS turn, it does not delete without the user
   * saying yes.
   */
  delete_task: ({ id, force }, ctx) => {
    const t = getTask(num(id))
    if (!t) return `Tâche #${id} introuvable`
    // A calendar appointment is deleted like the rest: the dropped key is kept, it
    // does not come back, and Google is never touched (the link is read-only). The
    // refusal that lived here dated from before this mechanism.
    if (t.source === 'gcal') {
      const n = deleteTask(num(id), { actor: 'agent', reason: 'jetée depuis le chat', batchId: ctx?.sessionId || null })
      return `Supprimé « ${withoutHash(t.content)} »${n > 1 ? ` et les ${n - 1} autre(s) jour(s) du même événement` : ''}. ` +
        `Ça ne reviendra pas aux prochaines synchronisations, et ton Google Agenda n'a pas été touché. « annule » suffit à tout rendre.`
    }
    const children = db.prepare('SELECT id, content, session_id FROM tasks WHERE parent_id = ?').all(num(id))
    const notMine = children.filter(k => !ctx?.sessionId || k.session_id !== ctx.sessionId)
    if (notMine.length && !force) {
      const listItems = notMine.slice(0, 8).map(k => `#${k.id} ${withoutHash(k.content)}`).join(', ')
      return `RIEN SUPPRIMÉ. « ${withoutHash(t.content)} » porte ${notMine.length} ligne(s) que je n'ai pas créées à l'instant : ${listItems}${notMine.length > 8 ? '…' : ''}. Les supprimer emporterait tout ça. Déplace-les ailleurs d'abord, ou demande à l'utilisateur s'il veut vraiment tout jeter et rappelle delete_task avec force = true.`
    }
    const n = deleteTask(num(id), { actor: 'agent', reason: 'supprimée depuis le chat', batchId: ctx?.sessionId || null })
    return `Supprimé #${id} "${withoutHash(t.content)}"${n > 1 ? ` et les ${n - 1} ligne(s) en dessous` : ''}. C'est en corbeille, « annule » suffit à tout rendre.`
  },

  /**
   * A dictated volley is placed in ONE call.
   *
   * The user often dictates six things in a row. In six add_task, the agent forgot
   * half of them on the way ("you didn't finish writing everything I wanted"), and
   * each call started again from a state that had already changed. Here everything
   * lands in one block, in a group created as needed: it is also what they asked
   * for by saying a group title should appear by itself when they give several
   * things.
   */
  add_many: ({ tasks, group, day }, ctx) => {
    // An entry is a text, or an object {content, optional}.
    const listItems = (Array.isArray(tasks) ? tasks : String(tasks || '').split('\n'))
      .map(s => (s && typeof s === 'object')
        ? { content: String(s.content || '').trim(), optional: !!s.optional }
        : { content: String(s || '').trim(), optional: false })
      .filter(s => s.content)
    if (!listItems.length) return 'RIEN AJOUTÉ. La liste est vide.'
    const onDay = day || null
    const groupName = String(group || '').trim()
    const freeform = /^(racine|aucun|rien|none|null)$/i.test(groupName)

    const parent = onDay && !freeform && groupName ? resolveGroup(onDay, groupName) : null
    const created = []
    const tx = db.transaction(() => {
      for (const c of listItems) {
        created.push(createTask({ content: c.content, day: onDay, parentId: parent, optional: c.optional, sessionId: ctx?.sessionId || null }))
      }
    })
    tx()
    const detail = parent ? ` sous "${withoutHash(getTask(parent)?.content || groupName)}"` : ''
    // The session acknowledgement: six lines or more at once is a mental dump, not a
    // plan (the session_id is already set). We say it at the very moment, so that
    // the user knows the volley will be re-read in a few days instead of counting
    // as a plan.
    const aside = created.length >= 6
      ? `\n\nÇa fait ${created.length} d'un coup : je note que c'est une décharge, pas un plan. On regardera ce qui en reste dans quelques jours.`
      : ''
    return `${created.length} tâche(s) ajoutées${detail}${onDay ? ` le ${onDay}` : ' dans le bac'} : ${created.map(t => `#${t.id} ${t.content}${t.optional ? ' (optionnelle)' : ''}`).join(' | ')}${aside}`
  },

  /**
   * Reorganize in one block, or not at all.
   *
   * A week reorganization left in fifteen independent tool calls. At the ninth, the
   * agent was reasoning on an agenda that no longer existed: it created duplicates,
   * forgot some, and there was no way to undo the whole. Everything goes here in a
   * single SQLite transaction, and the whole batch carries the same batch_id: one
   * undo_last undoes it entirely.
   *
   * The operations are a FLAT list, deliberately. A nested schema (days, then
   * groups, then tasks) reads better for a human, but an open model produces it
   * badly, and a structural error loses a whole turn.
   */
  reorganize: ({ ops, why }, ctx) => {
    const listItems = Array.isArray(ops) ? ops : []
    if (!listItems.length) return "RIEN FAIT. Décris les opérations dans `ops`, une par ligne à changer."

    /*
     * We check the WHOLE plan before applying a single line of it.
     *
     * Without this pass, a `rename` whose content arrived as an object quietly wrote
     * "[object Object]" into the task: the transaction did not fail, so nothing
     * protected. A half-sensible plan must be refused entirely and returned to the
     * model, not executed halfway.
     */
    const IS_TEXT = v => v === undefined || v === null || typeof v === 'string' || typeof v === 'number'
    const WITH_ID = new Set(['move', 'rename', 'check', 'delete'])
    const problems = []
    listItems.forEach((o, i) => {
      const op = String(o?.op || '').toLowerCase()
      const where = `opération ${i + 1}`
      if (!['add', 'move', 'rename', 'check', 'delete'].includes(op)) { problems.push(`${where} : « ${o?.op} » n'existe pas, utilise add, move, rename, check ou delete`); return }
      if (WITH_ID.has(op) && !Number.isFinite(Number(o?.id))) { problems.push(`${where} (${op}) : il manque l'identifiant de la tâche`); return }
      for (const k of ['content', 'day', 'group', 'note']) {
        if (!IS_TEXT(o?.[k])) problems.push(`${where} (${op}) : ${k} doit être du texte, pas ${typeof o[k]}`)
      }
      if ((op === 'add' || op === 'rename') && !String(o?.content ?? '').trim()) problems.push(`${where} (${op}) : le texte de la tâche est vide`)
      if (o?.day && !/^\d{4}-\d{2}-\d{2}$/.test(String(o.day))) problems.push(`${where} : « ${o.day} » n'est pas une date AAAA-MM-JJ`)
    })
    if (problems.length) {
      return `RIEN CHANGÉ, le plan a été refusé en entier avant d'être appliqué :\n${problems.join('\n')}\nL'agenda est exactement comme avant. Corrige ces points et rappelle reorganize avec le plan complet.`
    }

    const batch = ctx?.sessionId || `r${Date.now()}`
    const activity = []
    const skipped = []

    const tx = db.transaction(() => {
      for (const o of listItems) {
        const op = String(o?.op || '').toLowerCase()
        const id = num(o?.id)
        if (op === 'add') {
          const onDay = o.day || null
          const parent = onDay && o.group && !/^(racine|aucun)$/i.test(o.group) ? resolveGroup(onDay, String(o.group)) : null
          const t = createTask({ content: String(o.content || '').trim(), day: onDay, parentId: parent, note: o.note || '', sessionId: batch })
          activity.push(`+ #${t.id} ${t.content}${onDay ? ` le ${onDay}` : ' au bac'}`)
          continue
        }
        const cur = id ? getTask(id) : null
        if (!cur) { skipped.push(`#${o?.id} introuvable (${op})`); continue }
        if (op === 'move') {
          const onDay = o.day === undefined ? cur.day : (o.day || null)
          let t = cur
          if ((onDay ?? null) !== (cur.day ?? null)) {
            t = moveTask(id, onDay, { actor: 'agent', reason: why || 'réorganisation', batchId: batch })
          }
          if (o.group) {
            const p = /^(racine|aucun)$/i.test(o.group) ? null : resolveGroup(onDay, String(o.group))
            t = reorderTask(id, { parentId: p, day: onDay, actor: 'agent', reason: why || 'réorganisation', batchId: batch }) || t
          }
          activity.push(`→ #${id} ${withoutHash(cur.content)} ${onDay ? `le ${onDay}` : 'au bac'}${o.group ? ` dans « ${o.group} »` : ''}`)
          continue
        }
        if (op === 'rename') {
          updateTask(id, { content: String(o.content || '').trim(), ...(o.note !== undefined ? { note: o.note } : {}) })
          activity.push(`✎ #${id} ${o.content}`)
          continue
        }
        if (op === 'check') {
          updateTask(id, { checked: true })
          activity.push(`✓ #${id} ${withoutHash(cur.content)}`); continue
        }
        if (op === 'delete') {
          const n = deleteTask(id, { actor: 'agent', reason: why || 'réorganisation', batchId: batch })
          activity.push(`− #${id} ${withoutHash(cur.content)}${n > 1 ? ` (+${n - 1} en dessous)` : ''}`)
          continue
        }
        skipped.push(`opération inconnue « ${op} » sur #${o?.id}`)
      }
      // The invariant is checked INSIDE the transaction: a reorganization that leaves
      // a child attached to another day is exactly the state that lost fourteen tasks,
      // it must not be able to be validated.
      verifierArbre({ reparer: true })
    })

    try { tx() } catch (e) {
      return `RIEN CHANGÉ, tout a été annulé : ${e.message}. L'agenda est exactement comme avant, rien n'est à moitié fait. Corrige ton plan et rappelle reorganize.`
    }
    const souci = skipped.length ? `\nPas fait : ${skipped.join(' ; ')}.` : ''
    return `${activity.length} opération(s) appliquées d'un bloc${why ? ` (${why})` : ''} :\n${activity.join('\n')}${souci}\nUn seul « annule » remet tout comme avant.`
  },

  /**
   * "Undo", "put it back the way it was", "you did anything".
   *
   * Goes through the shared history (server/history.js): the agent's previous turn
   * is undone entirely, exactly like a Ctrl+Z on the screen, and redone with
   * Ctrl+Y. Never the current turn, otherwise "undo" would undo the very sentence
   * that asks for it.
   */
  undo_last: (_a, ctx) => {
    const r = annulerGeste({ auteur: 'agent', sauf: ctx?.sessionId ? `agent:${ctx.sessionId}` : null })
    if (!r.ok) return "Je n'ai aucun geste récent à annuler."
    const jours = r.jours.length ? ` Jours touchés : ${r.jours.join(', ')}.` : ''
    return `C'est annulé : ${r.geste.label || 'mon dernier tour'}.${jours} Ctrl+Y sur l'écran le refait si besoin.`
  },

  list_trash: ({ limit }) => {
    const l = listTrash({ limit: Math.min(30, num(limit) || 10) })
    if (!l.length) return 'La corbeille est vide, rien n\'a été supprimé récemment.'
    return l.map(r => `#${r.id} · ${withoutHash(r.root_content)} · ${r.count} ligne(s) · ${formatStamp(r.created_at)} · par ${r.actor}${r.reason ? ` (${r.reason})` : ''}`).join('\n')
  },
  restore_task: ({ id }, ctx) => {
    const out = restoreTrash(num(id))
    if (!out.ok) return `Impossible : ${out.error}`
    return `${out.count} ligne(s) rendues : ${out.rendues.map(r => `#${r.id} ${withoutHash(r.content)}`).join(', ')}`
  },

  /* The memory of the move, not only its result. Without this journal, a task that
     jumped from Tuesday to Saturday had no explanation to offer. */
  why_moved: ({ id }) => {
    const t = getTask(num(id))
    const rows = db.prepare('SELECT * FROM moves WHERE task_id = ? ORDER BY id DESC LIMIT 5').all(num(id))
    if (!rows.length) return t ? `#${t.id} "${t.content}" n'a jamais bougé depuis sa création.` : `Tâche #${id} introuvable`
    const WHO = { auto: 'la revue de nuit', user: "l'utilisateur", agent: 'moi' }
    const lines = rows.map(m => {
      const moveText = (m.from_day || 'le bac') === (m.to_day || 'le bac')
        ? `l'a rangée dans « ${m.group_key || 'la racine'} »`
        : `l'a envoyée du ${m.from_day || 'bac'} au ${m.to_day || 'bac'}`
      const whyText = m.reason ? `, motif : ${m.reason}` : ''
      return `- ${formatStamp(m.created_at)}, ${WHO[m.actor] || m.actor} ${moveText}${whyText}.`
    })
    return `#${id} "${t ? t.content : rows[0].content}", ses ${rows.length} derniers déplacements :\n${lines.join('\n')}`
  },
  /* Same engine as the night review, triggered by voice. It is the answer to
     "move everything to tomorrow": one call tidies the whole day, where the agent
     chained ten move_task and forgot half of them. */
  end_day: ({ day, dryRun }) => {
    const plan = runReview({ day: day || today(), dryRun: !!dryRun })
    const movedCount = plan.reporte.length + (plan.optionnelles?.length || 0)
    if (!movedCount) return `${plan.day} : rien à reporter, tout est coché ou vide.`
    return `${plan.summary}\nLes ${plan.fait.length} tâche(s) cochée(s) restent sur le ${plan.day}.`
  },
  /* The night tidy-up no longer has a screen: here it becomes verifiable and
     undoable again, simply by asking the assistant. */
  list_reviews: ({ limit }) => {
    const l = listReviews(Math.min(20, num(limit) || 5))
    if (!l.length) return 'Aucun rangement de nuit pour le moment.'
    return l.map(r => {
      const detail = r.reporte.map(x => `${x.content} → ${x.to}`).join(', ')
      return `#${r.id} · nuit du ${r.day} · ${r.moved} déplacée(s)${r.undone ? ' · DÉJÀ ANNULÉE' : ''} : ${detail}`
    }).join('\n')
  },
  undo_review: ({ id }) => {
    let targetId = num(id)
    if (!targetId) {
      // Without a number, we undo the last tidy-up still undoable: that is what
      // "undo tonight's tidy-up" means.
      const latest = listReviews(10).find(r => !r.undone)
      if (!latest) return 'Aucun rangement à annuler.'
      targetId = latest.id
    }
    const r = undoReview(targetId)
    if (!r.ok) return `Impossible : ${r.error}`
    return `Rangement du ${r.day} annulé, ${r.rendus.length} tâche(s) rendue(s) à leur jour : ${r.rendus.join(', ')}`
  },
  keyboard_help: () => RACCOURCIS,
  rename_thread: ({ title }, ctx) => {
    if (!ctx?.conversationId) return 'Pas de discussion en cours'
    renameConversation(ctx.conversationId, String(title).slice(0, 60))
    return `Discussion renommée : ${title}`
  },

}

/** Readable label displayed live in the chat while the tool runs. */
const LABELS = {
  current_date: 'regarde la date', list_day: 'lit la journée', list_week: 'lit la semaine',
  list_inbox: 'ouvre le bac', search_tasks: 'cherche', stale_tasks: 'regarde ce qui traîne',
  add_task: 'ajoute une tâche', update_task: 'modifie une tâche', move_task: 'déplace une tâche',
  reorder_task: 'range une tâche', number_tasks: 'numérote', delete_task: 'supprime une tâche',
  add_many: 'pose la liste', reorganize: 'réorganise en un bloc', undo_last: 'annule le dernier geste',
  list_trash: 'ouvre la corbeille', restore_task: 'récupère ce qui a été supprimé',
  end_day: 'clôture la journée',
  keyboard_help: 'consulte les raccourcis', rename_thread: 'renomme la discussion',
  list_reviews: 'relit les rangements de nuit', undo_review: 'annule un rangement de nuit',
  why_moved: 'retrace le déplacement'
}
export const labelFor = name => LABELS[name] || name

/** The tools that write: the interface refreshes only after those. */
const WRITERS = new Set(['add_task', 'update_task', 'move_task', 'reorder_task', 'number_tasks',
  'delete_task',
  'undo_review', 'end_day',
  'add_many', 'reorganize', 'undo_last', 'restore_task'])
export const isWriter = name => WRITERS.has(name)

/* The handlers, the labels and the tools that write graft themselves HERE and not
   higher up: `handlers`, `LABELS` and `WRITERS` are `const`, hence in the temporary
   dead zone until their declaration has been evaluated. */
for (const g of GRAFTS) {
  Object.assign(handlers, g.handlers || {})
  Object.assign(LABELS, g.labels || {})
  for (const w of g.writers || []) WRITERS.add(w)
}

export async function runTool (name, args, ctx = {}) {
  const fn = handlers[name]
  if (!fn) return { ok: false, text: `Outil inconnu : ${name}` }
  // The model returned unreadable arguments (see `parseArgs` in llm.js). We SAY so,
  // with the start of the text received: without that, the tool ran without
  // arguments and returned an error that did not talk about the real problem, and
  // the model was looking for a missing identifier instead of a brace.
  if (args && args.__argumentsIllisibles !== undefined) {
    return { ok: false, text: `Arguments illisibles pour ${name} : je n'ai pas pu lire le JSON reçu (« ${args.__argumentsIllisibles} »). Rappelle l'outil avec des arguments JSON valides.` }
  }
  try {
    // Everything an agent turn writes forms ONE gesture of the history: a single
    // Ctrl+Z on the screen (or undo_last) undoes the whole turn.
    const geste = ctx?.sessionId && WRITERS.has(name)
      ? { id: `agent:${ctx.sessionId}`, label: `l'assistant : ${labelFor(name)}`, auteur: 'agent' }
      : {}
    const text = String((await avecGeste(geste, () => fn(args || {}, ctx))) ?? '')
    // The handlers signal their refusals with TEXT ("RIEN AJOUTÉ", "RIEN CHANGÉ",
    // "Tâche #x introuvable") and not by throwing: without this translation, a
    // refusal counted as a success. Consequence measured on the database: out of 422
    // steps, none had the `error` status, the chat's green flow lied, the anti-loop
    // guard never triggered, and a refusal reloaded the screen like a write. We
    // therefore translate the explicit refusals to `ok: false`, keeping the text for
    // the model.
    if (/^RIEN\b/.test(text)) return { ok: false, text }
    return { ok: true, text }
  } catch (e) {
    // The error goes back to the model rather than breaking the turn: it can fix its
    // call (wrong identifier, badly formed date) on the next turn.
    return { ok: false, text: `Échec de ${name} : ${e.message}` }
  }
}

export { RACCOURCIS }
