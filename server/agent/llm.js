/**
 * The agent's model client: DeepSeek V4.1 Flash, served by OpenCode Go (same key
 * as the other LLM passes of the server), OpenAI-compatible format. A single client
 * for everything (chat, memory, night).
 *
 * A single model serves the whole agenda. The subscription is a flat rate, so
 * one conversation costs no more than another.
 *
 * Two requirements for any candidate model, to check before changing this
 * default: knowing how to call tools, and answering in ACCENTED French. The bench
 * that decides is `scripts/bench-model.mjs`.
 *
 * No output token limit is set, deliberately: an answer cut off mid-way is worse
 * than a slow answer.
 */

export const GO_URL = process.env.AGENDA_LLM_URL || 'https://opencode.ai/zen/go/v1'
const BASE = GO_URL
const KEY = process.env.OPENCODE_GO_API_KEY
export const goPret = () => Boolean(KEY)
export const MODEL = process.env.AGENDA_MODEL || 'deepseek-v4.1-flash'
// The fallback model. On 25 September, the withdrawal of `deepseek-v4-flash:0731`
// cut off at once the chat, the night, and the rules engine: a single model served
// everything, and its withdrawal returned a 410 for thirty-four hours that nobody
// read. The fallback is named here (never a second model guessed): on a 404 or a
// 410, we replay the call once with it, and SAY so in the journal. It does not fix
// the cause, it prevents the next withdrawal from cutting everything instead of
// switching over.
export const MODEL_SECOURS = process.env.AGENDA_MODEL_SECOURS || ''
export const REASONING = process.env.AGENDA_REASONING ?? 'low'

// 8 minutes: far above the nominal duration (2 to 10 s). This ceiling only exists
// so as not to let a hung request keep an SSE connection alive forever.
const TIMEOUT_MS = Number(process.env.AGENDA_LLM_TIMEOUT || 480_000)

/**
 * The headers of every call to Go from the agenda (chat, KB router).
 * Go groups calls by session and caches the prompt per session: the name is
 * stable per usage, never drawn at random. The User-Agent is explicit, Go refuses
 * (403) a call that does not carry one.
 */
export function enTetesGo (session = 'agenda') {
  if (!KEY) throw new Error('OPENCODE_GO_API_KEY manquante dans le .env du projet')
  return {
    'content-type': 'application/json',
    authorization: `Bearer ${KEY}`,
    'x-opencode-session': session,
    'user-agent': 'agenda/1.0'
  }
}

const headers = () => enTetesGo('agenda')

/**
 * One streaming model turn.
 *
 * `onToken` receives the text as it comes (to display it while it writes). The
 * return value holds the complete message, including the reassembled tool calls:
 * in streaming they arrive in fragments (the name in one piece, the arguments
 * spread over the following ones), they must be stitched back by index before
 * they can be executed.
 */
