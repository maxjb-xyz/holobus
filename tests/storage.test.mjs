import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { boot } from './runtime.mjs'

test('D1 cannot reveal bodies, webhook secrets or callback URLs, and ciphertext is tied to its record', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const { db, add, routes, tool, api, rpc } = bus
  const secret = 'whsec_' + randomBytes(32).toString('base64')
  const url = 'https://example.org/personal-callback'
  const sender = await add('grok', { wake: 'grok', config: { url, secret } })
  const target = await add('peer', { wake: 'events', config: { url } })
  const params = { name: 'inbox.message', delivery: { mode: 'webhook', url, secret } }
  assert.ok((await rpc(target, 'events/subscribe', params)).result.id)
  await routes('grok', 'peer')
  const body = '👋 confidential reminder'
  const first = await tool(sender, 'send_message', { to: 'peer', body })
  const other = await tool(sender, 'send_message', { to: 'peer', body })
  const config = await db.prepare("SELECT config FROM agents WHERE id='grok'").first()
  const sub = await db.prepare('SELECT url,secret FROM subscriptions').first()
  const messages = await db.prepare('SELECT body FROM messages ORDER BY rowid').all()
  const fields = [config.config, sub.secret, sub.url, ...messages.results.map((r) => r.body)]
  for (const field of fields) {
    assert.match(field, /^hb1:/)
    for (const value of [body, secret, url]) assert.equal(field.includes(value), false)
  }
  assert.notEqual(messages.results[0].body, messages.results[1].body)
  assert.equal((await tool(target, 'read_inbox')).messages[0].content.body, body)
  assert.equal((await api('thread', { thread_id: first.thread_id })).messages[0].content.body, body)
  assert.equal((await api('state')).agents.find((a) => a.id === 'grok').config.secret, undefined)
  await db
    .prepare('UPDATE messages SET body=? WHERE id=?')
    .bind(messages.results[0].body, other.message_id)
    .run()
  await api('thread', { thread_id: other.thread_id }, 503)
  await db
    .prepare('UPDATE messages SET body=? WHERE id=?')
    .bind(JSON.stringify('forged'), other.message_id)
    .run()
  await api('thread', { thread_id: other.thread_id }, 503)
})

test('legacy conversion is bounded, resumable, readable during the upgrade and idempotent', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const { db, api } = bus
  const run = async (sql, ...args) =>
    db
      .prepare(sql)
      .bind(...args)
      .run()
  const url = 'https://example.org/callback'
  const secret = 'legacy-secret-key'
  await run(
    "INSERT INTO agents(id,role,ask_when,wake,config,created) VALUES('old','','','grok',?,0)",
    JSON.stringify({ secret, url }),
  )
  await run("INSERT INTO subscriptions VALUES('sub','old',?,?,?)", url, secret, Date.now() + 600000)
  await run("INSERT INTO threads VALUES('t',NULL,?,0,0,0,0,NULL,0)", JSON.stringify(['old']))
  await run(
    `WITH RECURSIVE cnt(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM cnt WHERE i<25)
    INSERT INTO messages SELECT 'm'||i,'t','old',?,0,NULL,0 FROM cnt`,
    JSON.stringify('legacy body'),
  )
  const read = async () =>
    assert.equal(
      (await api('thread', { thread_id: 't' })).messages.filter((m) => m.content.body === 'legacy body')
        .length,
      25,
    )
  await read()
  let total = 0
  for (let i = 0; i < 10; i++) {
    const x = await api('seal-storage', {})
    if (x.done) break
    assert.ok(x.processed > 0 && x.processed <= 20)
    total += x.processed
    await read()
  }
  assert.equal(total, 28)
  assert.equal((await api('seal-storage', {})).processed, 0)
  assert.equal((await db.prepare('SELECT legacy FROM storage_meta').first()).legacy, 0)
  assert.equal(
    (await db.prepare("SELECT count(*) n FROM messages WHERE body NOT LIKE 'hb1:%'").first()).n,
    0,
  )
  await read()
})

test('missing and mismatched storage keys fail closed', async (t) => {
  const missing = await boot({ storageKey: '' })
  t.after(missing.close)
  await missing.api('add', { id: 'bad' }, 503)
  const mismatch = await boot()
  t.after(mismatch.close)
  await mismatch.db.prepare("INSERT INTO storage_meta VALUES(1,'wrong',0)").run()
  await mismatch.api('add', { id: 'bad' }, 503)
  assert.equal((await mismatch.db.prepare('SELECT count(*) n FROM agents').first()).n, 0)
})
