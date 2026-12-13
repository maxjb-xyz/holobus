import { DurableObject } from 'cloudflare:workers'
import { manage, snapshot } from './admin.ts'
import { metadata, oauth } from './auth.ts'
import { bearer, check, encode, Fault, json, owner, parse, Store, type Env } from './core.ts'
import { mcp } from './mcp.ts'
import { Router } from './tools.ts'
import { deliver } from './wake.ts'

export async function dispatch(
  req: Request,
  env: Env,
  router: Router,
  changed: () => void,
  stream: () => Response,
) {
  const { pathname: path, origin } = new URL(req.url)
  try {
    if (path === '/mcp') return await mcp(req, router, changed)
    if (path.startsWith('/oauth/')) return await oauth(req, router.db, env)
    await owner(env, bearer(req))
    if (path === '/api/state' && req.method === 'GET') return json(await snapshot(router))
    if (path === '/api/live' && req.method === 'GET') return stream()
    check(req.method === 'POST' && path.startsWith('/api/'), 'Not found', 404)
    const action = path.slice(5)
    const result = await manage(router, action, await parse(req))
    if (action !== 'thread') changed()
    return json({ ...result, mcp: origin + '/mcp' })
  } catch (err) {
    const e = err instanceof Fault ? err : new Fault('Internal error', 500)
    return json(
      {
        error:
          path.startsWith('/oauth/') && !/^[a-z_]+$/.test(e.message) ? 'invalid_request' : e.message,
        error_description: e.message,
      },
      e.status,
    )
  }
}

// A personal bus has a single serialization boundary, including cross-thread
// quotas, code redemption and channel fan-out. No process-local lock in the Worker.
export class Bus extends DurableObject<Env> {
  router: Router
  tail = Promise.resolve()
  listeners = new Set<ReadableStreamDefaultController<Uint8Array>>()
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.router = new Router(new Store(env.DB), async () => {
      const current = await ctx.storage.getAlarm()
      const due = Date.now() + 1600
      if (!current || current > due) await ctx.storage.setAlarm(due)
    })
  }
  serialize<T>(task: () => Promise<T>) {
    const pending = this.tail.then(task)
    this.tail = pending.then(
      () => {},
      () => {},
    )
    return pending
  }
  publish() {
    for (const listener of this.listeners) {
      try {
        listener.enqueue(encode('data: changed\n\n'))
      } catch {
        this.listeners.delete(listener)
      }
    }
  }
  live() {
    let controller: ReadableStreamDefaultController<Uint8Array>
    const listeners = this.listeners
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c
        listeners.add(c)
        c.enqueue(encode('data: connected\n\n'))
        // Bound each connection's lifetime. The dashboard reauthenticates on reconnect.
        setTimeout(() => {
          if (listeners.delete(c)) c.close()
        }, 55000)
      },
      cancel() {
        listeners.delete(controller)
      },
    })
    return new Response(stream, {
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform' },
    })
  }
  fetch(req: Request) {
    return this.serialize(() =>
      dispatch(
        req,
        this.env,
        this.router,
        () => this.publish(),
        () => this.live(),
      ),
    )
  }
  async alarm() {
    const db = this.router.db
    const jobs = await this.serialize(() =>
      db.all(
        "SELECT id FROM deliveries WHERE status='pending' AND due<=? ORDER BY due LIMIT 6",
        Date.now(),
      ),
    )
    // Do not lock the mailbox while receivers call back into read_inbox.
    await Promise.all(jobs.map((j) => deliver(db, j.id)))
    await this.serialize(async () => {
      const next = await db.one("SELECT min(due) due FROM deliveries WHERE status='pending'")
      if (next?.due) await this.ctx.storage.setAlarm(Math.max(Date.now() + 100, next.due))
      if (jobs.length) this.publish()
    })
  }
}

export default {
  async fetch(req: Request, env: Env) {
    const { origin, pathname } = new URL(req.url)
    const source = req.headers.get('Origin')
    if (source && source !== origin) return json({ error: 'Origin rejected' }, 403)
    const info = metadata(origin, pathname)
    if (info) return info
    if (pathname === '/health') return json({ ok: true })
    if (
      pathname === '/mcp' ||
      pathname.startsWith('/api/') ||
      (pathname.startsWith('/oauth/') && pathname !== '/oauth/authorize')
    ) {
      if (
        req.method === 'POST' &&
        !['/oauth/token', '/oauth/revoke'].includes(pathname) &&
        !req.headers.get('content-type')?.toLowerCase().startsWith('application/json')
      )
        return json({ error: 'Expected application/json' }, 415)
      return env.BUS.get(env.BUS.idFromName('personal')).fetch(req)
    }
    if (!['/', '/oauth/authorize', '/app.js', '/style.css', '/logo.svg'].includes(pathname))
      return new Response('Not found', { status: 404 })
    const file = pathname === '/oauth/authorize' ? '/' : pathname
    const asset = await env.ASSETS.fetch(new URL(file, origin))
    const res = new Response(asset.body, asset)
    res.headers.set(
      'Content-Security-Policy',
      "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
    )
    res.headers.set('Referrer-Policy', 'no-referrer')
    res.headers.set('X-Content-Type-Options', 'nosniff')
    res.headers.set('Cache-Control', 'no-store')
    return res
  },
} satisfies ExportedHandler<Env>
