import assert from 'node:assert/strict'
import test from 'node:test'
import { randomBytes } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { admin, boot, origin } from './runtime.mjs'
import { clients, signIn } from './signup.mjs'

const flow = (bus, client, scope) =>
  signIn(origin, client, scope, (url, init) => bus.mf.dispatchFetch(url, init))
async function grant(login, body = { enroll: {} }) {
  const response = await login.approve(body, admin)
  assert.equal(response.status, 200)
  const result = await response.json()
  assert.ok(result.location)
  return login.exchange(result.location)
}
const secret = 'whsec_' + randomBytes(32).toString('base64')
const subscribe = (bus, token, url) =>
  bus.rpc(token, 'events/subscribe', {
    name: 'inbox.message',
    delivery: { mode: 'webhook', url, secret },
  })

test('five OAuth clients join from an empty Worker and can exchange and acknowledge mail without any manual setup', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const tokens = {}
  for (const client of clients) {
    const [, , platform, id] = client
    const login = await flow(bus, client)
    const info = await (await bus.mf.dispatchFetch(login.url)).json()
    assert.equal(info.platform, platform)
    assert.equal(info.defaults.id, id)
    assert.ok(!('choices' in info))
    const result = await grant(login)
    assert.equal(result.scope, 'directory read send ack' + (id === 'dots' ? ' events' : ''))
    tokens[id] = result.access_token
  }
  const state = await bus.api('state')
  assert.equal(state.agents.length, 5)
  assert.equal(state.audit.filter((x) => x.action === 'add').length, 5)
  for (const [i, a] of state.agents.entries()) {
    assert.equal(a.platform, clients[i][2])
    assert.equal(a.scopes, null)
    assert.equal(a.grants, 1)
    assert.equal(a.wake, a.id === 'dots' ? 'events' : 'mailbox')
    assert.deepEqual(a.contacts, { default: 'both', rules: [] })
    const directory = await bus.tool(tokens[a.id], 'list_agents')
    assert.equal(directory.self, a.id)
    assert.equal(directory.agents.filter((p) => p.can_send).length, 4)
    const target = state.agents[(i + 1) % 5].id
    const mail = await bus.tool(tokens[a.id], 'send_message', { to: target, body: 'ready' })
    const inbox = await bus.tool(tokens[target], 'read_inbox')
    assert.equal(inbox.messages[0].message_id, mail.message_id)
    await bus.tool(tokens[target], 'ack_message', { message_id: mail.message_id })
  }
  assert.equal(bus.deliveries.length, 0)
  assert.equal(
    (await bus.api('state')).deliveries.every((d) => d.status === 'mailbox'),
    true,
  )
})

test('only valid owner consent creates a node and it respects requested scopes and restricted contacts', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const quiet = await bus.add('private', { contacts: { default: 'none', rules: [] } })
  const login = await flow(bus, clients[0], 'directory read')
  const preview = await (await bus.mf.dispatchFetch(login.url + '&agent=private&platform=grok')).json()
  assert.equal(preview.defaults.scope, 'directory read')
  assert.equal(preview.defaults.wake, 'mailbox')
  assert.equal(preview.canLinkEvents, false)
  assert.ok(!JSON.stringify(preview).includes('private'))
  for (const token of ['invalid', quiet])
    assert.equal((await login.approve({ enroll: {} }, token)).status, 401)
  for (const body of [
    { enroll: {}, scope: 'read send' },
    { agent: 'private', enroll: {} },
    { enroll: { platform: 'constructor' } },
    { enroll: { config: { url: 'https://malicious.example' } } },
    { enroll: { static: true } },
    { enroll: { id: 'invalid name' } },
    { enroll: { ask_when: 'x'.repeat(601) } },
  ])
    assert.equal((await login.approve(body, admin)).status, 400)
  assert.equal((await bus.api('state')).agents.length, 1)
  const result = await grant(login, { enroll: { id: 'reader', ask_when: 'Review an argument' } })
  assert.equal(result.scope, 'directory read')
  const list = await bus.tool(result.access_token, 'list_agents')
  assert.deepEqual(
    list.agents.map((a) => a.id),
    ['reader'],
  )
  await assert.rejects(
    bus.tool(result.access_token, 'send_message', { to: 'private', body: 'x' }),
    /Scope/,
  )
  const reader = (await bus.api('state')).agents.find((a) => a.id === 'reader')
  assert.equal(reader.wake, 'mailbox')
  assert.equal(reader.ask_when, 'Review an argument')
  const stored = await bus.db.prepare("SELECT config FROM agents WHERE id='reader'").first()
  assert.match(stored.config, /^hb1:/)
})

