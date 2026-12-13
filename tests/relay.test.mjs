import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, createHash } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { createRelay, pinnedOptions } from '../cli/relay.mjs'
import { wrapWake } from '../worker/relay-wire.js'
import { boot } from './runtime.mjs'

const target = 'https://hooks.example.org/signed?q=1'
const key = randomBytes(32).toString('base64url')
test('relay pins the validated numeric address and preserves TLS identity', async () => {
  let resolutions = 0
  const options = await pinnedOptions(new URL(target), { 'webhook-id': 'msg_a' }, async (host) => {
    resolutions++
    assert.equal(host, 'hooks.example.org')
    return [{ address: '1.1.1.1', family: 4 }]
  })
  assert.equal(options.hostname, '1.1.1.1')
  assert.equal(options.servername, 'hooks.example.org')
  assert.equal(options.headers.Host, options.servername)
  assert.equal(options.agent, false)
  assert.equal(options.rejectUnauthorized, true)
  assert.equal(options.path, '/signed?q=1')
  assert.equal(resolutions, 1)
  assert.ok(
    options.checkServerIdentity('foo', { subjectaltname: 'DNS:wrong.example.org' }) instanceof Error,
  )
  for (const address of ['10.0.0.1', '::1', '169.254.169.254', 'fc00::1', '::ffff:127.0.0.1']) {
    await assert.rejects(
      pinnedOptions(new URL(target), {}, async () => [{ address: '1.1.1.1' }, { address }]),
      /Blocked DNS/,
    )
  }
})

test('relay accepts only fresh authenticated requests for an exact operator-approved target', async (t) => {
  const server = createRelay([target], key, async (url) => {
    assert.equal(url.href, target)
    return { status: 204 }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const post = async (body) =>
    (
      await fetch('http://127.0.0.1:' + server.address().port + '/holobus-wake', {
        method: 'POST',
        body,
      })
    ).status
  const id = (url) => createHash('sha256').update(url).digest('base64url')
  const raw = await wrapWake(key, id(target), { body: '{}', headers: {} })
  assert.equal(await post(raw), 204)
  assert.equal(await post(raw), 403)
  assert.equal(await post(await wrapWake(key, id(target + 'x'), {})), 403)
  assert.equal(await post(await wrapWake(randomBytes(32).toString('base64url'), id(target), {})), 403)
  assert.equal(await post(JSON.stringify({ ...JSON.parse(raw), time: 1 })), 403)
})
test('Worker sends verification and pointer via encrypted relay, with no fallback on rejection', async (t) => {
  const sent = [],
    outer = []
  const relayURL = 'https://relay.example.org/holobus-wake'
  const server = createRelay([target], key, async (url, payload) => {
    sent.push(JSON.parse(payload.body))
    return { status: 200, challenge: sent.at(-1).challenge }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const receive = async (url, body) => {
    outer.push({ url, body })
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/holobus-wake', {
      method: 'POST',
      body,
    })
    return new Response(await response.text(), { status: response.status })
  }
  const bus = await boot({ relay: { url: relayURL, key, receive } })
  t.after(bus.close)
  const bot = await bus.add('bot', { wake: 'events', config: { urls: [target, target + 'x'] } })
  const sender = await bus.add('sender')
  await bus.routes('sender', 'bot')
  const secret = 'whsec_' + randomBytes(32).toString('base64')
  const subscribe = (url) =>
    bus.rpc(bot, 'events/subscribe', {
      name: 'inbox.message',
      delivery: { mode: 'webhook', url, secret },
    })
  assert.equal((await subscribe(target + 'x')).error.code, -32027)
  assert.ok((await subscribe(target)).result.id)
  const { message_id } = await bus.tool(sender, 'send_message', { to: 'bot', body: 'private message' })
  for (let i = 0; i < 50 && sent.length < 2; i++) await wait(100)
  assert.equal(sent[0].type, 'verification')
  assert.equal(sent[1].data.message_id, message_id)
  assert.equal(outer.length, 3)
  for (const envelope of outer) {
    assert.equal(envelope.url, relayURL)
    for (const s of [secret, target, message_id, 'private message'])
      assert.ok(!envelope.body.includes(s))
  }
})
