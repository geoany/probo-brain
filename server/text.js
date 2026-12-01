/**
 * Do two sentences say the same thing?
 *
 * Bag-of-significant-words comparison, no model call: it is
 * instant, predictable, and enough for deduplicating short sentences
 * written by the same agent. Serves the rules as well as the learned facts, otherwise
 * the agent re-records the same habit in every conversation.
 */
export function similar (a, b, threshold = 0.7) {
  const A = bag(a); const B = bag(b)
  if (!A.size || !B.size) return false
  let common = 0
  for (const w of A) if (B.has(w)) common++
  return common / Math.min(A.size, B.size) >= threshold
}

/**
 * The em dash, banned from the project.
 *
 * The user never writes it and immediately recognizes it as machine
 * prose. Telling the model is not enough, it puts one back in one text out of three:
 * so we also clean up afterwards, here, where it is deterministic. The normal
 * hyphen is never touched, it lives in real words.
 */
export function sansCadratin (s) {
  return String(s || '')
    .replace(/\s*[—–]\s*$/gm, '')
    .replace(/\s*[—–]\s*/g, ', ')
}

function bag (s) {
  return new Set(
    String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
      .filter(w => w.length > 3)
  )
}