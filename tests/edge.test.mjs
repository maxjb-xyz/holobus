import test from 'node:test'
import assert from 'node:assert/strict'
import { boot, admin } from './runtime.mjs'
import { randomBytes } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'

test('edge quotas are isolated and invalid owner attempts never lock out the owner', async (t) => {
  const bus = await boot({ limit: 2 })
  t.after(bus.close)
  const { request, api } = bus
  const agent = await bus.add('reader')
  for (const [path, token, body] of [
    ['/oauth/register', null, { redirect_uris: ['https://example.org/cb'] }],
    ['/oauth/token', null, 'client_id=bogus'],
    ['/api/state', 'bad', undefined],
    ['/mcp', agent, { jsonrpc: '2.0', id: 1, method: 'ping' }],
  ]) {
    const results = await Promise.all(Array.from({ length: 3 }, () => request(path, token, body)))
    assert.equal(
      results.filter((x) => x.status === 429).length,
      1,
      path + ' ' + results.map((x) => x.status),
    )
    assert.equal(results.find((x) => x.status === 429).headers.get('retry-after'), '60')
    assert.equal((await request('/api/state', admin)).status, 200)
  }
  assert.equal((await request('/oauth/consent', 'bad', {})).status, 429)
  assert.equal((await api('state')).agents[0].id, 'reader')
})

test('a delayed challenge does not block the bus or resurrect a cancelled subscription', async (t) => {
  const started = Promise.withResolvers(),
    release = Promise.withResolvers()
  const bus = await boot({
    onChallenge: () => {
      started.resolve()
      return release.promise
    },
  })
  t.after(bus.close)
  const url = 'https://example.org/pause'
  const bot = await bus.add('bot', { wake: 'events', config: { url } })
  const sender = await bus.add('sender')
  await bus.routes('sender', 'bot')
  const event = 'inbox.message'
  const sub = bus.rpc(bot, 'events/subscribe', {
    name: event,
    delivery: { mode: 'webhook', url, secret: 'whsec_' + randomBytes(32).toString('base64') },
  })
  try {
    const deadline = async (p) =>
      assert.ok(
        await Promise.race([p, wait(2500, false, { ref: false })]),
        'Request stalled on callback',
      )
    await deadline(started.promise.then(() => true))
    await deadline(bus.api('state'))
    await deadline(bus.tool(sender, 'send_message', { to: 'bot', body: 'independent' }))
    await deadline(bus.rpc(bot, 'events/unsubscribe', { name: event, delivery: { url } }))
  } finally {
    release.resolve()
  }
  assert.match((await sub).error.message, /superseded/)
  assert.equal((await bus.api('state')).agents.find((a) => a.id === 'bot').lease, null)
})
