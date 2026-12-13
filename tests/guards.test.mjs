import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { boot } from './runtime.mjs'
import { setTimeout as wait } from 'node:timers/promises'
let bus
before(async () => {
  bus = await boot()
})
after(async () => await bus?.close())
async function pair(id) {
  const a = await bus.add(id + 'a'),
    b = await bus.add(id + 'b')
  await bus.routes(id + 'a', id + 'b')
  await bus.routes(id + 'b', id + 'a')
  return [a, b]
}

test('replies bind to membership, parent message, TTL and hop cap', async () => {
  const { tool, add } = bus
  const [a, b] = await pair('hop')
  const x = await add('unrelated')
  const { thread_id, message_id } = await tool(a, 'send_message', { to: 'hopb', body: 'question' })
  const reply = { thread_id, in_reply_to: message_id, body: 'result' }
  await assert.rejects(tool(x, 'reply_thread', reply), /unavailable/)
  await assert.rejects(tool(b, 'reply_thread', { ...reply, in_reply_to: 'fake' }), /outside thread/)
  for (let i = 1; i <= 5; i++) assert.equal((await tool(i % 2 ? b : a, 'reply_thread', reply)).hops, i)
  await assert.rejects(tool(a, 'reply_thread', reply), /Hop cap/)
  await assert.rejects(
    tool(a, 'send_message', { thread_id, to: 'hopb', ttl_s: 700, body: 'reset' }),
    /TTL/,
  )
  const short = await tool(a, 'send_message', { to: 'hopb', body: 'short', ttl_s: 1 })
  await wait(1100)
  await assert.rejects(tool(b, 'reply_thread', { thread_id: short.thread_id, body: 'late' }), /expired/)
  assert.equal((await tool(b, 'read_inbox', { thread_id: short.thread_id })).messages.length, 0)
})
test('20 consecutive appends trip breaker, owner can resume; explicit escalation blocks reads and writes', async () => {
  const { api, tool } = bus
  const [a, b] = await pair('turn')
  let result
  for (let i = 1; i <= 20; i++) {
    result = await tool(i % 2 ? a : b, 'send_message', {
      thread_id: result?.thread_id,
      to: i % 2 ? 'turnb' : 'turna',
      body: 'turn ' + i,
    })
    assert.equal(result.needs_human, i === 20)
  }
  const { thread_id } = result
  assert.equal((await tool(b, 'read_inbox', { thread_id })).messages.length, 0)
  await assert.rejects(tool(b, 'reply_thread', { thread_id, body: 'also' }), /review/)
  assert.equal((await api('state')).threads.find((t) => t.id === thread_id).reason, 'turn_limit')
  await api('resume', { thread_id })
  const mail = await tool(a, 'read_inbox', { thread_id, limit: 2 })
  assert.equal(mail.messages.length, 2)
  assert.equal(mail.has_more, true)
  await tool(a, 'ack_message', { message_id: mail.messages[0].message_id, outcome: 'escalated' })
  assert.equal((await tool(b, 'read_inbox', { thread_id })).messages.length, 0)
  await api('close', { thread_id })
  await assert.rejects(tool(b, 'reply_thread', { thread_id, body: 'after close' }), /expired/)
})
test('concurrent retries commit once and per-pair minute limits span threads', async () => {
  const { tool, add, routes } = bus
  const [a, b] = await pair('rate')
  const ask = { to: 'rateb', body: 'one' }
  const duplicates = await Promise.all(
    Array.from({ length: 10 }, () => tool(a, 'send_message', ask, 'same')),
  )
  assert.equal(new Set(duplicates.map((x) => x.message_id)).size, 1)
  const sent = await Promise.allSettled(Array.from({ length: 15 }, () => tool(a, 'send_message', ask)))
  assert.equal(sent.filter((x) => x.status === 'fulfilled').length, 9)
  assert.equal((await tool(b, 'read_inbox')).messages.length, 10)
  await assert.rejects(tool(a, 'send_message', ask), /rate exceeded/)
  await add('other')
  await routes('ratea', 'rateb', 'other')
  await tool(a, 'send_message', { to: 'other', body: 'separate' })
})
test('rolling daily count survives cold start from D1 history', async () => {
  const { db, tool } = bus
  const [a] = await pair('day')
  const before = Date.now() - 3600000
  await db.prepare('INSERT INTO threads VALUES(\'old\',NULL,\'["daya","dayb"]\',0,0,0,0,NULL,0)').run()
  await db
    .prepare(
      `WITH RECURSIVE cnt(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM cnt WHERE i<100)
    INSERT INTO messages SELECT 'seed'||i,'old','daya','"test"',?,NULL,0 FROM cnt`,
    )
    .bind(before)
    .run()
  await db
    .prepare(
      "INSERT INTO inbox SELECT id,'dayb',sender,created,'done',created FROM messages WHERE thread_id='old'",
    )
    .run()
  await assert.rejects(tool(a, 'send_message', { to: 'dayb', body: '101' }), /rate exceeded/)
})
test('channels use all-or-nothing directed ACLs, independent acknowledgements and named routing', async () => {
  const { add, routes, tool } = bus
  const a = await add('lead'),
    b = await add('build'),
    c = await add('edit')
  await routes('lead', 'build', 'edit')
  const { thread_id } = await tool(a, 'create_channel', { name: 'release', members: ['build', 'edit'] })
  const sent = await tool(a, 'send_message', { to: '#release', body: 'review' })
  assert.equal(sent.thread_id, thread_id)
  await tool(b, 'ack_message', { message_id: sent.message_id })
  assert.equal((await tool(c, 'read_inbox')).messages.length, 1)
  await routes('build', 'lead')
  await assert.rejects(tool(b, 'reply_thread', { thread_id, body: 'partial' }), /denied/)
  assert.equal((await tool(a, 'read_inbox')).messages.length, 0)
  await routes('build', 'lead', 'edit')
  await tool(b, 'reply_thread', { thread_id, body: 'complete' })
  assert.equal((await tool(c, 'list_agents')).channels[0].name, 'release')
  assert.equal((await tool(c, 'read_inbox')).messages.length, 2)
})
