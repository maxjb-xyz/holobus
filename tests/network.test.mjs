import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { boot, admin } from './runtime.mjs'

test('CLI joins a private network once, including future contacts, without touching existing credentials', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const { origin } = await bus.mf.ready
  const cli = async (...args) =>
    JSON.parse(
      (
        await promisify(execFile)(process.execPath, ['cli/index.mjs', ...args], {
          env: { ...process.env, HOLOBUS_URL: origin, HOLOBUS_ADMIN_TOKEN: admin },
        })
      ).stdout,
    )
  const a = await cli('agent', 'add', 'writer', '--ask', 'Edit a draft')
  assert.equal(a.mcp, origin + '/mcp')
  assert.deepEqual(
    (await bus.tool(a.token, 'list_agents')).agents.map((x) => x.id),
    ['writer'],
  )
  const b = await cli('agent', 'add', 'research', '--ask', 'Verify a claim with a primary source')
  const c = await cli('agent', 'add', 'hermes')
  assert.equal(new Set([a.token, b.token, c.token]).size, 3)
  for (const user of [a, b, c]) {
    const { self, agents } = await bus.tool(user.token, 'list_agents')
    assert.equal(self, user.id)
    assert.equal(agents.filter((p) => p.can_send && p.can_reply).length, 2)
    assert.ok(!agents.find((p) => p.id === self).can_send)
  }
  const init = await bus.rpc(a.token, 'initialize', { protocolVersion: '2025-11-25' })
  assert.match(init.result.instructions, /research — Verify a claim with a primary source/)
  assert.equal((await bus.api('brief', { id: 'writer' })).brief, init.result.instructions)
  const req = await bus.tool(a.token, 'send_message', { to: b.id, body: 'Check this claim.' })
  assert.equal(req.needs_human, false)
  assert.equal((await bus.tool(b.token, 'read_inbox')).messages[0].message_id, req.message_id)
  const reply = await bus.tool(b.token, 'reply_thread', { thread_id: req.thread_id, body: 'Checked.' })
  await bus.tool(b.token, 'ack_message', { message_id: req.message_id })
  assert.equal((await bus.tool(a.token, 'read_inbox')).messages[0].message_id, reply.message_id)
  await bus.tool(a.token, 'ack_message', { message_id: reply.message_id })
  assert.equal((await bus.tool(c.token, 'read_inbox')).messages.length, 0)
  assert.equal((await bus.db.prepare('SELECT count(*) n FROM contact_rules').first()).n, 0)
  const notes = await cli('agent', 'add', 'notes', '--only', 'writer,research')
  const later = await cli('agent', 'add', 'later', '--except', 'hermes')
  const send = (from, to) => bus.tool(from.token, 'send_message', { to: to.id, body: 'Hello' })
  await send(a, notes)
  await send(notes, b)
  await assert.rejects(send(later, notes), /denied/)
  await assert.rejects(send(notes, later), /denied/)
  await assert.rejects(send(later, c), /denied/)
  await send(b, later)
  await cli('contacts', 'notes', '--all')
  await send(later, notes)
  await cli('contacts', 'notes', '--none')
  assert.deepEqual(await cli('contacts', 'notes'), { default: 'none', rules: [] })
  await assert.rejects(send(notes, a), /denied/)
  await assert.rejects(cli('contacts', 'notes', '--all', '--none'), /single contact/)
  await assert.rejects(cli('agent', 'add', 'invalid', '--only', 'absent'), /Unknown/)
  await assert.rejects(cli('agent', 'add', 'invalid', '--except', ''), /comma-separated/)
  const oauth = await cli('agent', 'add', 'claude', '--oauth-only')
  assert.equal(oauth.token, undefined)
  await send(a, oauth)
  const agents = await cli('agent', 'list')
  assert.equal(agents.find((x) => x.id === 'hermes').platform, 'hermes')
  assert.equal(agents.length, 6)
})

