import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { boot } from './runtime.mjs'
import { callback, publicIP, prepare, configure } from '../worker/wake.ts'
import { seal, open, generate } from '../cli/crypto.mjs'

const key = randomBytes(32),
  secret = 'whsec_' + key.toString('base64')
function verify(d) {
  const h = d.headers
  const payload = h['webhook-id'] + '.' + h['webhook-timestamp'] + '.' + d.body
  assert.equal(
    h['webhook-signature'],
    'v1,' + createHmac('sha256', key).update(payload).digest('base64'),
  )
}
async function until(fn, timeout = 12000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await fn()) return
    await wait(150)
  }
  assert.fail('Timed out waiting for delivery')
}
test('callback validation rejects literal IPs, local names, credentials, alternate ports and reserved addresses', () => {
  for (const host of [
    'http://public.net',
    'https://u:p@public.net',
    'https://127.1',
    'https://0x7f000001',
    'https://[::ffff:10.0.0.1]',
    'https://local.lan',
    'https://public.net:4000',
    'https://a.net/#f',
  ])
    assert.throws(() => callback(host))
  for (const ip of [
    '10.1.1.1',
    '169.254.169.254',
    '172.20.0.1',
    '192.168.0.1',
    '127.0.0.1',
    '100.64.0.1',
    '::',
    '::1',
    'fc00::1',
    'fe80::1',
    '::ffff:10.0.0.1',
    '2001:db8::1',
  ])
    assert.equal(publicIP(ip), false, ip)
  assert.ok(publicIP('2606:4700:4700::1111'))
  assert.ok(publicIP('1.1.1.1'))
})
test('local AES-GCM authenticates content and key label and generates fresh IVs', () => {
  const key = generate(),
    envelope = seal(key, 'team', 'private')
  assert.equal(open(key, envelope), 'private')
  assert.notEqual(envelope.iv, seal(key, 'team', 'private').iv)
  assert.throws(() => open(key, { ...envelope, kid: 'other' }))
  assert.throws(() => open(generate(), envelope))
})
test('Grok header options, Hermes signature and OpenClaw token dialects', async () => {
  const pointer = { thread_id: 't', message_id: 'm', sender_id: 's' }
  const url = 'https://public.example.org'
  verify(await prepare('grok', configure('grok', { url, secret }), 'msg_grok', pointer, 0))
  const key = 'dedicated-grok-bot-routine-key'
  for (const input of [key, 'Bearer ' + key, 'Authorization: Bearer ' + key]) {
    const routine = configure('grok', { url, secret: input, format: 'routine' })
    const post = await prepare('grok', routine, 'msg_grok', pointer, 0)
    assert.equal(post.headers.Authorization, 'Bearer ' + key)
    assert.equal(post.headers['Idempotency-Key'], 'msg_grok')
    assert.equal(post.headers['webhook-signature'], undefined)
    assert.deepEqual(JSON.parse(post.body), pointer)
    assert.throws(() => configure('grok', { url, format: 'custom' }, routine), /new key/)
  }
  assert.throws(() => configure('grok', { url, secret, format: 'routine' }), /automation/)
  assert.throws(() => configure('grok', { url, secret: 'hb_' + key, format: 'routine' }), /dedicated/)
  assert.throws(() => configure('grok', { url, secret: key, format: 'standard' }), /whsec_/)
  assert.throws(() => configure('grok', { url, secret: key, format: 'other' }), /Unknown/)
  assert.equal(configure('hermes', { url, secret }).url, url + '/webhooks/holobus')
  assert.equal(configure('hermes', { url: url + '/custom', secret }).url, url + '/custom')
  const grok = await prepare(
    'grok',
    configure('grok', {
      url,
      secret,
      format: 'custom',
      header: 'X-Sign',
      prefix: 'v2,',
      encoding: 'base64',
    }),
    'i',
    pointer,
    0,
  )
  assert.equal(
    grok.headers['X-Sign'],
    'v2,' +
      createHmac('sha256', secret)
        .update(grok.headers['X-Holobus-Timestamp'] + '.' + grok.body)
        .digest('base64'),
  )
  verify(await prepare('hermes', configure('hermes', { url, secret }), 'msg_abc', pointer, 0))
  for (const header of ['x-openclaw-token', 'Authorization']) {
    const config = configure('openclaw', { url, secret, header })
    assert.equal(config.url, url + '/hooks/agent')
    const out = await prepare('openclaw', config, 'run', pointer, 0)
    assert.equal(out.headers[header], header === 'Authorization' ? 'Bearer ' + secret : secret)
    assert.equal(out.headers['Idempotency-Key'], 'run')
    assert.deepEqual(JSON.parse(JSON.parse(out.body).message), pointer)
  }
})

