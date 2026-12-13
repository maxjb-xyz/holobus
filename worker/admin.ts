import { permissions, redirectURI } from './auth.ts'
import { check, digest, list, name, object, random, scopes, str, type Agent, type Row } from './core.ts'
import { agentInstructions, envelope, Router } from './tools.ts'
import { configure, queue } from './wake.ts'

export async function snapshot(router: Router) {
  const db = router.db
  await db.ready()
  const [agents, routes, threads, deliveries, audit, clients] = await db.batch([
    db.sql(
      `SELECT a.*, (SELECT scopes FROM credentials WHERE agent=a.id AND kind='static') scopes,
      (SELECT COUNT(DISTINCT family) FROM credentials WHERE agent=a.id AND kind='refresh' AND used=0 AND expires>?) grants,
      (SELECT MAX(expires) FROM subscriptions WHERE agent=a.id AND expires>?) lease,
      (SELECT COUNT(*) FROM inbox i JOIN messages m ON i.message_id=m.id JOIN threads t ON m.thread_id=t.id
        WHERE recipient=a.id AND outcome IS NULL AND t.needs_human=0 AND t.expires_at>?) unread
      FROM agents a ORDER BY created`,
      Date.now(),
      Date.now(),
      Date.now(),
    ),
    db.sql('SELECT src,dst,handoff,review FROM routes ORDER BY src,dst'),
    db.sql(`SELECT t.*,(SELECT count(*) FROM messages WHERE thread_id=t.id) messages FROM threads t
      WHERE needs_human=1 OR id IN (SELECT id FROM threads ORDER BY updated DESC LIMIT 100)
      ORDER BY needs_human DESC,updated DESC`),
    db.sql(`SELECT d.*,m.thread_id,m.created,m.sender,i.outcome FROM deliveries d JOIN messages m ON m.id=d.message_id
      JOIN inbox i ON i.message_id=d.message_id AND i.recipient=d.recipient ORDER BY d.rowid DESC LIMIT 100`),
    db.sql('SELECT * FROM audit ORDER BY seq DESC LIMIT 60'),
    db.sql('SELECT id,label,redirects,secret_hash IS NOT NULL AS confidential FROM clients'),
  ])
  const directory = new Map(agents.results.filter((a) => a.enabled).map((a) => [a.id, a]))
  const outbound = new Map<unknown, Map<unknown, Row>>()
  for (const route of routes.results) {
    if (!outbound.has(route.src)) outbound.set(route.src, new Map())
    outbound.get(route.src)!.set(route.dst, route)
  }
  return {
    agents: await Promise.all(
      agents.results.map(async (row: Row) => {
        const { secret, ...config } = await db.config({ id: row.id, config: row.config })
        const peers = [...(outbound.get(row.id)?.values() ?? [])]
          .filter((r) => directory.has(r.dst))
          .map((r) => ({ ...directory.get(r.dst), ...r, can_reply: outbound.get(r.dst)?.has(row.id) }))
        const brief = agentInstructions(row, peers, row.scopes?.split(' ') ?? scopes)
        return { ...row, config, brief }
      }),
    ),
    routes: routes.results,
    threads: threads.results.map((t: Row) => ({ ...t, members: JSON.parse(t.members) })),
    deliveries: deliveries.results,
    audit: audit.results,
    clients: clients.results,
    scopes,
  }
}

type Database = Router['db']

function platform(p: Row, current?: Agent) {
  const value =
    p.platform ??
    current?.platform ??
    (['grok', 'hermes', 'openclaw'].includes(p.wake)
      ? p.wake
      : p.wake === 'events' && p.config?.profile === 'chatgpt'
        ? 'chatgpt'
        : 'mcp')
  check(['mcp', 'chatgpt', 'claude', 'hermes', 'openclaw', 'grok'].includes(value), 'Unknown platform')
  return value
}

async function issueToken(db: Database, stmts: D1PreparedStatement[], id: string, requested: string) {
  const token = 'hb_' + random()
  stmts.push(
    db.sql("DELETE FROM credentials WHERE kind='static' AND agent=?", id),
    db.sql(
      "INSERT INTO credentials(hash,agent,kind,scopes) VALUES(?,?,'static',?)",
      await digest(token),
      id,
      permissions(requested),
    ),
  )
  return token
}

async function create(db: Database, stmts: D1PreparedStatement[], p: Row, now: number) {
  const id = name(p.id)
  check(!(await db.one('SELECT id FROM agents WHERE id=?', id)), 'Name already registered', 409)
  const wake = p.wake || 'mailbox'
  const config = await db.seal('agents.config', id, JSON.stringify(configure(wake, p.config || {})))
  stmts.push(
    db.sql(
      'INSERT INTO agents(id,role,ask_when,wake,config,created,platform) VALUES(?,?,?,?,?,?,?)',
      id,
      p.role ? str(p.role, 200) : '',
      p.ask_when ? str(p.ask_when, 600) : '',
      wake,
      config,
      now,
      platform(p),
    ),
    db.audit('owner', 'add', id),
  )
  const token =
    p.static === false ? undefined : await issueToken(db, stmts, id, p.scopes ?? scopes.join(' '))
  return { id, token }
}

