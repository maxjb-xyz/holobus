import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { boot } from './runtime.mjs'
const hook = {
  wake: 'openclaw',
  config: { url: 'https://hook.example.org', secret: 'test-openclaw-hook-token' },
}

test('resume releases remaining recipients, suppresses blocked contacts and refuses parked acks', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const { tool, api, add, contacts } = bus
  const lead = await add('lead'),
    a = await add('a'),
    b = await add('b')
  await tool(lead, 'create_channel', { name: 'team', members: ['a', 'b'] })
  const { thread_id, message_id } = await tool(lead, 'send_message', {
    to: '#team',
    body: 'review',
    needs_human: true,
  })
  await assert.rejects(tool(a, 'ack_message', { message_id }), /review/)
  await contacts('b', 'none')
  const result = await api('resume', { thread_id })
  assert.equal(result.skipped, 1)
  assert.equal((await tool(a, 'read_inbox')).messages.length, 1)
  assert.equal((await tool(b, 'read_inbox')).messages.length, 0)
  await contacts('b', 'both')
  assert.equal((await tool(b, 'read_inbox')).messages.length, 0)
  assert.ok((await api('state')).audit.find((x) => x.action === 'resume.suppressed'))
})

test('a terminal lead failure promotes exactly one follower and leaves a third covered', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const { tool, api, add, deliveries } = bus
  const sender = await add('writer')
  await add('routine', {
    wake: 'grok',
    config: { url: 'https://example.org/first-fails', secret: 'test-grok-hook-secret' },
  })
  const send = (thread_id) =>
    tool(sender, 'send_message', { to: 'routine', body: 'private text', thread_id })
  const first = await send()
  const second = await send(first.thread_id)
  await send(first.thread_id)
  for (let i = 0; i < 60 && deliveries.length < 2; i++) await wait(100)
  await wait(300)
  assert.deepEqual(
    deliveries.map((d) => d.data.message_id),
    [first.message_id, second.message_id],
  )
  const rows = (await api('state')).deliveries
  assert.deepEqual(
    rows.map((d) => d.status),
    ['coalesced', 'delivered', 'failed'],
  )
  assert.equal(rows[1].id, deliveries[1].headers['idempotency-key'])
})

test('when a channel lead loses access or is acknowledged a valid follower still wakes', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const { tool, add, contacts, deliveries } = bus
  const a = await add('a'),
    b = await add('b'),
    c = await add('c', hook)
  await tool(a, 'create_channel', { name: 'team', members: ['b', 'c'] })
  await tool(a, 'send_message', { to: '#team', body: 'one' })
  const follower = await tool(b, 'send_message', { to: '#team', body: 'two' })
  const first = await tool(b, 'send_message', { to: 'c', body: 'read' })
  const other = await tool(b, 'send_message', { to: 'c', body: 'unread', thread_id: first.thread_id })
  await tool(c, 'ack_message', { message_id: first.message_id })
  await contacts('c', 'both', [{ id: 'a', access: 'none' }])
  for (let i = 0; i < 60 && deliveries.length < 2; i++) await wait(100)
  assert.deepEqual(
    deliveries.map((d) => JSON.parse(d.data.message).message_id).sort(),
    [follower.message_id, other.message_id].sort(),
  )
})

test('restoring contact before an alarm never revives a cancelled push', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const sender = await bus.add('sender')
  const recipient = await bus.add('recipient', hook)
  const send = (thread_id) =>
    bus.tool(sender, 'send_message', { to: 'recipient', body: 'check', thread_id })
  const { thread_id } = await send()
  await send(thread_id)
  const statuses = async () => (await bus.api('state')).deliveries.map((d) => d.status)
  assert.deepEqual(await statuses(), ['coalesced', 'pending'])
  await bus.contacts('sender', 'none')
  assert.deepEqual(await statuses(), ['cancelled', 'cancelled'])
  await bus.contacts('sender', 'both')
  const fresh = await send(thread_id)
  for (let i = 0; i < 60 && !bus.deliveries.length; i++) await wait(100)
  assert.deepEqual(
    bus.deliveries.map((d) => JSON.parse(d.data.message).message_id),
    [fresh.message_id],
  )
  assert.equal((await bus.tool(recipient, 'read_inbox')).messages.length, 3)
})

test('expired bursts are cancelled without reviving expired mail', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const a = await bus.add('sender')
  await bus.add('recipient', hook)
  const { thread_id } = await bus.tool(a, 'send_message', { to: 'recipient', body: 'one', ttl_s: 1 })
  await bus.tool(a, 'send_message', { to: 'recipient', body: 'two', thread_id })
  await wait(2400)
  assert.equal(bus.deliveries.length, 0)
  assert.deepEqual(
    (await bus.api('state')).deliveries.map((d) => d.status),
    ['cancelled', 'cancelled'],
  )
})
