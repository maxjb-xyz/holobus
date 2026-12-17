import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { boot } from './runtime.mjs'

test('D1 cannot reveal bodies, webhook secrets or callback URLs, and ciphertext is tied to its record', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const { db, add, tool, api, rpc } = bus
  const secret = 'whsec_' + randomBytes(32).toString('base64')
  const url = 'https://example.org/personal-callback'
  const sender = await add('grok', { wake: 'grok', config: { url, secret } })
  const target = await add('peer', { wake: 'events', config: { url } })
  const params = { name: 'inbox.message', delivery: { mode: 'webhook', url, secret } }
  assert.ok((await rpc(target, 'events/subscribe', params)).result.id)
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

test('missing and mismatched storage keys fail closed', async (t) => {
  const missing = await boot({ storageKey: '' })
  t.after(missing.close)
  await missing.api('add', { id: 'bad' }, 503)
  const mismatch = await boot()
  t.after(mismatch.close)
  await mismatch.db.prepare("INSERT INTO storage_meta VALUES(1,'wrong')").run()
  await mismatch.api('add', { id: 'bad' }, 503)
  assert.equal((await mismatch.db.prepare('SELECT count(*) n FROM agents').first()).n, 0)
})