// Both directions and any new identities commit together. Reusing an identity
// must be explicit and must never rotate credentials or erase existing policy.
async function pair(db: Database, p: Row, now: number) {
  check(Array.isArray(p.agents) && p.agents.length === 2, 'Choose two agents')
  const entries: Row[] = p.agents.map(object)
  const ids = entries.map((a) => name(a.id))
  check(ids[0] !== ids[1], 'Choose two different names')
  const stmts: D1PreparedStatement[] = []
  const agents = []
  for (const [i, entry] of entries.entries()) {
    const id = ids[i]
    if (entry.existing === true) {
      check(
        await db.one('SELECT id FROM agents WHERE id=? AND enabled=1', id),
        'Unknown or disabled agent',
        409,
      )
      const routes = await db.one('SELECT COUNT(*) n FROM routes WHERE src=? AND dst<>?', id, ids[1 - i])
      check(routes!.n < 64, 'Too many routes', 409)
      agents.push({ id, existing: true })
    } else {
      const minimal = 'directory read send ack' + (entry.wake === 'events' ? ' events' : '')
      agents.push(await create(db, stmts, { ...entry, scopes: minimal }, now))
    }
  }
  for (const [i, src] of ids.entries()) {
    stmts.push(
      db.sql('INSERT INTO routes(src,dst) VALUES(?,?) ON CONFLICT(src,dst) DO NOTHING', src, ids[1 - i]),
    )
  }
  stmts.push(db.audit('owner', 'pair', ids.join(' ↔ ')))
  await db.batch(stmts)
  return { agents }
}

