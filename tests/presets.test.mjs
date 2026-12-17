import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as wait } from 'node:timers/promises'
import { admin, boot } from './runtime.mjs'

const secret = 'whsec_' + Buffer.alloc(32, 9).toString('base64')
const standardScopes = 'directory read send ack'

test('the CLI lists named agent presets and the shared retrieval method without credentials', async () => {
  const { stdout } = await promisify(execFile)(process.execPath, ['cli/index.mjs', 'agent', 'presets'])
  const presets = JSON.parse(stdout)
  assert.deepEqual(
    presets.map((p) => p.name),
    ['Dots', 'Duet', 'Grok Bot', 'Hermes Agent', 'OpenClaw', 'Other MCP client'],
  )
  assert.ok(presets.every((p) => p.retrieval === 'read_inbox'))
})

test('CLI agent presets select the proper grants, overrides and pointer-only wake dialects', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const { origin } = await bus.mf.ready
  const create = async (id, platform, key = '', ...options) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['cli/index.mjs', 'agent', 'add', id, '--preset', platform, ...options],
      {
        env: {
          ...process.env,
          HOLOBUS_URL: origin,
          HOLOBUS_ADMIN_TOKEN: admin,
          HOLOBUS_WAKE_SECRET: key,
        },
      },
    )
    return JSON.parse(stdout)
  }
  const connector = await create('sender', 'mcp')
  assert.ok(connector.token)
  assert.equal((await create('checker', 'dots')).token, undefined)
  assert.equal((await create('writer', 'duet')).token, undefined)
  await assert.rejects(create('bot', 'grok'), /--wake mailbox/)
  await assert.rejects(create('bot', 'grok', '', '--url', 'https://example.org'), /HOLOBUS_WAKE_SECRET/)
  await assert.rejects(create('bot', 'chatgpt', '', '--bearer', '--oauth-only'), /Choose/)
  const hooks = [
    ['bot', 'grok', 'my-grok-bot-routine-key', 'https://example.org/routine'],
    ['automations', 'grok', secret, 'https://example.org/signed'],
    ['claw', 'openclaw', 'dedicated-hook-key', 'https://example.org'],
    ['research', 'hermes', secret, 'https://example.org'],
  ]
  for (const [id, platform, key, url] of hooks)
    assert.ok((await create(id, platform === 'grok' ? 'grok-bot' : platform, key, '--url', url)).token)
  const override = await create('offline', 'openclaw', '', '--wake', 'mailbox')
  const eventClient = await create('dots', 'chatgpt', '', '--bearer')
  assert.ok(override.token && eventClient.token)
  assert.equal(
    (await create('oauth', 'hermes', '', '--oauth-only', '--wake', 'events')).token,
    undefined,
  )
  const { agents } = await bus.api('state')
  const node = (id) => agents.find((a) => a.id === id)
  assert.equal(node('checker').wake, 'events')
  assert.equal(node('checker').config.profile, 'chatgpt')
  assert.equal(node('dots').scopes, standardScopes + ' events')
  assert.equal(node('writer').wake, 'mailbox')
  assert.equal(node('sender').wake, 'mailbox')
  assert.equal(node('offline').wake, 'mailbox')
  assert.equal(node('oauth').config.profile, 'sep')
  assert.equal(node('bot').config.format, 'routine')
  assert.equal(node('automations').config.format, 'standard')
  assert.equal(node('claw').config.header, 'Authorization')
  assert.equal(node('claw').config.url, 'https://example.org/hooks/agent')
  assert.equal(node('research').config.url, 'https://example.org/webhooks/holobus')
  const pointers = new Map()
  for (const [id, wake, key] of hooks) {
    const recipient = node(id)
    assert.equal(recipient.wake, wake)
    assert.equal(recipient.scopes, standardScopes)
    assert.ok(!JSON.stringify(agents).includes(key))
    const { thread_id, message_id } = await bus.tool(connector.token, 'send_message', {
      to: id,
      body: 'private content',
    })
    pointers.set(recipient.config.url, { thread_id, message_id, sender_id: 'sender' })
  }
  for (let i = 0; i < 80 && bus.deliveries.length < hooks.length; i++) await wait(100)
  assert.equal(bus.deliveries.length, hooks.length)
  for (const delivery of bus.deliveries) {
    const { url, headers, data } = delivery
    const target = agents.find((a) => a.config.url === url)
    const payload = target.wake === 'openclaw' ? JSON.parse(data.message) : data
    assert.deepEqual(payload, pointers.get(url))
    assert.ok(headers['idempotency-key'])
    if (target.id === 'bot' || target.id === 'claw') {
      assert.equal(headers.authorization, 'Bearer ' + hooks.find((row) => row[0] === target.id)[2])
      assert.equal(headers['webhook-signature'], undefined)
    } else {
      assert.match(headers['webhook-signature'], /^v1,/)
      assert.equal(headers.authorization, undefined)
    }
  }
})

test('Events clients discover their own profile and read the same inbox with or without a live subscription', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const sender = await bus.add('sender')
  for (const platform of ['chatgpt', 'openclaw', 'hermes']) {
    const url = 'https://callback.example.org/' + platform
    const key = await bus.add(platform, { platform, wake: 'events', static: true, config: { url } })
    const headers = { 'MCP-Protocol-Version': '2026-07-28' }
    const { capabilities } = (await bus.rpc(key, 'server/discover', {}, headers)).result
    if (platform === 'hermes') assert.ok(capabilities.extensions['io.modelcontextprotocol/events'])
    else assert.deepEqual(capabilities.events, {})
    const send = () => bus.tool(sender, 'send_message', { to: platform, body: 'private text' })
    const read = async (message) => {
      const { messages } = await bus.tool(key, 'read_inbox')
      assert.equal(messages[0].message_id, message.message_id)
      assert.equal(messages[0].content.body, 'private text')
      await bus.tool(key, 'ack_message', { message_id: message.message_id })
    }
    await read(await send())
    const name = 'inbox.message'
    const params = { name, arguments: {}, delivery: { mode: 'webhook', url, secret } }
    const sub = await bus.rpc(key, 'events/subscribe', params, { ...headers, 'Mcp-Name': name })
    assert.ok(sub.result.id)
    const pushed = await send()
    for (let i = 0; i < 60 && !bus.deliveries.some((d) => d.data.eventId === pushed.message_id); i++)
      await wait(100)
    const event = bus.deliveries.find((d) => d.data.eventId === pushed.message_id)
    assert.equal(event.url, url)
    assert.deepEqual(event.data.data, {
      thread_id: pushed.thread_id,
      message_id: pushed.message_id,
      sender_id: 'sender',
    })
    assert.ok(!event.body.includes('private text'))
    await read(pushed)
  }
})

test('preset edits keep an existing credential private and require a fresh key to change format', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const url = 'https://example.org/routine'
  const id = 'example'
  await bus.add(id, { platform: 'grok', config: { url, secret: 'routine-key-for-example' } })
  await bus.api('edit', { id, wake: 'grok', config: { url, format: 'routine' }, role: 'Write' })
  await bus.api('edit', { id, wake: 'grok', config: { url, format: 'custom' } }, 400)
  await bus.api(
    'edit',
    { id, wake: 'grok', config: { url: url + '/elsewhere', format: 'routine' } },
    400,
  )
  await bus.api('edit', { id, wake: 'grok', config: { url, format: 'standard', secret } })
  const [agent] = (await bus.api('state')).agents
  assert.deepEqual(agent.config, { url, format: 'standard' })
  assert.equal(agent.scopes, standardScopes)
})
