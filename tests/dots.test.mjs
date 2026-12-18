import assert from 'node:assert/strict'
import test from 'node:test'
import { randomBytes } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { admin, boot, origin } from './runtime.mjs'
import { clients, signIn } from './signup.mjs'

const name = 'inbox.message'
const host = 'https://connectors.api.openai.com'
const key = 'whsec_' + randomBytes(32).toString('base64')
const scope = 'directory read send ack events'
const client = clients[0]
const login = (bus, profile = client) =>
  signIn(origin, profile, scope, (url, init) => bus.mf.dispatchFetch(url, init))
async function authorize(flow, body) {
  const result = await flow.approve(body, admin)
  assert.equal(result.status, 200)
  return flow.exchange((await result.json()).location)
}
const watch = (bus, token, path, method = 'events/subscribe') =>
  bus.rpc(token, method, {
    name,
    arguments: {},
    cursor: null,
    delivery: {
      mode: 'webhook',
      url: host + path,
      ...(method === 'events/subscribe' ? { secret: key } : {}),
    },
  })
const cleanup = (bus, token, path) => watch(bus, token, path, 'events/unsubscribe')
const status = async (bus, token) => (await bus.tool(token, 'read_inbox', { limit: 1 })).event_status

async function oldLogin(bus, agent, profile = client) {
  await bus.add(agent, { platform: 'chatgpt', static: false })
  const flow = await login(bus, profile)
  const { access_token } = await authorize(flow, { agent, scope })
  return access_token
}

// Mirror the 0.4.1 audit sequence without real account names, URLs or keys.
// The original code may already have been pruned while the grant is valid.
async function legacyHistory(bus, agent) {
  await bus.db.prepare("DELETE FROM credentials WHERE agent=? AND kind='code'").bind(agent).run()
  const time = Date.parse('2026-12-17T18:07:00Z')
  await bus.db
    .prepare("UPDATE audit SET created=? WHERE target=? AND actor='owner'")
    .bind(time - 1000, agent)
    .run()
  for (const [action, target] of [
    ['events.host', 'connectors.api.openai.com'],
    ['events.unsubscribe', 'sub_old1'],
    ['events.unsubscribe', 'sub_old2'],
  ]) {
    await bus.db
      .prepare('INSERT INTO audit(created,actor,action,target) VALUES(?,?,?,?)')
      .bind(time, agent, action, target)
      .run()
  }
}

test('a previously blocked Dots grant recovers with a different callback, then supports renewals, cleanup and a fresh watch', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const token = await oldLogin(bus, 'research')
  await legacyHistory(bus, 'research')
  const before = await status(bus, token)
  assert.equal(before.last_subscribe.stage, 'approval_required')
  assert.equal(before.active_until, null)
  const first = await watch(bus, token, '/task-3?private=hidden')
  assert.ok(first.result?.id)
  assert.equal((await watch(bus, token, '/task-3?private=hidden')).result.id, first.result.id)
  assert.equal(bus.deliveries.length, 1)
  assert.ok(bus.deliveries[0].data.challenge)
  assert.equal(bus.deliveries[0].headers['x-mcp-subscription-id'], first.result.id)
  const other = await watch(bus, token, '/task-4')
  assert.ok(other.result.id)
  assert.notEqual(first.result.id, other.result.id)
  assert.equal(bus.deliveries.length, 2)
  await cleanup(bus, token, '/task-3?private=hidden')
  await cleanup(bus, token, '/task-4')
  const after = await status(bus, token)
  assert.equal(after.last_subscribe.accepted, true)
  assert.equal(after.active_until, null)
  assert.ok((await watch(bus, token, '/task-5')).result.id)
  const state = await bus.api('state')
  assert.equal(state.agents[0].dotsLinked, true)
  assert.deepEqual(state.agents[0].config, { urls: [], profile: 'chatgpt' })
  assert.ok(!JSON.stringify(state).includes('private=hidden'))
  const raw = await bus.db.prepare('SELECT * FROM subscriptions').all()
  assert.equal(raw.results.length, 1)
  assert.match(raw.results[0].url, /^hb1:/)
  assert.match(raw.results[0].secret, /^hb1:/)
  const writer = await bus.add('writer')
  const message = await bus.tool(writer, 'send_message', { to: 'research', body: 'private message' })
  for (let i = 0; i < 60 && bus.deliveries.length < 4; i++) await wait(100)
  const last = bus.deliveries.at(-1)
  assert.equal(last.url, host + '/task-5')
  assert.equal(last.data.eventId, message.eventId)
  assert.ok(!last.body.includes('private message'))
})