test('every default agent can send and reply to every other agent, with private inboxes', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const names = ['chatgpt', 'claude', 'hermes', 'openclaw', 'grok']
  const agents = Object.fromEntries(await Promise.all(names.map(async (id) => [id, await bus.add(id)])))
  for (const [src, key] of Object.entries(agents)) {
    await assert.rejects(bus.tool(key, 'send_message', { to: src, body: 'self' }), /another agent/)
    for (const dest of names.filter((x) => x !== src)) {
      const request = await bus.tool(key, 'send_message', { to: dest, body: src + ' to ' + dest })
      const response = await bus.tool(agents[dest], 'reply_thread', {
        thread_id: request.thread_id,
        body: 'reply from ' + dest,
      })
      assert.equal(response.needs_human, false)
    }
  }
  for (const [id, key] of Object.entries(agents)) {
    const inbox = await bus.tool(key, 'read_inbox')
    assert.equal(inbox.messages.length, 8)
    for (const msg of inbox.messages)
      assert.ok([msg.sender_id + ' to ' + id, 'reply from ' + msg.sender_id].includes(msg.content.body))
  }
})

test('a growing network stores only exceptions, even beyond the instruction preview', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const first = await bus.add('first')
  const ids = Array.from({ length: 70 }, (_, i) => 'agent-' + i)
  for (const id of ids) await bus.add(id)
  const count = async () => (await bus.db.prepare('SELECT count(*) n FROM contact_rules').first()).n
  const reachable = async () =>
    (await bus.tool(first, 'list_agents')).agents.filter((a) => a.can_send).map((a) => a.id)
  assert.equal(await count(), 0)
  assert.deepEqual(await reachable(), [...ids].sort())
  assert.match(
    (await bus.rpc(first, 'server/discover')).result.instructions,
    /list_agents for additional contacts/,
  )
  await bus.contacts(
    'first',
    'none',
    ids.map((id) => ({ id, access: 'both' })),
  )
  const later = await bus.add('later')
  assert.equal(await count(), ids.length)
  assert.deepEqual(await reachable(), [...ids].sort())
  assert.equal((await bus.tool(later, 'list_agents')).agents.length, ids.length + 1)
  await bus.contacts('first', 'both')
  assert.equal(await count(), 0)
  assert.equal((await reachable()).length, ids.length + 1)
})

test('directory results and delegation guidance respect the caller’s token permissions', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const token = await bus.add('observer', { scopes: 'directory read' })
  await bus.add('writer')
  const checkReadOnly = async (key) => {
    const { agents } = await bus.tool(key, 'list_agents')
    const peer = agents.find((a) => a.id === 'writer')
    assert.equal(peer.can_send, false)
    assert.equal(peer.can_reply, true)
    assert.doesNotMatch((await bus.rpc(key, 'server/discover')).result.instructions, /delegating/)
    await assert.rejects(bus.tool(key, 'send_message', { to: 'writer', body: 'ask' }), /Scope required/)
  }
  await checkReadOnly(token)
  await checkReadOnly((await bus.api('rotate', { id: 'observer' })).token)
})

test('each endpoint can narrow a contact and one-way rules agree with discovery, messages and replies', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const a = await bus.add('left')
  const b = await bus.add('right', { ask_when: 'PRIVATE_SPECIALTY' })
  const modes = ['both', 'send', 'receive', 'none']
  for (const left of modes)
    for (const right of modes) {
      await bus.contacts('left', 'both', [{ id: 'right', access: left }])
      await bus.contacts('right', 'both', [{ id: 'left', access: right }])
      const out = ['both', 'send'].includes(left) && ['both', 'receive'].includes(right)
      const back = ['both', 'receive'].includes(left) && ['both', 'send'].includes(right)
      const peer = (await bus.tool(a, 'list_agents')).agents.find((p) => p.id === 'right')
      assert.equal(!!peer, out || back)
      assert.equal(!!peer?.can_send, out)
      assert.equal(!!peer?.can_reply, back)
      const brief = (await bus.rpc(a, 'server/discover')).result.instructions
      assert.equal(brief.includes('PRIVATE_SPECIALTY'), out)
      for (const [key, to, ok, returns, recipient] of [
        [a, 'right', out, back, b],
        [b, 'left', back, out, a],
      ]) {
        const req = bus.tool(key, 'send_message', { to, body: 'hello' })
        if (!ok) {
          await assert.rejects(req, /denied/)
          continue
        }
        const { thread_id } = await req
        const reply = bus.tool(recipient, 'reply_thread', { thread_id, body: 'answer' })
        if (returns) await reply
        else await assert.rejects(reply, /denied/)
      }
    }
})

