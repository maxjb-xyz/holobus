import { permissions, redirectURI } from './auth.ts'
import {
  check,
  digest,
  name,
  object,
  random,
  scopes,
  str,
  version,
  type Agent,
  type Row,
} from './core.ts'
import { envelope, Router } from './tools.ts'
import { configure, queue } from './wake.ts'
import { connectorFor, platforms, recommended, tokenScopes, wakeDefaults } from '../dashboard/presets.js'

export async function snapshot(router: Router) {
  const db = router.db
  await db.ready()
  const [agents, rules, threads, deliveries, audit, clients] = await db.batch([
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
    db.sql('SELECT agent,peer AS id,access,handoff,review FROM contact_rules ORDER BY agent,peer'),
    db.sql(`SELECT t.*,(SELECT count(*) FROM messages WHERE thread_id=t.id) messages FROM threads t
      WHERE needs_human=1 OR id IN (SELECT id FROM threads ORDER BY updated DESC LIMIT 100)
      ORDER BY needs_human DESC,updated DESC`),
    db.sql(`SELECT d.*,m.thread_id,m.created,m.sender,i.outcome FROM deliveries d JOIN messages m ON m.id=d.message_id
      JOIN inbox i ON i.message_id=d.message_id AND i.recipient=d.recipient ORDER BY d.rowid DESC LIMIT 100`),
    db.sql('SELECT * FROM audit ORDER BY seq DESC LIMIT 60'),
    db.sql('SELECT id,label,redirects,secret_hash IS NOT NULL AS confidential FROM clients'),
  ])
  const exceptions = new Map<string, Row[]>()
  for (const { agent, review, ...rule } of rules.results) {
    if (!exceptions.has(agent)) exceptions.set(agent, [])
    exceptions.get(agent)!.push({ ...rule, review: !!review })
  }
  return {
    version,
    agents: await Promise.all(
      agents.results.map(async ({ contact_default, ...row }: Row) => {
        const { secret, ...config } = await db.config({ id: row.id, config: row.config })
        const contacts = { default: contact_default, rules: exceptions.get(row.id) ?? [] }
        return { ...row, config, contacts }
      }),
    ),
    threads: threads.results.map((t: Row) => ({ ...t, members: JSON.parse(t.members) })),
    deliveries: deliveries.results,
    audit: audit.results,
    clients: clients.results,
    scopes,
  }
}

type Database = Router['db']

function platform(p: Row, current?: Agent) {
  const value = p.platform ?? current?.platform
  if (value === undefined) {
    // Inferred names affect the display icon only. Presets are opt-in on the CLI.
    if (p.wake === 'mailbox') return connectorFor(p.id) ?? 'mcp'
    if (['grok', 'hermes', 'openclaw'].includes(p.wake)) return p.wake
    if (p.wake === 'events' && p.config?.profile === 'chatgpt') return 'chatgpt'
    return 'mcp'
  }
  check(typeof value === 'string' && Object.hasOwn(platforms, value), 'Unknown platform')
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
  const app = platform(p)
  const preset = p.platform ? recommended(app) : undefined
  const wake = p.wake ?? preset?.wake ?? 'mailbox'
  const configInput: Row = { ...(preset ? wakeDefaults(app, wake) : {}), ...p.config }
  if (
    wake === 'grok' &&
    !p.config?.format &&
    typeof configInput.secret === 'string' &&
    configInput.secret.startsWith('whsec_')
  )
    configInput.format = 'standard'
  const config = await db.seal('agents.config', id, JSON.stringify(configure(wake, configInput)))
  stmts.push(
    db.sql(
      'INSERT INTO agents(id,role,ask_when,wake,config,created,platform) VALUES(?,?,?,?,?,?,?)',
      id,
      p.role ? str(p.role, 200) : '',
      p.ask_when ? str(p.ask_when, 600) : '',
      wake,
      config,
      now,
      app,
    ),
    db.audit('owner', 'add', id),
  )
  if (p.contacts !== undefined) stmts.push(...(await contactChanges(db, id, p.contacts)))
  const bearer = p.static ?? preset?.auth !== 'oauth'
  const requested = p.scopes ?? (preset ? tokenScopes(wake) : scopes.join(' '))
  const token = bearer ? await issueToken(db, stmts, id, requested) : undefined
  return { id, token }
}

