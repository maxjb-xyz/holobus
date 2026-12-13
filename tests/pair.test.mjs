import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { boot, admin } from './runtime.mjs'

test('CLI pair creates two scoped identities with working mailboxes, no owner action between turns', async (t) => {
  const bus = await boot({ storageKey: randomBytes(32).toString('hex') })
  t.after(bus.close)
  const origin = (await bus.mf.ready).origin
  const pair = async (...args) =>
    JSON.parse(
      (
        await promisify(execFile)(process.execPath, ['cli/index.mjs', 'pair', ...args], {
          env: { ...process.env, HOLOBUS_URL: origin, HOLOBUS_ADMIN_TOKEN: admin },
        })
      ).stdout,
    )
  const {
    mcp,
    agents: [a, b],
  } = await pair('writer', 'research', '--second-ask', 'Verify a claim with a primary source')
  assert.equal(mcp, origin + '/mcp')
  assert.notEqual(a.token, b.token)
  const peer = (await bus.tool(a.token, 'list_agents')).agents.find((x) => x.id === b.id)
  assert.equal(peer.can_send, true)
  assert.equal(peer.can_reply, true)
  assert.equal(peer.review, 0)
  const init = await bus.rpc(a.token, 'initialize', { protocolVersion: '2025-11-25' })
  assert.match(init.result.instructions, /research — Verify a claim with a primary source/)
  assert.equal(
    (await bus.api('state')).agents.find((x) => x.id === 'writer').brief,
    init.result.instructions,
  )
  assert.equal((await bus.rpc(a.token, 'tools/list')).result.tools.length, 5)
  const req = await bus.tool(a.token, 'send_message', { to: b.id, body: 'Please check this claim.' })
  assert.equal(req.needs_human, false)
  assert.equal((await bus.tool(b.token, 'read_inbox')).messages[0].message_id, req.message_id)
  const res = await bus.tool(b.token, 'reply_thread', { thread_id: req.thread_id, body: 'Checked.' })
  await bus.tool(b.token, 'ack_message', { message_id: req.message_id })
  assert.equal((await bus.tool(a.token, 'read_inbox')).messages[0].message_id, res.message_id)
  await bus.tool(a.token, 'ack_message', { message_id: res.message_id })
  assert.equal(
    (await bus.api('state')).agents.every((x) => x.unread === 0),
    true,
  )
  const again = await pair('writer', 'claude', '--existing', 'writer', '--oauth', 'claude')
  assert.deepEqual(again.agents, [{ id: 'writer', existing: true }, { id: 'claude' }])
  assert.equal((await bus.tool(a.token, 'list_agents')).agents.filter((x) => x.can_send).length, 2)
})
test('server instructions use current permissions, exclude peer messages and respect scopes', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const writer = await bus.add('writer')
  const reader = await bus.add('reader', { scopes: 'read ack' })
  const peer = await bus.add('verifier', { role: 'Confirm a number' })
  await bus.routes('verifier', 'writer', 'reader')
  await bus.routes('reader', 'verifier')
  await bus.tool(peer, 'send_message', { to: 'writer', body: 'UNTRUSTED_PEER_TEXT' })
  await bus.api('routes', {
    id: 'writer',
    to: ['verifier'],
    policies: { verifier: { review: true, handoff: 'Request only the citation.' } },
  })
  const discovery = async (token) =>
    (await bus.rpc(token, 'server/discover', {}, { 'MCP-Protocol-Version': '2026-07-28' })).result
      .instructions
  const brief = await discovery(writer)
  assert.match(brief, /verifier \[owner approval required\] — Request only the citation/)
  assert.doesNotMatch(brief, /UNTRUSTED_PEER_TEXT/)
  assert.doesNotMatch(await discovery(reader), /verifier|list_agents|Confirm a number/)
  await bus.routes('writer')
  assert.doesNotMatch(await discovery(writer), /verifier/)
})
test('pair is owner-only, additive, atomic and cannot overwrite a route policy or token', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const writer = await bus.add('writer')
  const peer = await bus.add('peer')
  const existing = [
    { id: 'writer', existing: true },
    { id: 'peer', existing: true },
  ]
  assert.equal((await bus.request('/api/pair', peer, { agents: existing })).status, 401)
  await bus.api('pair', { agents: [{ id: 'other' }, { id: 'writer' }] }, 409)
  await bus.api('pair', { agents: [{ id: 'new' }, { id: 'new' }] }, 400)
  await bus.api('pair', { agents: [{ id: 'third' }, { id: 'fourth', platform: 'unknown' }] }, 400)
  await bus.api('pair', { agents: [{ id: 'first' }, { id: 'second', existing: true }] }, 409)
  assert.equal((await bus.api('state')).agents.length, 2)
  await bus.api('routes', {
    id: 'writer',
    to: ['peer'],
    policies: { peer: { review: true, handoff: 'Only check claims' } },
  })
  const paired = await bus.api('pair', { agents: existing })
  assert.deepEqual(paired.agents, existing)
  const route = (await bus.tool(writer, 'list_agents')).agents.find((x) => x.id === 'peer')
  assert.equal(route.handoff, 'Only check claims')
  assert.equal(route.review, 1)
  assert.equal((await bus.tool(peer, 'list_agents')).self, 'peer')
  await bus.api('disable', { id: 'peer' })
  await bus.api('pair', { agents: existing }, 409)
})
test('button deployment accepts 32-byte hex secrets and rejects a bad key at unlock', async (t) => {
  const invalid = await boot({ storageKey: 'invalid' })
  t.after(invalid.close)
  await invalid.api('state', undefined, 503)
  const good = await boot({ storageKey: randomBytes(32).toString('hex') })
  t.after(good.close)
  const { agents } = await good.api('pair', {
    agents: [
      { id: 'dots', platform: 'chatgpt', static: false, wake: 'events', config: { profile: 'chatgpt' } },
      { id: 'hermes', platform: 'hermes' },
    ],
  })
  assert.equal(agents[0].token, undefined)
  assert.ok(agents[1].token)
  const snapshot = await good.api('state')
  assert.equal(snapshot.agents.find((x) => x.id === 'dots').platform, 'chatgpt')
  assert.equal(snapshot.agents.find((x) => x.id === 'dots').config.profile, 'chatgpt')
})