test('authenticated failures keep their HTTP and JSON-RPC details across task cleanup without storing receiver content', async (t) => {
  const bus = await boot({
    onChallenge: () =>
      Response.json({ error: 'private debug token', url: 'secret/path' }, { status: 403 }),
  })
  t.after(bus.close)
  const flow = await login(bus)
  const agent = (await authorize(flow, { enroll: { linkEvents: true } })).access_token
  const path = '/sensitive/path?callback=secret'
  const failed = await watch(bus, agent, path)
  assert.equal(failed.error.code, -32015)
  assert.equal(failed.error.data.reason, 'challenge_failed')
  assert.equal(failed.error.data.callback_http_status, 403)
  assert.match(failed.error.data.request_id, /^[0-9a-f-]{36}$/)
  await cleanup(bus, agent, path)
  const report = await status(bus, agent)
  assert.equal(report.permitted, true)
  assert.equal(report.active_until, null)
  assert.equal(report.last_subscribe.http_status, 200)
  assert.deepEqual(report.last_subscribe.error, failed.error)
  const saved = JSON.stringify([report, await bus.api('state')])
  for (const sensitive of [
    path,
    key,
    'private debug token',
    'secret/path',
    bus.deliveries[0].data.challenge,
  ])
    assert.ok(!saved.includes(sensitive))
  const second = await watch(bus, agent, '/retry')
  assert.notEqual(second.error.data.request_id, failed.error.data.request_id)
  const peer = await bus.add('peer')
  assert.equal(await status(bus, peer), undefined)
})

test('new opt-outs, extra grants, static tokens, impostors and explicit URL restrictions never qualify for old-login recovery', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const optedOut = await authorize(await login(bus), { enroll: { linkEvents: false } })
  const impostor = await oldLogin(bus, 'impostor', [
    'ChatGPT',
    'https://chatgpt.com.evil.example/connector_platform_oauth_redirect',
  ])
  const multi = await oldLogin(bus, 'multi')
  const explicit = await oldLogin(bus, 'explicit')
  await authorize(await login(bus), { agent: 'multi', scope })
  const bearer = await bus.add('manual', { platform: 'chatgpt', static: true })
  for (const id of ['impostor', 'multi', 'explicit', 'manual']) await legacyHistory(bus, id)
  await bus.api('edit', {
    id: 'explicit',
    platform: 'chatgpt',
    wake: 'events',
    config: { profile: 'chatgpt', url: host + '/only-this-url' },
  })
  for (const token of [optedOut.access_token, bearer, impostor, multi, explicit]) {
    const attempt = await watch(bus, token, '/unapproved')
    assert.equal(attempt.error.code, -32024)
    await cleanup(bus, token, '/unapproved')
    const report = await status(bus, token)
    assert.equal(report.last_subscribe.http_status, 200)
    assert.deepEqual(report.last_subscribe.error, attempt.error)
  }
  assert.equal(bus.deliveries.length, 0)
  assert.ok((await watch(bus, explicit, '/only-this-url')).result.id)
})

test('reconnect requires explicit consent and a genuine Dots redirect and cannot replace an existing watch', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const agent = 'editor'
  const existing = await oldLogin(bus, agent)
  const fake = await login(bus, ['ChatGPT', 'https://example.org/oauth'])
  assert.equal((await fake.approve({ agent, scope, linkEvents: true }, admin)).status, 400)
  const reconnect = await login(bus)
  const options = await (await reconnect.approve({ enroll: {} }, admin)).json()
  assert.equal(options.choices[0].canLinkEvents, true)
  assert.equal((await reconnect.approve({ agent, scope: 'read', linkEvents: true }, admin)).status, 400)
  const token = (await authorize(reconnect, { agent, scope, linkEvents: true })).access_token
  assert.ok((await watch(bus, token, '/verified')).result.id)
  assert.equal((await watch(bus, existing, '/verified')).error.code, -32024)
  await cleanup(bus, existing, '/verified')
  assert.ok((await status(bus, token)).active_until)
  assert.equal((await reconnect.approve({ agent, scope, linkEvents: true }, admin)).status, 400)
  assert.equal((await bus.api('state')).agents.length, 1)
})

test('a Dots OAuth refresh keeps callback authority and revocation stops pending wakes', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const flow = await login(bus)
  const grant = await authorize(flow, { enroll: { linkEvents: true } })
  const client_id = flow.query.get('client_id')
  const post = async (path, params) =>
    bus.mf.dispatchFetch(origin + '/oauth/' + path, {
      method: 'POST',
      body: new URLSearchParams({ client_id, ...params }),
    })
  const refreshed = await (
    await post('token', { grant_type: 'refresh_token', refresh_token: grant.refresh_token })
  ).json()
  assert.ok((await watch(bus, refreshed.access_token, '/rotation')).result.id)
  const sender = await bus.add('writer')
  await bus.tool(sender, 'send_message', { to: 'dots', body: 'no wake after revoke' })
  assert.equal((await post('revoke', { token: refreshed.refresh_token })).status, 200)
  for (let i = 0; i < 60 && (await bus.api('state')).deliveries[0].status === 'pending'; i++)
    await wait(100)
  assert.equal((await bus.api('state')).deliveries[0].status, 'cancelled')
  assert.equal(bus.deliveries.length, 1)
  const reconnect = await login(bus)
  const next = await authorize(reconnect, { agent: 'dots', scope, linkEvents: true })
  assert.equal((await status(bus, next.access_token)).active_until, null)
  assert.ok((await watch(bus, next.access_token, '/replacement')).result.id)
  assert.equal(bus.deliveries.length, 2)
})
