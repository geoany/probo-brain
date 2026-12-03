/**
 * The extension's offscreen document, for one thing: copying a password the
 * panel got after a touch. A service worker has no clipboard, and the panel's
 * page may not have the focus a copy needs once the passkey dialog closed.
 * Only the background asks (a message from a tab is ignored).
 */
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m?.t !== 'presse-papiers' || sender.tab) return
  const t = document.getElementById('t')
  t.value = String(m.texte || '')
  t.select()
  const ok = document.execCommand('copy')
  t.value = ''
  reply({ ok })
})
