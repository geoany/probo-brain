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
import { lister, appelHttp } from './agents.js'

const answer = s => ({ content: [{ type: 'text', text: typeof s === 'string' ? s : JSON.stringify(s, null, 2) }] })
const failure = e => ({ content: [{ type: 'text', text: `Refusé : ${e.message || e}` }], isError: true })

const USER_NAME = process.env.PB_USER_NAME || "l'utilisateur"
const INSTRUCTIONS = `Le coffre de ${USER_NAME} : ses comptes (identifiant et mot de passe), que tu peux UTILISER sans jamais les voir. ` +
  `Tous ses comptes te sont ouverts, sans demander. coffre_lister donne leurs noms, leurs champs et le site vers lequel chacun peut partir. ` +
  `Pour appeler un site avec un compte, coffre_http : écris la référence {{coffre:<compte>.<champ>}} là où la valeur doit aller ` +
  `(en-tête, corps, paramètre d'URL), le serveur la remplace et masque la valeur dans la réponse. ` +
  `Ne demande jamais à ${USER_NAME} de te donner un mot de passe en clair.`

function buildServer (client) {
  const s = new McpServer({ name: 'coffre', version: '1.0.0' }, { instructions: INSTRUCTIONS })

  s.registerTool('coffre_lister', {
    description: "Les comptes du coffre : nom à utiliser dans les références, champs disponibles (identifiant, mdp) et site vers lequel chacun peut partir (sous-domaines compris). Aucune valeur.",
    inputSchema: {}
  }, async () => {
    const l = lister()
    return answer(l.length ? l : 'Aucun compte lisible pour l\'instant (coffre vide, ou pas encore ouvert une fois dans l\'appli).')
  })

  s.registerTool('coffre_http', {
    description: "Fait une requête HTTPS avec un ou plusieurs comptes du coffre, sans que tu voies leur valeur. Mets {{coffre:<compte>.<champ>}} dans l'URL (pas dans le nom du site), un en-tête ou le corps ; le serveur remplace, envoie (seulement vers le site du compte et ses sous-domaines, sans suivre les redirections) et rend la réponse avec les valeurs masquées.",
    inputSchema: {
      methode: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']).optional().describe('GET par défaut'),
      url: z.string().describe('URL complète en https'),
      en_tetes: z.record(z.string(), z.string()).optional().describe('ex. {"Authorization": "Bearer {{coffre:ovh.mdp}}"}'),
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