test('Events verifies endpoints, renews, signs pointer-only bursts, retries and unsubscribes', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const { api, add, deliveries, rpc, tool } = bus
  const host = 'events.example.org'
  const bot = await add('dots', {
    wake: 'events',
    config: {
      urls: ['/reject', '/redirect', '/oversized', '/retry'].map((path) => 'https://' + host + path),
    },
  })
  const a = await add('sender')
  const params = {
    name: 'inbox.message',
    delivery: { mode: 'webhook', url: 'https://' + host + '/retry', secret },
    ttlMs: 120000,
  }
  const subscribe = (delivery, extras = {}) =>
    rpc(bot, 'events/subscribe', { ...params, delivery, ...extras })
  assert.equal((await rpc(bot, 'events/list')).result.events[0].name, params.name)
  assert.ok((await subscribe({ ...params.delivery, secret: 'whsec_bad' })).error)
  assert.ok((await subscribe({ ...params.delivery, url: 'https://other.example.org' })).error)
  assert.equal(
    (await subscribe({ ...params.delivery, url: 'https://' + host + '/other' })).error.code,
    -32024,
  )
  assert.equal(
    (await subscribe({ ...params.delivery, url: params.delivery.url + '?other=1' })).error.code,
    -32024,
  )
  assert.equal(deliveries.length, 0)
  for (const path of ['/reject', '/redirect', '/oversized']) {
    assert.equal(
      (await subscribe({ ...params.delivery, url: 'https://' + host + path })).error.code,
      -32027,
    )
  }
  assert.equal(deliveries.length, 3)
  const { result: sub } = await subscribe(params.delivery)
  assert.ok(Date.parse(sub.refreshBefore) > Date.now() + 100000)
  verify(deliveries.at(-1))
  assert.equal(deliveries.at(-1).data.type, 'verification')
  const next = await subscribe(params.delivery, { ttlMs: 300000 })
  assert.equal(next.result.id, sub.id)
  assert.ok(next.result.refreshBefore > sub.refreshBefore)
  assert.equal(deliveries.length, 4)
  const ask = { to: 'dots', body: 'sensitive material' }
  const sent = await tool(a, 'send_message', ask)
  await tool(a, 'send_message', { ...ask, thread_id: sent.thread_id })
  await tool(a, 'send_message', { ...ask, needs_human: true })
  await until(() => deliveries.length >= 6)
  assert.equal(deliveries.length, 6)
  const [first, retry] = deliveries.slice(4)
  assert.equal(first.headers['webhook-id'], retry.headers['webhook-id'])
  assert.notEqual(first.headers['webhook-id'], sent.eventId)
  assert.equal(first.headers['x-mcp-subscription-id'], sub.id)
  assert.equal(first.data.eventId, sent.eventId)
  assert.deepEqual(first.data.data, {
    thread_id: sent.thread_id,
    message_id: sent.message_id,
    sender_id: 'sender',
  })
  assert.equal(retry.body, first.body)
  for (const d of deliveries) {
    verify(d)
    assert.ok(!d.body.includes(ask.body))
  }
  const state = await api('state')
  assert.ok(!JSON.stringify(state).includes(secret))
  assert.ok(!JSON.stringify(state).includes(ask.body))
  assert.deepEqual(state.deliveries.map((d) => d.status).sort(), ['coalesced', 'delivered', 'held'])
  assert.equal((await tool(bot, 'read_inbox')).messages.length, 2)
  const unsub = await rpc(bot, 'events/unsubscribe', {
    name: params.name,
    delivery: { url: params.delivery.url },
  })
  assert.equal(unsub.result.resultType, 'complete')
  await tool(a, 'send_message', ask)
  assert.equal((await api('state')).deliveries[0].status, 'mailbox')
})
test('private DNS is blocked and mailbox still works without a lease', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const bot = await bus.add('hermes', {
    wake: 'events',
    config: { url: 'https://private.example.org/' },
  })
  const event = await bus.rpc(bot, 'events/subscribe', {
    name: 'inbox.message',
    delivery: { mode: 'webhook', url: 'https://private.example.org/', secret },
  })
  assert.equal(event.error.code, -32027)
  assert.equal(bus.deliveries.length, 0)
})

