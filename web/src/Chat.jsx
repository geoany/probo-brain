import { useEffect, useRef, useState } from 'react'
import { api, sAbonner } from './api.js'
import { renderBloc } from './markdown.js'
import { IconSend, IconPlus, IconChat, IconClose, IconMicro, IconTrash, IconCheck2 } from './Icons.jsx'
import { dicter, dicteePossible } from './dictee.js'
import { Elephant } from './Brand.jsx'
import { reponse } from './fx.js'

/**
 * The agent's chat.
 *
 * Two things distinguish it from a plain message box:
 *
 *  1. One sees what it does while it does it. The server pushes one step
 *     per tool (which tool, on what, in how long) and they appear
 *     as it goes. An action on the agenda is no longer a black box.
 *  2. Several threads. One topic per thread, one switches from one to the other without the
 *     context of one polluting the other.
 *  3. **One can leave.** Sending puts the message in a server-side queue and
 *     hands control back; the turn runs over there, not in this page. Locking one's
 *     phone right after speaking no longer cuts anything, the answer is in
 *     the database on return. This screen only WATCHES work happening
 *     elsewhere: live through the event stream if it is open, by rereading
 *     the thread if it comes back afterwards.
 */
export default function Chat ({ state, reload, full, onClose }) {
  const [convs, setConvs] = useState(state.conversations || [])
  const [convId, setConvId] = useState(state.conversationId)
  const [msgs, setMsgs] = useState(state.messages || [])
  const [text, setText] = useState('')
  const [pending, setPending] = useState(false)
  const [queued, setQueued] = useState(0) // messages waiting their turn, server side
  const counter = useRef(0)
  const lastSent = useRef('')           // what was just written, to recognise one's own turn
  const [live, setLive] = useState([])      // steps of the message in progress
  const [picker, setPicker] = useState(false)
  const [err, setErr] = useState('')
  const box = useRef(null)
  const zone = useRef(null)
  // Dictation (dictee.js): the controller while the microphone is open, and
  // whether the recording is being transcribed.
  const [dictee, setDictee] = useState(null)
  const [transcrit, setTranscrit] = useState(false)
  const onde = useRef(null)

  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight }, [msgs, live, pending, queued])

  /**
   * Getting back in agreement with the server: the thread's messages, and where
   * the agent is on them.
   *
   * This is the counterpart of detached work. While this screen was
   * closed, a turn may have started, finished, or still be on its way; the truth
   * is server side. We read it again on arriving in a thread and on coming back to the
   * foreground, and we then find the steps already done instead of a blank.
   */
  const resync = async id => {
    if (!id) return
    try {
      const [c, turnState] = await Promise.all([api.conversation(id), api.chatEtat(id)])
      setMsgs(c.messages)
      setLive(turnState.steps || [])
      setPending(!!turnState.enCours)
      setQueued(turnState.file?.length || 0)
    } catch {}
  }

  useEffect(() => { resync(convId) }, [convId])

  useEffect(() => {
    const onReturn = () => { if (!document.hidden) resync(convId) }
    document.addEventListener('visibilitychange', onReturn)
    window.addEventListener('focus', onReturn)
    return () => {
      document.removeEventListener('visibilitychange', onReturn)
      window.removeEventListener('focus', onReturn)
    }
  }, [convId])

  /**
   * The live feed. The turn no longer travels in the send response: its steps
   * arrive through the application's shared event stream, and we only keep
   * what concerns the thread being watched.
   *
   * A `start` coming from elsewhere (the other device, another tab) triggers a
   * reread: without it one would see the answer arrive without the question.
   */
  useEffect(() => {
    return sAbonner((type, data) => {
      if (type !== 'chat' || data.conversationId !== convId) return
      const ev = data.ev || {}
      if (ev.type === 'start') {
        setPending(true)
        setLive([])
        setQueued(n => Math.max(0, n - 1))
        if (ev.message && ev.message !== lastSent.current) resync(convId)
        return
      }
      if (ev.type === 'file') { setQueued(Math.max(0, (data.ev.taille || 1) - (pending ? 1 : 0))); return }
      if (ev.type === 'step') {
        setLive(s => {
          const i = s.findIndex(x => x.id === ev.id)
          if (i < 0) return [...s, ev]
          const copy = s.slice(); copy[i] = ev; return copy
        })
        return
      }
      if (ev.type === 'done') {
        setMsgs(x => [...x, { id: `a-${Date.now()}`, role: 'assistant', content: ev.content, steps: ev.steps, fresh: true }])
        setLive([])
        setPending(false)
        api.conversations().then(setConvs).catch(() => {})
        if (ev.wrote) reload()
        return
      }
      if (ev.type === 'error') {
        setMsgs(x => [...x, { id: `e-${Date.now()}`, role: 'assistant', content: `Erreur : ${ev.message}` }])
        setLive([])
        setPending(false)
        return
      }
      if (ev.type === 'libre') { setPending(false); setQueued(0) }
    })
  }, [convId, pending])

  /**
   * The input area grows with the text, up to a limit, then scrolls
   * in its own frame. It is reset to `auto` before measuring: without that its
   * height never comes back down when erasing, `scrollHeight` staying stuck
   * on the largest content it has ever held.
   */
  useEffect(() => {
    const el = zone.current
    if (!el) return
    el.style.height = 'auto'
    const maxHeight = Math.max(96, Math.round(window.innerHeight * 0.32))
    el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`
    el.style.overflowY = el.scrollHeight > maxHeight ? 'auto' : 'hidden'
  }, [text])

  /* Switching threads only moves the cursor: it is `resync`, on
     the `convId` change, that fetches the messages and the turn state.
     A single reading path, hence a single place to get it wrong. */
  const switchTo = id => {
    setPicker(false)
    if (id === convId) return
    setMsgs([])
    setLive([])
    setPending(false)
    setQueued(0)
    setConvId(id)
  }

  const newThread = async () => {
    const c = await api.newConversation()
    setConvs(await api.conversations())
    setMsgs([])
    setLive([])
    setPending(false)
    setQueued(0)
    setConvId(c.id)
    setPicker(false)
  }

  const removeThread = async (e, id) => {
    e.stopPropagation()
    await api.delConversation(id)
    const rest = await api.conversations()
    setConvs(rest)
    if (id === convId) {
      const next = rest[0]
      if (next) switchTo(next.id)
      else newThread()
    }
  }

  /**
   * Send, then leave if one wants.
   *
   * The message is displayed at once and leaves for the server queue, which
   * will process it whether one stays or not. Two consequences:
   *
   *  - one can speak while it works: the second message waits its
   *    turn OVER THERE, one turn at a time and in order, each answer seeing what
   *    the previous one did;
   *  - one can close the application right away: the turn goes on, the answer is
   *    written into the thread, and one finds it on returning.
   *
   * The field is never disabled, it is precisely the moment when one wants
   * to add a sentence.
   */
  /**
   * Dictation, as in AutoResto: the microphone opens with a short tone, the
   * waveform follows the voice, then one of three ways out. Drop it, keep the
   * text in the field to fix it, or send it right away.
   */
  const ouvrirMicro = async () => {
    if (dictee) return
    setErr('')
    try {
      const d = await dicter({ canvas: onde.current, transcrire: api.vocal })
      setDictee(d)
    } catch (e) { setErr(e.message) }
  }
  useEffect(() => { if (dictee) dictee.canvas = onde.current }, [dictee])

  const finirDictee = async issue => {
    if (!dictee || transcrit) return
    if (issue !== 'supprimer') setTranscrit(true)
    try {
      const { texte } = await dictee.finir(issue)
      if (issue === 'envoyer') send(texte)
      else if (issue === 'garder') {
        setText(t => [t.trim(), texte].filter(Boolean).join(' '))
        setTimeout(() => zone.current?.focus(), 0)
      }
    } catch (e) { setErr(e.message) }
    setTranscrit(false)
    setDictee(null)
  }

  const send = async dit => {
    const m = (typeof dit === 'string' ? dit : text).trim()
    if (!m) return
    if (typeof dit !== 'string') setText('')
    setMsgs(x => [...x, { id: `u-${++counter.current}`, role: 'user', content: m }])
    lastSent.current = m
    // Optimistic: if a turn is already running, this one waits behind. The
    // server will confirm the count through its `file` event.
    if (pending) setQueued(n => n + 1)
    try {
      const r = await api.chat(m, { conversationId: convId })
      // A new thread only has an id after this first send: the server
      // answers with the one it chose, otherwise the turn's events would be
      // filtered on `undefined` and nothing would show.
      if (r?.conversationId && r.conversationId !== convId) setConvId(r.conversationId)
      setPending(true)
    } catch (e) {
      setMsgs(x => [...x, { id: `e-${Date.now()}`, role: 'assistant', content: `Erreur : ${e.message}` }])
      setQueued(0)
    }
  }

  const threadTitle = convs.find(c => c.id === convId)?.title || 'Discussion'

  return (
    <div className={`chat${full ? ' full' : ''}`}>
      <div className="chead">
        <span className="av"><Elephant size={18} /></span>
        <button className="cthread" onClick={() => setPicker(p => !p)} title="Changer de discussion">
          {threadTitle}<span className="caret" aria-hidden="true"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="m7 10 5 5 5-5" /></svg></span>
        </button>
        <button className="btn ico sm nu" onClick={newThread} title="Nouvelle discussion"><IconPlus size={14} /></button>
        {onClose ? <button className="btn ico sm nu" onClick={onClose} title="Masquer"><IconClose size={14} /></button> : null}

        {picker && (
          <div className="threads">
            {convs.length === 0 ? <div className="tempty">aucune discussion</div> : null}
            {convs.map(c => (
              <button key={c.id} className={`thread${c.id === convId ? ' on' : ''}`} onClick={() => switchTo(c.id)}>
                <span className="ti"><IconChat size={13} /></span>
                <span className="tt">{c.title}</span>
                <span className="tn">{c.message_count}</span>
                <span className="tx" onClick={e => removeThread(e, c.id)} title="Archiver"><IconClose size={13} /></span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="msgs" ref={box}>
        {msgs.length === 0 && !pending
          ? <div className="chint">Dis-lui ce que tu as à faire, il le range au bon jour.</div>
          : null}

        {msgs.map(m => (
          <div key={m.id} className={`mwrap ${m.role === 'user' ? 'me' : 'ai'}`}>
            {m.steps?.length ? <Steps list={m.steps} /> : null}
            {/* The agent answers in markdown: lists, bold, code blocks. Rendered
                raw one used to read the stars and the dashes. The user's
                messages stay plain, they do not write in markdown. */}
            {m.role === 'user'
              ? <div className="m me">{m.content}</div>
              : <div className="m ai md" ref={m.fresh ? revealOnce : undefined}
                  dangerouslySetInnerHTML={{ __html: renderBloc(m.content) + (m.fresh ? '<span class="caret-carre"></span>' : '') }} />}
          </div>
        ))}

        {live.length ? <Steps list={live} live /> : null}
        {/* While it works, three squares beat: the only loop in the app. */}
        {pending
          ? <div className="m ai pending" title="L'assistant réfléchit"><span className="pense"><i /><i /><i /></span></div>
          : null}

        {/* What waits its turn has already left for the server: we say it in one
            line rather than redisplaying the sentences, they are just above
            in the thread, in their place. */}
        {queued > 0
          ? <div className="learned" title="Le serveur les traitera l'un après l'autre">
              {queued === 1 ? 'un message attend son tour' : `${queued} messages attendent leur tour`}
            </div>
          : null}
      </div>

      {dictee
        ? (
          <div className={`cin dictee${transcrit ? ' transcrit' : ''}`}>
            <button className="btn ico nu rond" onClick={() => finirDictee('supprimer')} disabled={transcrit} title="Supprimer la dictée"><IconTrash size={16} /></button>
            <canvas className="onde" ref={onde} aria-hidden="true" />
            <button className="btn ico rond" onClick={() => finirDictee('garder')} disabled={transcrit} title="Garder le texte pour le modifier"><IconCheck2 size={16} /></button>
            <button className="btn ico prim rond" onClick={() => finirDictee('envoyer')} disabled={transcrit} title="Envoyer la dictée"><IconSend size={16} /></button>
          </div>
          )
        : (
          <div className="cin">
            <textarea ref={zone} rows={1} value={text} placeholder="Dis un truc…"
              onChange={e => setText(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }} />
            {state.voix && dicteePossible()
              ? <button className="btn ico nu rond" onClick={ouvrirMicro} title="Dicter"><IconMicro size={16} /></button>
              : null}
            {/* Never disabled while it answers: it is precisely the moment when
                one wants to be able to add a sentence, it will wait its turn. */}
            <button className="btn ico prim rond" onClick={send} title={pending ? 'Mettre à la suite' : 'Envoyer'}><IconSend size={16} /></button>
          </div>
          )}
      {err ? <div className="cerr" onClick={() => setErr('')}>{err}</div> : null}
    </div>
  )
}

/** A fresh answer is revealed once, when it first reaches the screen. */
function revealOnce (el) {
  if (!el || el.dataset.vu) return
  el.dataset.vu = '1'
  reponse(el)
}

/** The tool run-down: one line per action, with its state and its duration. */
function Steps ({ list, live }) {
  return (
    <div className={`steps${live ? ' live' : ''}`}>
      {list.map((s, i) => (
        <div key={`${s.id}-${i}`} className={`step ${s.status}`}>
          <span className="dot" />
          <span className="lb">{s.label}</span>
          {s.args && Object.keys(s.args).length
            ? <span className="ar">{summarize(s.args)}</span>
            : null}
          {s.ms > 5 ? <span className="ms">{s.ms} ms</span> : null}
        </div>
      ))}
    </div>
  )
}

/** The arguments in one short line: one wants to recognise the action, not reread it. */
function summarize (args) {
  const v = args.content ?? args.text ?? args.query ?? args.title ?? args.day ?? args.id ?? ''
  const s = String(v)
  return s.length > 42 ? s.slice(0, 42) + '…' : s
}
