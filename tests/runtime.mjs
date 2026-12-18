import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { build } from 'esbuild'
import { readFileSync, readdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
export const admin = randomBytes(32).toString('hex')
export const origin = 'https://bus.example.org'
export async function boot({
  limit,
  storageKey = randomBytes(32).toString('base64url'),
  relay,
  onChallenge,
} = {}) {
  const deliveries = []
  const { outputFiles } = await build({
    entryPoints: ['worker/index.ts'],
    bundle: true,
    write: false,
    format: 'esm',
    external: ['cloudflare:workers'],
    platform: 'neutral',
  })
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: outputFiles[0].text,
      compatibilityDate: '2026-02-01',
      compatibilityFlags: ['global_fetch_strictly_public'],
      bindings: {
        ADMIN_TOKEN: admin,
        STORAGE_KEY: storageKey,
        ...(relay ? { RELAY_KEY: relay.key, RELAY_URL: relay.url } : {}),
      },
      ratelimits: Object.fromEntries(
        [
          ...readFileSync('wrangler.toml', 'utf8').matchAll(
            /\[\[ratelimits\]\]\s+name = "([^"]+)"\s+namespace_id = "(\d+)"\s+simple = \{ limit = (\d+), period = (\d+) \}/g,
          ),
        ].map(([, name, namespace_id, count, period]) => [
          name,
          { namespace_id, simple: { limit: limit ?? Number(count), period: Number(period) } },
        ]),
      ),
      d1Databases: ['DB'],
      durableObjects: { BUS: { className: 'Bus', useSQLite: true } },
      serviceBindings: {
        ASSETS(req) {
          const path = new URL(req.url).pathname
          const ext = path.split('.').pop()
          return new Response(readFileSync('dashboard' + (path === '/' ? '/index.html' : path)), {
            headers: {
              'Content-Type':
                { css: 'text/css', js: 'text/javascript', svg: 'image/svg+xml', woff2: 'font/woff2' }[
                  ext
                ] || 'text/html',
            },
          })
        },
      },
      outboundService: async (req) => {
        const url = new URL(req.url)
        if (url.hostname === 'cloudflare-dns.com') {
          return Response.json({
            Status: 0,
            Answer: [
              {
                type: 1,
                data: url.searchParams.get('name') === 'private.example.org' ? '10.0.0.1' : '1.1.1.1',
              },
            ],
          })
        }
        const body = await req.text()
        if (relay) return relay.receive(url.href, body)
        const data = JSON.parse(body)
        deliveries.push({ url: url.href, headers: Object.fromEntries(req.headers), data, body })
        if (data.challenge && onChallenge) {
          const response = await onChallenge(url)
          if (response instanceof Response) return response
        }
        if (url.pathname === '/first-fails' && deliveries.filter((d) => d.url === url.href).length === 1)
          return new Response(null, { status: 413 })
        if (url.pathname === '/redirect') return Response.redirect('https://forbidden.example.org/')
        if (url.pathname === '/oversized') return new Response(' '.repeat(262145) + JSON.stringify(data))
        if (data.challenge && url.pathname !== '/reject')
          return Response.json({ challenge: data.challenge })
        if (
          url.pathname === '/retry' &&
          deliveries.filter((d) => d.headers['webhook-id'] === req.headers.get('webhook-id')).length ===
            1
        )
          return new Response(null, { status: 503 })
        return new Response('{}')
      },
    }),
  )
  const db = await mf.getD1Database('DB')
  for (const migration of readdirSync('worker/migrations').sort()) {
    for (const sql of readFileSync('worker/migrations/' + migration, 'utf8').split(';')) {
      if (sql.trim()) await db.prepare(sql.trim()).run()
    }
  }
  const request = (path, token, body, extra = {}) =>
    mf.dispatchFetch(origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(token ? { authorization: 'Bearer ' + token } : {}),
        'content-type': 'application/json',
        ...extra,
      },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    })
  async function api(action, body, status = 200) {
    const res = await request('/api/' + action, admin, body)
    const data = await res.json()
    assert.equal(res.status, status, JSON.stringify(data))
    return data
  }
  const add = async (id, extras = {}) => (await api('add', { id, ...extras })).token
  const contacts = (id, fallback, rules = [], status = 200) =>
    api('contacts', { id, contacts: { default: fallback, rules } }, status)
  async function rpc(token, method, params = {}, headers = {}) {
    const res = await request('/mcp', token, { jsonrpc: '2.0', method, params, id: 1 }, headers)
    const data = await res.json()
    assert.equal(res.status, 200, JSON.stringify(data))
    return data
  }
  async function tool(token, name, args = {}, key) {
    const msg = await rpc(
      token,
      'tools/call',
      { name, arguments: args },
      key ? { 'Idempotency-Key': key } : {},
    )
    assert.ok(msg.result, JSON.stringify(msg))
    if (msg.result.isError) throw new Error(msg.result.content[0].text)
    return msg.result.structuredContent
  }
  return { mf, db, deliveries, request, api, add, contacts, rpc, tool, close: () => mf.dispose() }
}
