import { permissions, redirectURI } from './auth.ts'
import { check, digest, list, name, random, scopes, str, type Agent, type Row } from './core.ts'
import { envelope, instructions, Router } from './tools.ts'
import { configure, queue } from './wake.ts'

export async function snapshot(router: Router) {
  const db = router.db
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
  return {
    agents: agents.results.map((row: Row) => {
      const { secret, ...config } = JSON.parse(row.config)
      return { ...row, config }
    }),
    routes: routes.results,
    threads: threads.results.map((t: Row) => ({ ...t, members: JSON.parse(t.members) })),
    deliveries: deliveries.results,
    audit: audit.results,
    clients: clients.results,
    instructions,
    scopes,
  }
}

export async function manage(router: Router, action: string, p: Row) {
  const db = router.db
  const now = Date.now()
  if (action === 'thread') {
    const tid = str(p.thread_id)
    return {
      messages: (
        await db.all('SELECT * FROM messages WHERE thread_id=? ORDER BY rowid DESC LIMIT 100', tid)
      )
        .reverse()
        .map(({ body, ...m }) => ({ ...m, content: envelope(body) })),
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
    if (resume) {
      // One fresh pointer per recipient. Recheck current routes before releasing.
      const pending = await db.all(
        `SELECT i.recipient,i.sender,i.message_id FROM inbox i JOIN messages m ON m.id=i.message_id
        WHERE m.thread_id=? AND i.outcome IS NULL ORDER BY m.rowid DESC`,
        tid,
      )
      const notified = new Set<string>()
      for (const mail of pending) {
        const [agent] = await router.recipients(mail.sender, [mail.recipient])
        if (!notified.has(agent.id)) {
          stmts.push(...(await queue(db, agent, mail.message_id, tid, now, false)))
          notified.add(agent.id)
        }
      }
      await router.schedule()
    }
    stmts.push(
      db.sql(
        `UPDATE deliveries SET status='cancelled' WHERE status='held' AND message_id IN (SELECT id FROM messages WHERE thread_id=?)`,
        tid,
      ),
    )
    router.threads.delete(tid)
    await db.batch(stmts)
    return { ok: true }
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
      db.sql('DELETE FROM subscriptions WHERE agent=?', id),
      db.sql("UPDATE deliveries SET status='cancelled' WHERE status='pending' AND recipient=?", id),
    )
  }
  if (action === 'add' || action === 'edit') {
    check(
      action === 'add' ? !existing : existing,
      action === 'add' ? 'Name already registered' : 'Unknown agent',
      409,
    )
    const wake = p.wake || 'mailbox'
    const config = JSON.stringify(
      configure(
        wake,
        p.config || {},
        existing && existing.wake === wake ? JSON.parse(existing.config) : {},
      ),
    )
    const role = p.role ? str(p.role, 200) : '',
      ask = p.ask_when ? str(p.ask_when, 600) : ''
    if (existing) {
      if (config !== existing.config || wake !== existing.wake) clearWakes()
      stmts.push(
        db.sql(
          'UPDATE agents SET role=?,ask_when=?,wake=?,config=? WHERE id=?',
          role,
          ask,
          wake,
          config,
          id,
        ),
      )
    } else
      stmts.push(
        db.sql(
          'INSERT INTO agents(id,role,ask_when,wake,config,created) VALUES(?,?,?,?,?,?)',
          id,
          role,
          ask,
          wake,
          config,
          now,
        ),
      )
  } else {
    check(existing, 'Unknown agent', 404)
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
            "UPDATE deliveries SET status='cancelled' WHERE status='pending' AND message_id IN (SELECT id FROM messages WHERE sender=?)",
            id,
          ),
        )
        clearWakes()
      }
      if (action !== 'revoke')
        stmts.push(db.sql('UPDATE agents SET enabled=? WHERE id=?', action === 'enable' ? 1 : 0, id))
    } else check(action === 'rotate', 'Unknown action', 404)
  }
  if ((action === 'add' && p.static !== false) || action === 'rotate') {
    check(!existing || existing.enabled, 'Enable agent before rotating')
    token = 'hb_' + random()
    stmts.push(
      db.sql("DELETE FROM credentials WHERE kind='static' AND agent=?", id),
      db.sql(
        "INSERT INTO credentials(hash,agent,kind,scopes) VALUES(?,?,'static',?)",
        await digest(token),
        id,
        permissions(p.scopes ?? scopes.join(' ')),
      ),
    )
  }
  await db.batch(stmts)
  return { id, token }
}