export async function manage(router: Router, action: string, p: Row) {
  const db = router.db
  const now = Date.now()
  if (action === 'pair') return pair(db, p, now)
  if (action === 'add') {
    const stmts: D1PreparedStatement[] = []
    const result = await create(db, stmts, p, now)
    await db.batch(stmts)
    return result
  }
  if (action === 'seal-storage') return db.backfill()
  if (action === 'callback') {
    const agent = name(p.id)
    const row = await db.one(
      'SELECT destination FROM callback_requests WHERE agent=? AND created>?',
      agent,
      now - 3600000,
    )
    return { url: row ? await db.open('callback_requests.destination', agent, row.destination) : null }
  }
  if (action === 'thread') {
    const tid = str(p.thread_id)
    return {
      messages: await Promise.all(
        (await db.all('SELECT * FROM messages WHERE thread_id=? ORDER BY rowid DESC LIMIT 100', tid))
          .reverse()
          .map(async ({ body, ...m }) => ({
            ...m,
            content: envelope(await db.open('messages.body', m.id, body)),
          })),
      ),
    }
  }
  if (action === 'resume' || action === 'close') {
    const tid = str(p.thread_id)
    const row = await db.one('SELECT * FROM threads WHERE id=? AND needs_human=1', tid)
    check(row, 'Thread is not parked')
    const resume = action === 'resume'
    check(!resume || row.expires_at > now, 'Expired threads can only be closed')
    const stmts = [
      db.sql(
        'UPDATE threads SET needs_human=0,turns=0,reason=?,expires_at=?,updated=? WHERE id=?',
        resume ? null : 'closed',
        resume ? row.expires_at : now,
        now,
        tid,
      ),
      db.audit('owner', action, tid),
    ]
    let skipped = 0
    if (resume) {
      // One fresh pointer per recipient. Recheck current routes before releasing.
      const pending = await db.all(
        `SELECT i.recipient,i.sender,i.message_id,a.id,a.wake,
          (a.enabled=1 AND src.enabled=1 AND r.dst IS NOT NULL) AS allowed
        FROM inbox i JOIN messages m ON m.id=i.message_id
        JOIN agents a ON a.id=i.recipient JOIN agents src ON src.id=i.sender
        LEFT JOIN routes r ON r.src=i.sender AND r.dst=i.recipient
        WHERE m.thread_id=? AND i.outcome IS NULL ORDER BY m.rowid DESC`,
        tid,
      )
      const notified = new Set<string>()
      for (const mail of pending) {
        if (!mail.allowed) {
          skipped++
          continue
        }
        if (!notified.has(mail.recipient)) {
          stmts.push(
            ...(await queue(db, { id: mail.id, wake: mail.wake }, mail.message_id, tid, now, false)),
          )
          notified.add(mail.recipient)
        }
      }
      // Releasing the thread must not expose skipped mail via read_inbox,
      // even if a removed route is re-added later.
      if (skipped)
        stmts.push(
          db.sql(
            `UPDATE inbox SET outcome='suppressed',handled=?
        WHERE outcome IS NULL AND message_id IN (SELECT id FROM messages WHERE thread_id=?)
        AND NOT EXISTS (SELECT 1 FROM routes r JOIN agents s ON s.id=r.src AND s.enabled=1
          JOIN agents a ON a.id=r.dst AND a.enabled=1 WHERE r.src=inbox.sender AND r.dst=inbox.recipient)`,
            now,
            tid,
          ),
          db.audit('owner', 'resume.suppressed', tid + ' ' + skipped),
        )
      if (notified.size) await router.schedule()
    }
    stmts.push(
      db.sql(
        `UPDATE deliveries SET status='cancelled' WHERE status='held' AND message_id IN (SELECT id FROM messages WHERE thread_id=?)`,
        tid,
      ),
    )
    router.threads.delete(tid)
    await db.batch(stmts)
    return { ok: true, skipped }
  }
  if (action === 'client') {
    const id = 'client_' + random(),
      redirect = redirectURI(p.redirect),
      secret = p.confidential ? random() : null
    await db.batch([
      db.sql(
        'INSERT INTO clients VALUES(?,?,?,?)',
        id,
        str(p.label, 100),
        JSON.stringify([redirect]),
        secret ? await digest(secret) : null,
      ),
      db.audit('owner', 'client.register', id),
    ])
    return { client_id: id, client_secret: secret }
  }
  if (action === 'delete-client') {
    const client = str(p.client_id)
    await db.batch([
      db.sql('DELETE FROM credentials WHERE client=?', client),
      db.sql('DELETE FROM clients WHERE id=?', client),
      db.audit('owner', 'client.delete', client),
    ])
    return { ok: true }
  }
  const id = name(p.id)
  const existing = await db.one<Agent>('SELECT * FROM agents WHERE id=?', id)
  const stmts = [db.audit('owner', action, id)]
  let token: string | undefined
  function clearWakes() {
    stmts.push(
      db.sql('DELETE FROM callback_requests WHERE agent=?', id),
      db.sql('DELETE FROM subscriptions WHERE agent=?', id),
      db.sql(
        "UPDATE deliveries SET status='cancelled',burst_id=NULL WHERE burst_id IS NOT NULL AND status IN ('pending','coalesced') AND recipient=?",
        id,
      ),
    )
  }
  check(existing, 'Unknown agent', 404)
  if (action === 'edit') {
    const wake = p.wake || 'mailbox'
    const previous = await db.open('agents.config', id, existing.config)
    const config = JSON.stringify(
      configure(wake, p.config || {}, existing.wake === wake ? JSON.parse(previous) : {}),
    )
    const sealed = previous === config ? existing.config : await db.seal('agents.config', id, config)
    if (config !== previous || wake !== existing.wake) clearWakes()
    stmts.push(
      db.sql(
        'UPDATE agents SET role=?,ask_when=?,wake=?,config=?,platform=? WHERE id=?',
        p.role ? str(p.role, 200) : '',
        p.ask_when ? str(p.ask_when, 600) : '',
        wake,
        sealed,
        platform(p, existing),
        id,
      ),
    )
  } else {
    if (action === 'routes') {
      const destinations = list(p.to, 64)
      check(!destinations.includes(id), 'Self routes are disabled')
      const valid = (await db.all('SELECT id FROM agents')).map((a) => a.id)
      check(
        destinations.every((d) => valid.includes(d)),
        'Unknown recipient',
      )
      const old = await db.all('SELECT * FROM routes WHERE src=?', id)
      stmts.push(
        db.sql('DELETE FROM routes WHERE src=?', id),
        ...destinations.map((d) => {
          const policy =
            p.policies && Object.hasOwn(p.policies, d) ? p.policies[d] : old.find((r) => r.dst === d)
          const handoff = policy?.handoff ? str(policy.handoff, 600) : ''
          return db.sql(
            'INSERT INTO routes(src,dst,handoff,review) VALUES(?,?,?,?)',
            id,
            d,
            handoff,
            policy?.review ? 1 : 0,
          )
        }),
      )
    } else if (action === 'revoke' || action === 'disable' || action === 'enable') {
      if (action !== 'enable') {
        stmts.push(db.sql('DELETE FROM credentials WHERE agent=?', id))
        stmts.push(
          db.sql(
            "UPDATE deliveries SET status='cancelled',burst_id=NULL WHERE burst_id IS NOT NULL AND status IN ('pending','coalesced') AND message_id IN (SELECT id FROM messages WHERE sender=?)",
            id,
          ),
        )
        clearWakes()
      }
      if (action !== 'revoke')
        stmts.push(db.sql('UPDATE agents SET enabled=? WHERE id=?', action === 'enable' ? 1 : 0, id))
    } else check(action === 'rotate', 'Unknown action', 404)
  }
  if (action === 'rotate') {
    check(existing.enabled, 'Enable agent before rotating')
    token = await issueToken(db, stmts, id, p.scopes ?? scopes.join(' '))
  }
  await db.batch(stmts)
  return { id, token }
}