// One node owns its settings. The routes view applies the other node's
// restrictions too. An access-only edit keeps custom instructions and approval.
async function contactChanges(db: Database, id: string, input: unknown) {
  const settings = object(input)
  const fallback = settings.default
  check(fallback === 'both' || fallback === 'none', 'Choose a valid contact default')
  check(Array.isArray(settings.rules) && Object.keys(settings).length === 2, 'Expected contact rules')
  const agents = new Set((await db.all('SELECT id FROM agents')).map((a) => a.id))
  const previous = await db.all('SELECT peer,handoff,review FROM contact_rules WHERE agent=?', id)
  const rules = new Map<string, Row>()
  for (const entry of settings.rules) {
    const rule = object(entry)
    const peer = name(rule.id)
    check(peer !== id && agents.has(peer), 'Unknown or invalid contact')
    check(!rules.has(peer), 'Repeated contact')
    check(
      Object.keys(rule).every((k) => ['id', 'access', 'handoff', 'review'].includes(k)),
      'Unknown contact setting',
    )
    check(['both', 'send', 'receive', 'none'].includes(rule.access), 'Invalid contact access')
    check(rule.review === undefined || typeof rule.review === 'boolean', 'Invalid approval setting')
    if (rule.handoff !== undefined && rule.handoff !== '') str(rule.handoff, 600)
    rules.set(peer, rule)
  }
  for (const old of previous) {
    const rule = rules.get(old.peer) ?? { id: old.peer, access: fallback }
    rule.handoff ??= old.handoff
    rule.review ??= !!old.review
    rules.set(old.peer, rule)
  }
  const exceptions = [...rules.values()].filter((r) => r.access !== fallback || r.handoff || r.review)
  return [
    db.sql('UPDATE agents SET contact_default=? WHERE id=?', fallback, id),
    db.sql('DELETE FROM contact_rules WHERE agent=?', id),
    db.sql(
      `INSERT INTO contact_rules(agent,peer,access,handoff,review)
      SELECT ?,json_extract(value,'$.id'),json_extract(value,'$.access'),
        coalesce(json_extract(value,'$.handoff'),''),coalesce(json_extract(value,'$.review'),0)
      FROM json_each(?)`,
      id,
      JSON.stringify(exceptions),
    ),
  ]
}

export async function manage(router: Router, action: string, p: Row) {
  const db = router.db
  const now = Date.now()
  if (action === 'add') {
    const stmts: D1PreparedStatement[] = []
    const result = await create(db, stmts, p, now)
    await db.batch(stmts)
    return result
  }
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
          EXISTS(SELECT 1 FROM routes WHERE src=i.sender AND dst=i.recipient) AS allowed
        FROM inbox i JOIN messages m ON m.id=i.message_id
        JOIN agents a ON a.id=i.recipient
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
        AND NOT EXISTS (SELECT 1 FROM routes r WHERE r.src=inbox.sender AND r.dst=inbox.recipient)`,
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
  check(
    ['edit', 'contacts', 'brief', 'revoke', 'disable', 'enable', 'rotate'].includes(action),
    'Unknown action',
    404,
  )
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
  if (action === 'brief') {
    const credential = await db.one("SELECT scopes FROM credentials WHERE kind='static' AND agent=?", id)
    return {
      brief: await router.instructions(
        { id, scopes: credential?.scopes.split(' ') ?? scopes },
        existing,
      ),
    }
  }
  if (action === 'contacts') {
    // Cancel blocked pushes in the policy transaction. Reopening access before
    // the alarm must not revive them. Other senders in the burst stay eligible.
    stmts.push(
      ...(await contactChanges(db, id, p.contacts)),
      db.sql(
        `UPDATE deliveries SET status='cancelled',burst_id=NULL
        WHERE burst_id IS NOT NULL AND status IN ('pending','coalesced') AND EXISTS (
          SELECT 1 FROM inbox i WHERE i.message_id=deliveries.message_id AND i.recipient=deliveries.recipient
          AND (i.sender=? OR i.recipient=?)
          AND NOT EXISTS (SELECT 1 FROM routes r WHERE r.src=i.sender AND r.dst=i.recipient)
        )`,
        id,
        id,
      ),
    )
  } else if (action === 'edit') {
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
  } else {
    check(existing.enabled, 'Enable agent before rotating')
    const old = await db.one("SELECT scopes FROM credentials WHERE kind='static' AND agent=?", id)
    token = await issueToken(db, stmts, id, p.scopes ?? old?.scopes ?? scopes.join(' '))
  }
  await db.batch(stmts)
  return { id, token }
}