test('ChatGPT profile advertises events and waits for owner to approve discovered host', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const config = { profile: 'chatgpt' }
  const bot = await bus.add('dot', { wake: 'events', config })
  const sender = await bus.add('peer')
  const info = await bus.rpc(bot, 'initialize')
  assert.deepEqual(info.result.capabilities.events, {})
  const params = {
    name: 'inbox.message',
    delivery: { mode: 'webhook', url: 'https://callback.example.org/private-path', secret },
  }
  assert.equal((await bus.rpc(bot, 'events/subscribe', params)).error.code, -32024)
  assert.equal(bus.deliveries.length, 0)
  const state = await bus.api('state')
  assert.equal(state.audit.find((a) => a.action === 'events.host').target, 'callback.example.org')
  assert.ok(!JSON.stringify(state).includes('private-path'))
  assert.equal((await bus.api('callback', { id: 'dot' })).url, params.delivery.url)
  await bus.api('edit', {
    id: 'dot',
    wake: 'events',
    config: { ...config, url: params.delivery.url },
  })
  const subscription = await bus.rpc(bot, 'events/subscribe', params)
  assert.ok(subscription.result.id)
  const sent = await bus.tool(sender, 'send_message', { to: 'dot', body: 'keep private' })
  await until(() => bus.deliveries.length === 2)
  const last = bus.deliveries.at(-1)
  verify(last)
  assert.equal(last.headers['webhook-id'], sent.eventId)
  assert.equal(last.data.eventId, sent.eventId)
})

test('owner review holds an entire channel and approval sends only pointers via each direct adapter', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const sender = await bus.add('writer')
  const destinations = ['grok', 'hermes', 'openclaw']
  const recipients = {}
  for (const wake of destinations) {
    recipients[wake] = await bus.add(wake, {
      wake,
      config: { secret, url: 'https://' + wake + '.example.org' },
    })
  }
  await bus.contacts('writer', 'both', [
    { id: 'grok', access: 'both', review: true, handoff: 'Check a trend' },
  ])
  const { thread_id } = await bus.tool(sender, 'create_channel', {
    name: 'roundtable',
    members: destinations,
  })
  const body = 'private untrusted text'
  const sent = await bus.tool(sender, 'send_message', { to: '#roundtable', body })
  assert.equal(sent.needs_human, true)
  await wait(1800)
  assert.equal(bus.deliveries.length, 0)
  for (const token of Object.values(recipients))
    assert.equal((await bus.tool(token, 'read_inbox')).messages.length, 0)
  await bus.api('resume', { thread_id })
  await until(() => bus.deliveries.length >= 3)
  assert.equal(bus.deliveries.length, 3)
  for (const d of bus.deliveries) {
    const wake = new URL(d.url).hostname.split('.')[0]
    if (wake === 'openclaw') {
      assert.equal(d.headers.authorization, 'Bearer ' + secret)
      assert.ok(d.headers['idempotency-key'])
      assert.equal(new URL(d.url).pathname, '/hooks/agent')
    } else verify(d)
    assert.equal(d.body.includes(body), false)
    assert.deepEqual(d.data.message ? JSON.parse(d.data.message) : d.data, {
      thread_id,
      message_id: sent.message_id,
      sender_id: 'writer',
    })
    const mail = await bus.tool(recipients[wake], 'read_inbox')
    assert.equal(mail.messages[0].content.body, body)
  }
})