test('restrictions are owner-only, atomic at creation, and persist across edits, disabling and later additions', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const token = await bus.add('writer')
  const policy = { default: 'none', rules: [{ id: 'writer', access: 'both' }] }
  assert.equal(
    (await bus.request('/api/contacts', token, { id: 'writer', contacts: policy })).status,
    401,
  )
  await bus.api('pair', { agents: [{ id: 'x' }, { id: 'y' }] }, 404)
  for (const invalid of [
    null,
    {},
    { default: 'all', rules: [] },
    { default: 'both', rules: [{ id: 'writer', access: 'bogus' }] },
    { default: 'none', rules: [...policy.rules, ...policy.rules] },
    { default: 'both', rules: [{ id: 'missing', access: 'both' }] },
  ]) {
    await bus.api('add', { id: 'bad', contacts: invalid }, 400)
  }
  assert.equal((await bus.api('state')).agents.length, 1)
  const limited = await bus.add('limited', { contacts: policy, scopes: 'directory read send ack' })
  const third = await bus.add('third')
  await bus.contacts('limited', 'both', [{ id: 'limited', access: 'none' }], 400)
  await bus.api('add', { id: 'limited' }, 409)
  await bus.api('edit', { id: 'limited', role: 'Proofreader' })
  const ask = () => bus.tool(third, 'send_message', { to: 'limited', body: 'Edit.' })
  await assert.rejects(ask(), /denied/)
  await bus.tool(limited, 'send_message', { to: 'writer', body: 'Finished.' })
  await bus.api('disable', { id: 'limited' })
  await assert.rejects(bus.tool(token, 'send_message', { to: 'limited', body: 'Recheck' }), /denied/)
  await bus.api('enable', { id: 'limited' })
  assert.equal((await bus.request('/mcp', limited, {})).status, 401)
  await assert.rejects(ask(), /denied/)
  await bus.tool(token, 'send_message', { to: 'limited', body: 'Recheck' })
  assert.equal((await bus.db.prepare('SELECT COUNT(*) n FROM contact_rules').first()).n, 1)
})

test('server instructions only include permitted contacts and retain owner guidance across access changes', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const writer = await bus.add('writer')
  const reader = await bus.add('reader', { scopes: 'read ack' })
  const peer = await bus.add('verifier', { role: 'Confirm a number' })
  await bus.tool(peer, 'send_message', { to: 'writer', body: 'UNTRUSTED_PEER_TEXT' })
  await bus.contacts('writer', 'both', [
    { id: 'verifier', access: 'both', review: true, handoff: 'Request only the citation.' },
  ])
  const discovery = async (token) =>
    (await bus.rpc(token, 'server/discover', {}, { 'MCP-Protocol-Version': '2026-07-28' })).result
      .instructions
  assert.match(
    await discovery(writer),
    /verifier \[owner approval required\] — Request only the citation/,
  )
  assert.doesNotMatch(await discovery(writer), /UNTRUSTED_PEER_TEXT/)
  assert.doesNotMatch(await discovery(reader), /verifier|list_agents|Confirm a number/)
  await bus.contacts('writer', 'none')
  assert.doesNotMatch(await discovery(writer), /verifier/)
  await bus.contacts('writer', 'both')
  assert.match(await discovery(writer), /verifier \[owner approval required\]/)
  assert.equal(
    (await bus.tool(writer, 'send_message', { to: 'verifier', body: 'please check' })).needs_human,
    true,
  )
})

test('button deployment accepts 32-byte hex secrets and rejects a bad key at unlock', async (t) => {
  const invalid = await boot({ storageKey: 'invalid' })
  t.after(invalid.close)
  await invalid.api('state', undefined, 503)
  const good = await boot({ storageKey: randomBytes(32).toString('hex') })
  t.after(good.close)
  const dots = await good.add('dots', {
    platform: 'chatgpt',
    static: false,
    wake: 'events',
    config: { profile: 'chatgpt' },
  })
  assert.equal(dots, undefined)
  assert.ok(await good.add('hermes', { platform: 'hermes', wake: 'mailbox' }))
  const snapshot = await good.api('state')
  assert.equal(snapshot.agents.find((x) => x.id === 'dots').platform, 'chatgpt')
  assert.equal(snapshot.agents.find((x) => x.id === 'dots').config.profile, 'chatgpt')
})