export async function streamChat ({ messages, tools, temperature = 0.3, signal, onToken, reasoning }) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  if (signal) signal.addEventListener('abort', () => ctrl.abort(), { once: true })

  // The model named in this request's prompt, and the fallback one if it is
  // configured. We try the first, and on 404/410 (model withdrawn) we replay
  // ONCE with the fallback: beyond that, we return the error as is.
  const attempt = async model => fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: headers(),
    signal: ctrl.signal,
    body: JSON.stringify({
      model,
      stream: true,
      temperature,
      messages,
      // Models that think before answering spend tens of seconds deliberating on
      // "add some bread". For an agenda, the decision is simple and reactivity
      // matters more: we lower the thinking effort. The parameter is ignored by
      // models that do not reason.
      //
      // The caller can raise this effort case by case: reorganizing a whole week
      // is not the same operation as adding a line, and that is precisely where
      // cut-rate reasoning produced incoherent plans.
      ...((reasoning ?? REASONING) ? { reasoning_effort: reasoning ?? REASONING } : {}),
      ...(tools && tools.length ? { tools, tool_choice: 'auto' } : {})
    })
  })

  let res
  try {
    res = await attempt(MODEL)
  } catch (e) {
    clearTimeout(timer)
    throw new Error(`OpenCode Go injoignable : ${e.message}`)
  }

  // A withdrawn model returns 404 or 410. With no fallback configured, we carry on
  // to the normal error handling (the message states the real problem); with one,
  // we replay once and note the switch in the journal, so that the next withdrawal
  // leaves a trace instead of cutting everything in silence.
  if (!res.ok && (res.status === 404 || res.status === 410) && MODEL_SECOURS && MODEL_SECOURS !== MODEL) {
    await res.text().catch(() => '')
    console.error(`modele ${MODEL} indisponible (${res.status}) : bascule sur le secours ${MODEL_SECOURS}`)
    try {
      res = await attempt(MODEL_SECOURS)
    } catch (e) {
      clearTimeout(timer)
      throw new Error(`OpenCode Go injoignable : ${e.message}`)
    }
  }

  if (!res.ok) {
    clearTimeout(timer)
    const body = await res.text().catch(() => '')
    // 429 at OpenCode = quota exhausted, not a passing spike: retrying right away
    // is useless, we say so clearly.
    if (res.status === 429) throw new Error('Quota OpenCode epuise. Il se debloque a la periode suivante.')
    // 404/410: the model was withdrawn at the provider. We name it, it is the
    // failure of 25 September and it must be readable at first glance.
    if (res.status === 404 || res.status === 410) {
      throw new Error(`Modele ${MODEL} retire ou introuvable chez OpenCode (${res.status}). Change AGENDA_MODEL${MODEL_SECOURS ? ' ou le secours' : ' (ou pose AGENDA_MODEL_SECOURS)'}.`)
    }
    throw new Error(`OpenCode ${res.status} : ${body.slice(0, 300)}`)
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let content = ''
  let finish = null
  const calls = new Map() // index -> {id, name, args}

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const raw of lines) {
        const line = raw.trim()
        if (!line.startsWith('data:')) continue
        const payload = line.slice(5).trim()
        if (payload === '[DONE]') continue
        let json
        try { json = JSON.parse(payload) } catch { continue }
        const choice = json.choices?.[0]
        if (!choice) continue
        if (choice.finish_reason) finish = choice.finish_reason
        const delta = choice.delta || {}
        if (delta.content) {
          content += delta.content
          if (onToken) onToken(delta.content)
        }
        for (const tc of delta.tool_calls || []) {
          const i = tc.index ?? 0
          const cur = calls.get(i) || { id: '', name: '', args: '' }
          if (tc.id) cur.id = tc.id
          if (tc.function?.name) cur.name += tc.function.name
          if (tc.function?.arguments) cur.args += tc.function.arguments
          calls.set(i, cur)
        }
      }
    }
  } finally {
    clearTimeout(timer)
  }

  const toolCalls = [...calls.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([i, c]) => ({ id: c.id || `call_${i}`, name: c.name, args: parseArgs(c.args) }))
    .filter(c => c.name)

  return { content: content.trim(), toolCalls, finish }
}

/** A simple round trip, without tools: used for small internal tasks. */
export async function ask (prompt, { system, temperature = 0.2 } = {}) {
  const messages = []
  if (system) messages.push({ role: 'system', content: system })
  messages.push({ role: 'user', content: prompt })
  const r = await streamChat({ messages, temperature })
  return r.content
}

/**
 * The arguments arrive as JSON text. An open model sometimes gets the shape wrong:
 * an object already decoded, JSON wrapped in a code block, single quotes. We catch
 * these three cases rather than make the tool call fail, otherwise the agent loses
 * a whole turn because of a comma.
 *
 * When nothing decodes, we do NOT return `{}` in silence: the tool would run
 * without arguments and return an error that does not talk about the real problem
 * (the model would look for a missing identifier instead of a brace). We mark the
 * failure in the arguments, and `runTool` gives it back to the model with the
 * start of the text received.
 */
function parseArgs (raw) {
  if (!raw) return {}
  if (typeof raw === 'object') return raw
  const clean = String(raw).trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
  try { return JSON.parse(clean) } catch {}
  try { return JSON.parse(clean.replace(/'/g, '"')) } catch {}
  return { __argumentsIllisibles: clean.slice(0, 200) }
}