test('concurrent joins and a new registration cannot silently bind or overwrite an existing agent', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const first = await flow(bus, clients[2])
  const responses = await Promise.all([
    first.approve({ enroll: {} }, admin),
    first.approve({ enroll: {} }, admin),
  ])
  const outcomes = await Promise.all(responses.map((x) => x.json()))
  assert.equal(outcomes.filter((x) => x.location).length, 1)
  const pick = outcomes.find((x) => x.choices)
  assert.equal(pick.next, 'grok-bot-2')
  assert.deepEqual(
    pick.choices.map((a) => a.id),
    ['grok-bot'],
  )
  assert.equal(
    (await bus.db.prepare("SELECT count(*) count FROM credentials WHERE kind='code'").first()).count,
    1,
  )
  const original = await first.exchange(outcomes.find((x) => x.location).location)
  const second = await flow(bus, ['Grok Bot', 'https://other.example.org/oauth'])
  const choices = await (await second.approve({ enroll: {} }, admin)).json()
  assert.ok(choices.choices && !choices.location)
  assert.equal((await second.approve({ enroll: { separate: true } }, admin)).status, 409)
  const newBot = await grant(second, { enroll: { id: choices.next, separate: true } })
  assert.equal((await bus.tool(newBot.access_token, 'list_agents')).self, 'grok-bot-2')
  assert.equal((await bus.tool(original.access_token, 'list_agents')).self, 'grok-bot')
  await bus.api('disable', { id: 'grok-bot' })
  assert.equal((await first.approve({ agent: 'grok-bot' }, admin)).status, 400)
  assert.equal((await bus.api('state')).agents.find((a) => a.id === 'grok-bot').enabled, 0)
})

test('an explicit reconnect retains the named inbox, token, contact settings and existing webhook', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const author = await bus.add('author')
  const old = await bus.add('editor', {
    platform: 'hermes',
    static: true,
    config: { url: 'https://relay.example.org', secret },
    ask_when: 'Copy editing',
    contacts: { default: 'none', rules: [{ id: 'author', access: 'both' }] },
  })
  const msg = await bus.tool(author, 'send_message', { to: 'editor', body: 'hello' })
  const before = (await bus.api('state')).agents.find((a) => a.id === 'editor')
  const login = await flow(bus, clients[3])
  const choices = await (await login.approve({ enroll: {} }, admin)).json()
  assert.deepEqual(choices.choices, [{ id: 'editor', platform: 'hermes', wake: 'hermes', enabled: 1 }])
  const result = await grant(login, { agent: 'editor', scope: 'directory read send ack' })
  const inbox = await bus.tool(result.access_token, 'read_inbox')
  assert.equal(inbox.messages[0].message_id, msg.message_id)
  assert.equal((await bus.tool(old, 'list_agents')).self, 'editor')
  const after = (await bus.api('state')).agents.find((a) => a.id === 'editor')
  for (const key of ['id', 'wake', 'platform', 'contacts', 'config', 'ask_when', 'scopes', 'created'])
    assert.deepEqual(after[key], before[key], key)
  assert.equal((await bus.api('state')).agents.length, 2)
})

test('Dots verifies each connector URL with its original OAuth grant and delivers a signed pointer', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const login = await flow(bus, clients[0])
  const dots = (await grant(login, { enroll: { linkEvents: true } })).access_token
  const pending = (await bus.api('state')).agents[0]
  assert.equal(pending.dotsLinked, true)
  assert.ok(!('eventGrant' in pending.config))
  await bus.api('edit', {
    id: 'dots',
    platform: 'chatgpt',
    ask_when: 'Data analysis',
    wake: 'events',
    config: pending.config,
  })
  assert.equal((await bus.api('state')).agents[0].dotsLinked, true)
  const extra = (await grant(login, { agent: 'dots', scope: 'directory read events' })).access_token
  const url = 'https://connectors.api.openai.com/notify/subscription'
  assert.equal((await subscribe(bus, extra, url)).error.code, -32024)
  assert.equal(
    (await subscribe(bus, dots, 'https://connectors.api.openai.com.evil.example/notify')).error.code,
    -32024,
  )
  assert.equal(bus.deliveries.length, 0)
  assert.equal(
    (await subscribe(bus, dots, 'https://connectors.api.openai.com/reject')).error.code,
    -32015,
  )
  assert.deepEqual((await bus.api('state')).agents[0].config, { urls: [], profile: 'chatgpt' })
  const registration = await subscribe(bus, dots, url)
  assert.ok(registration.result.id)
  assert.ok(bus.deliveries.at(-1).data.challenge)
  assert.ok(bus.deliveries.at(-1).headers['webhook-signature'])
  const pinned = await bus.api('state')
  assert.deepEqual(pinned.agents[0].config, { urls: [], profile: 'chatgpt' })
  assert.equal(pinned.agents[0].dotsLinked, true)
  assert.ok(
    pinned.audit.some(
      (x) =>
        x.actor === 'dots' && x.action === 'events.link' && x.target === 'connectors.api.openai.com',
    ),
  )
  for (const host of [
    'chatgpt.com',
    'api.openai.com',
    'other.connectors.api.openai.com',
    'connectors.api.openai.com.',
  ]) {
    assert.ok((await subscribe(bus, dots, 'https://' + host + '/any')).error)
  }
  assert.equal((await subscribe(bus, extra, url)).error.code, -32024)
  assert.equal(bus.deliveries.length, 2)
  assert.equal((await subscribe(bus, dots, url)).result.id, registration.result.id)
  const sender = await bus.add('writer')
  const msg = await bus.tool(sender, 'send_message', { to: 'dots', body: 'keep this private' })
  for (let i = 0; i < 60 && bus.deliveries.length < 3; i++) await wait(100)
  const delivery = bus.deliveries.at(-1)
  assert.equal(delivery.url, url)
  assert.ok(delivery.body.includes(msg.message_id))
  assert.ok(!delivery.body.includes('keep this private'))
})

