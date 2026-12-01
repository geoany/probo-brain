/**
 * The "coffre" MCP server, over HTTP (Streamable HTTP, stateless) on
 * POST /coffre-agents/mcp. Same door for a local Claude Code and for a remote
 * MCP client (through the app's public address): the token says who is calling
 * (COFFRE_TOKEN_<NOM>).
 *
 * No tool returns a value. That is the construction, not a setting: the code that
 * would read a secret in clear for a model does not exist here.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'
import { lister, demander, appelHttp } from './agents.js'

const answer = s => ({ content: [{ type: 'text', text: typeof s === 'string' ? s : JSON.stringify(s, null, 2) }] })
const failure = e => ({ content: [{ type: 'text', text: `Refusé : ${e.message || e}` }], isError: true })

const USER_NAME = process.env.PB_USER_NAME || "l'utilisateur"
const INSTRUCTIONS = `Le coffre de ${USER_NAME} : ses mots de passe et clés, que tu peux UTILISER sans jamais les voir. ` +
  `coffre_lister donne les secrets qu'il t'a confiés (nom, champs, sites permis, état de l'accès). ` +
  `Pour appeler un site avec un secret, coffre_http : écris la référence {{coffre:<secret>.<champ>}} là où la valeur doit aller ` +
  `(en-tête, corps, paramètre d'URL), le serveur la remplace et masque la valeur dans la réponse. ` +
  `Un secret en mode « accord » demande d'abord coffre_demander : ${USER_NAME} valide sur son téléphone, puis l'accès dure quelques minutes. ` +
  `Ne demande jamais à ${USER_NAME} de te donner un mot de passe en clair.`

function buildServer (client) {
  const s = new McpServer({ name: 'coffre', version: '1.0.0' }, { instructions: INSTRUCTIONS })

  s.registerTool('coffre_lister', {
    description: "Les secrets que l'utilisateur t'a confiés : nom à utiliser dans les références, champs disponibles, sites vers lesquels ils peuvent partir, mode (libre ou accord) et état de ton accès. Aucune valeur.",
    inputSchema: {}
  }, async () => {
    const l = lister(client)
    return answer(l.length ? l : 'Aucun secret confié aux agents pour l\'instant.')
  })

  s.registerTool('coffre_demander', {
    description: "Demande à l'utilisateur l'accès à un secret en mode « accord ». Il reçoit la demande sur Telegram et valide avec sa passkey. Rappelle cet outil pour savoir où en est la demande (attente, accordé, refusé).",
    inputSchema: {
      secret: z.string().describe('le nom du secret, tel que coffre_lister le donne'),
      raison: z.string().describe("pourquoi tu en as besoin, en une phrase : c'est ce que l'utilisateur lit avant de valider"),
      minutes: z.number().int().min(1).max(720).optional().describe("durée de l'accès, 15 minutes par défaut")
    }
  }, async ({ secret, raison, minutes }) => {
    try { return answer(await demander(client, secret, raison, minutes)) } catch (e) { return failure(e) }
  })

  s.registerTool('coffre_http', {
    description: "Fait une requête HTTPS avec un ou plusieurs secrets du coffre, sans que tu voies leur valeur. Mets {{coffre:<secret>.<champ>}} dans l'URL (pas dans le nom du site), un en-tête ou le corps ; le serveur remplace, envoie (seulement vers les sites permis de ce secret, sans suivre les redirections) et rend la réponse avec les valeurs masquées.",
    inputSchema: {
      methode: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']).optional().describe('GET par défaut'),
      url: z.string().describe('URL complète en https'),
      en_tetes: z.record(z.string(), z.string()).optional().describe('ex. {"Authorization": "Bearer {{coffre:ovh-api.cle}}"}'),
      corps: z.string().optional().describe('corps de la requête, en texte (JSON déjà sérialisé)')
    }
  }, async (args) => {
    try { return answer(await appelHttp(client, args)) } catch (e) { return failure(e) }
  })

  return s
}

/** Express handler: a fresh server and transport per request (stateless mode). */
export async function routeMcp (req, res) {
  if (req.method !== 'POST') return res.status(405).set('allow', 'POST').json({ error: 'POST seulement (MCP sans état)' })
  const s = buildServer(req.client)
  const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  res.on('close', () => { t.close(); s.close() })
  try {
    await s.connect(t)
    await t.handleRequest(req, res, req.body)
  } catch (e) {
    console.error('coffre mcp :', e.message)
    if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'erreur interne' }, id: null })
  }
}
