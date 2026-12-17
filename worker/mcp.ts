import { authenticate, resourcePath } from './auth.ts'
import {
  bearer,
  check,
  Fault,
  json,
  object,
  parse,
  str,
  version,
  type Agent,
  type Row,
  type Write,
} from './core.ts'
import { catalog, Router } from './tools.ts'
import { events } from './wake.ts'

const serverInfo = { name: 'holobus', version }
const legacy = ['2025-11-25', '2025-06-18', '2025-03-26']
const modern = '2026-07-28'
export async function mcp(req: Request, router: Router, changed: () => void, serialize: Write) {
  const db = router.db
  const who = await authenticate(db, req)
  if (!who) return unauthorized(req)
  if (req.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } })
  const version = req.headers.get('MCP-Protocol-Version')
  if (version && ![...legacy, modern].includes(version))
    return json({ error: 'Unsupported MCP protocol version' }, 400)
  let id: string | number | null = null
  try {
    const rpc = await parse(req)
    check(rpc.jsonrpc === '2.0' && typeof rpc.method === 'string', 'Invalid Request', 400, -32600)
    if (rpc.id === undefined && rpc.method.startsWith('notifications/'))
      return new Response(null, { status: 202 })
    check(typeof rpc.id === 'string' || Number.isSafeInteger(rpc.id), 'Invalid request ID', 400, -32600)
    id = rpc.id
    const method = rpc.method,
      p = object(rpc.params === undefined ? {} : rpc.params)
    const agent = await db.one<Agent>('SELECT * FROM agents WHERE id=?', who.id)
    const write: Write = (task) =>
      serialize(async () => {
        const live = await authenticate(db, req, false)
        check(live?.id === who.id, 'Credential no longer active', 403, -32024)
        return task()
      })
    const supported = who.scopes.includes('events') && agent?.wake === 'events'
    const chatgpt = supported && (await db.config(agent!)).profile === 'chatgpt'
    const capabilities = {
      tools: { listChanged: false },
      ...(supported
        ? chatgpt
          ? { events: {} }
          : { extensions: { 'io.modelcontextprotocol/events': { listChanged: false } } }
        : {}),
    }
    const result = (value: Row) =>
      json({
        jsonrpc: '2.0',
        id,
        result: { ...(version === modern ? { resultType: 'complete' } : {}), ...value },
      })
    const header = req.headers.get('Mcp-Name')
    if (method === 'tools/call' || (method.startsWith('events/') && method !== 'events/list')) {
      if (header !== null || (version === modern && !chatgpt))
        check(header === p.name, 'HeaderMismatch', 400, -32020)
    }
    if (method === 'initialize')
      return result({
        protocolVersion: legacy.includes(p.protocolVersion) ? p.protocolVersion : legacy[0],
        serverInfo,
        capabilities,
        instructions: await router.instructions(who, agent!),
      })
    if (method === 'server/discover')
      return result({
        resultType: 'complete',
        supportedVersions: [modern],
        capabilities,
        instructions: await router.instructions(who, agent!),
        ttlMs: 0,
        cacheScope: 'PRIVATE',
        _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo },
      })
    if (method === 'ping') return result({})
    if (method === 'tools/list')
      return result({
        tools: catalog
          .filter((t) => who.scopes.includes(t.scope))
          .map(({ scope, ...def }) => {
            const securitySchemes = [{ type: 'oauth2', scopes: [scope] }]
            return chatgpt ? { ...def, securitySchemes, _meta: { securitySchemes } } : def
          }),
      })
    if (method === 'tools/call') {
      const tool = str(p.name)
      try {
        const invoke = () =>
          router.call(
            who,
            tool,
            object(p.arguments === undefined ? {} : p.arguments),
            req.headers.get('Idempotency-Key'),
          )
        const read = tool === 'list_agents' || tool === 'read_inbox'
        const data = await (read ? invoke() : write(invoke))
        if (!read) changed()
        return result({
          content: [{ type: 'text', text: JSON.stringify(data) }],
          structuredContent: data,
        })
      } catch (err) {
        if (!(err instanceof Fault)) throw err
        if ([403, 409, 410, 429].includes(err.status))
          await db
            .audit(who.id, 'denied.' + err.status, catalog.some((t) => t.name === tool) ? tool : 'tool')
            .run()
        return result({ isError: true, content: [{ type: 'text', text: err.message }] })
      }
    }
    if (method.startsWith('events/')) {
      check(supported, 'Events unavailable', 403, -32024)
      const data = await events(db, agent!, method, p, write, who.family)
      if (method !== 'events/list') changed()
      return result(data)
    }
    throw new Fault('Method not found', 404, -32601)
  } catch (err) {
    const e = err instanceof Fault ? err : new Fault('Internal error', 500, -32603)
    const code = e.status === 429 ? -32025 : e.code
    return json(
      {
        jsonrpc: '2.0',
        id,
        error: {
          code,
          message: e.message,
          ...([-32027, -32015].includes(code) ? { data: { reason: 'challenge_failed' } } : {}),
        },
      },
      code === -32020 ? 400 : e.status === 413 ? 413 : 200,
    )
  }
}
export function unauthorized(req: Request) {
  const challenge = 'Bearer resource_metadata="' + new URL(req.url).origin + resourcePath + '/mcp"'
  return json({ error: 'unauthorized' }, 401, {
    'WWW-Authenticate': challenge + (bearer(req) ? ', error="invalid_token"' : ''),
  })
}