test('self-asserted Dots labels, declined linking, and invalid native callback variants cannot bypass approvals', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const fake = await flow(bus, [
    'ChatGPT',
    'https://chatgpt.com.evil.example/connector_platform_oauth_redirect',
  ])
  const dots = await grant(fake, { enroll: { linkEvents: true } })
  const real = await flow(bus, clients[0])
  const manual = await grant(real, { enroll: { linkEvents: false, id: 'manual', separate: true } })
  for (const grant of [dots, manual]) {
    const result = await subscribe(bus, grant.access_token, 'https://connectors.api.openai.com/notify')
    assert.equal(result.error.code, -32024)
  }
  assert.equal(bus.deliveries.length, 0)
  const offline = await flow(bus, ['OpenClaw MCP', 'http://127.0.0.1:8989/oauth/callback'])
  const wrongPort = offline.url.replace('8989', '8990')
  assert.equal((await bus.mf.dispatchFetch(wrongPort)).status, 400)
  for (const [label, redirect] of [
    ['Hermes Agent', 'http://127.0.0.1:22/callback'],
    ['Hermes Agent', 'http://127.0.0.1:65536/callback'],
    ['Hermes Agent', 'http://localhost.example.org:45678/callback'],
    ['Hermes Agent', 'http://127.0.0.1:45678/callback?x'],
    ['Hermes Agent', 'http://127.1:45678/callback'],
    ['OpenClaw MCP', 'http://127.0.0.1:18789/oauth/mcp/callback/'],
    ['OpenClaw MCP', 'http://192.168.1.2:18789/oauth/mcp/callback'],
    ['OpenClaw MCP', 'http://localhost:4444/../oauth/callback'],
  ])
    assert.equal((await bus.api('client', { label, redirect }, 400)).error, 'invalid_redirect_uri')
})

test('an owner can supply a direct wake or an exact Events URL at sign-in, with no secrets in metadata or callbacks', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const hook = { url: 'https://example.org/routine', secret: 'private-routine-key' }
  const login = await flow(bus, clients[2])
  const result = await login.approve({ enroll: { hook } }, admin)
  const payload = await result.json()
  assert.ok(!JSON.stringify(payload).includes(hook.secret))
  const grantData = await login.exchange(payload.location)
  assert.equal(grantData.scope, 'directory read send ack')
  const hermes = await flow(bus, clients[3])
  assert.equal((await hermes.approve({ enroll: { hook } }, admin)).status, 400)
  await grant(hermes, { enroll: { hook: { url: 'https://example.org/', secret } } })
  const claw = await flow(bus, clients[4])
  await grant(claw, {
    enroll: { hook: { url: 'https://example.org/', secret: 'dedicated-openclaw-secret' } },
  })
  const dots = await flow(bus, clients[0])
  const eventsUrl = 'https://receiver.example.org/subscribe'
  const token = (await grant(dots, { enroll: { eventsUrl, linkEvents: true } })).access_token
  assert.equal((await subscribe(bus, token, 'https://connectors.api.openai.com/any')).error.code, -32024)
  assert.ok((await subscribe(bus, token, eventsUrl)).result.id)
  const state = await bus.api('state')
  const [g, h, c, d] = state.agents
  assert.deepEqual(g.config, { url: hook.url, format: 'routine' })
  assert.equal(h.config.url, 'https://example.org/webhooks/holobus')
  assert.deepEqual(c.config, { url: 'https://example.org/hooks/agent', header: 'Authorization' })
  assert.deepEqual(d.config, { urls: [eventsUrl], profile: 'chatgpt' })
  assert.ok(!JSON.stringify(state).includes(hook.secret))
  assert.ok(
    !JSON.stringify(await bus.db.prepare('SELECT config FROM agents').all()).includes(hook.secret),
  )
})

test('a failed encrypted write or code insert leaves no orphan identities', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const login = await flow(bus, clients[1])
  await bus.db
    .prepare(
      "CREATE TRIGGER stop_grant BEFORE INSERT ON credentials BEGIN SELECT RAISE(ABORT,'blocked'); END",
    )
    .run()
  assert.equal((await login.approve({ enroll: {} }, admin)).status, 500)
  const state = await bus.api('state')
  assert.deepEqual(state.agents, [])
  assert.deepEqual(state.audit, [])
  const broken = await boot({ storageKey: 'invalid' })
  t.after(broken.close)
  const bad = await flow(broken, clients[1])
  assert.equal((await bad.approve({ enroll: {} }, admin)).status, 503)
  assert.equal((await broken.db.prepare('SELECT count(*) n FROM agents').first()).n, 0)
})
