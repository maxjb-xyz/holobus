import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFileSync, existsSync, mkdtempSync, mkdirSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { admin, boot } from './runtime.mjs'
import { seal, generate, open } from '../cli/crypto.mjs'

test('packaged CLI scaffold, agent commands and official MCP SDK interoperate', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const { origin } = await bus.mf.ready
  const bin = resolve('cli/index.mjs')
  mkdirSync('dist', { recursive: true })
  const cwd = mkdtempSync(resolve('dist', 'cli-'))
  async function cli(...args) {
    const { stdout } = await promisify(execFile)(process.execPath, [bin, ...args], {
      cwd,
      env: { ...process.env, HOLOBUS_URL: origin, HOLOBUS_ADMIN_TOKEN: admin },
    })
    return stdout
  }
  const file = (f) => join(cwd, '.holobus', f)
  await cli('init', '--scaffold', '--name', 'holobus-ci')
  assert.match(readFileSync(file('wrangler.toml'), 'utf8'), /database_name = "holobus-ci"/)
  assert.ok(existsSync(file('worker/migrations/0001_bus.sql')))
  assert.ok(existsSync(file('dashboard/index.html')))
  const first = readFileSync(file('secrets.json'), 'utf8')
  assert.notEqual(JSON.parse(first).ADMIN_TOKEN, JSON.parse(first).STORAGE_KEY)
  await assert.rejects(cli('storage-init'), /already exists/)
  assert.match(await cli('seal-storage'), /Encrypted 0 legacy fields/)
  await cli('init', '--scaffold')
  assert.equal(readFileSync(file('secrets.json'), 'utf8'), first)
  const { token, mcp } = JSON.parse(
    await cli('agent', 'add', 'cli', '--wake', 'mailbox', '--role', 'Author'),
  )
  assert.equal(mcp, origin + '/mcp')
  const peer = JSON.parse(await cli('agent', 'add', 'peer', '--ask', 'Proofreading'))
  await cli('routes', 'cli', 'peer')
  assert.equal(JSON.parse(await cli('agent', 'list')).length, 2)
  const client = new Client({ name: 'holobus-tests', version: '1.0.0' })
  const transport = new StreamableHTTPClientTransport(new URL(mcp), {
    requestInit: { headers: { Authorization: 'Bearer ' + token } },
  })
  try {
    await client.connect(transport)
    assert.equal((await client.listTools()).tools.length, 6)
    const agents = await client.callTool({ name: 'list_agents', arguments: {} })
    assert.equal(agents.structuredContent.agents.find((a) => a.id === 'peer').ask_when, 'Proofreading')
    const secret = generate()
    const body = seal(secret, 'pair', 'private draft')
    const result = await client.callTool({ name: 'send_message', arguments: { to: 'peer', body } })
    assert.ok(result.structuredContent.message_id)
    const inbox = await bus.tool(peer.token, 'read_inbox')
    assert.ok(!JSON.stringify(inbox).includes('private draft'))
    assert.equal(open(secret, inbox.messages[0].content.body), 'private draft')
    assert.equal(
      (await bus.db.prepare("SELECT COUNT(*) n FROM messages WHERE body LIKE '%private draft%'").first())
        .n,
      0,
    )
  } finally {
    await client.close()
  }
  await cli('agent', 'revoke', 'cli')
  assert.equal((await bus.request('/mcp', token, {})).status, 401)
})
