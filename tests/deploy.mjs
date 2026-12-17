import { execFile } from 'node:child_process'
import assert from 'node:assert/strict'
import { promisify } from 'node:util'
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { unstable_dev } from 'wrangler'

const root = process.cwd()
const cli = resolve('cli/index.mjs')
const wrangler = resolve('node_modules/wrangler/bin/wrangler.js')
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: 'true' }
const run = async (cwd, script, args, extra = {}) =>
  (
    await promisify(execFile)(process.execPath, [script, ...args], {
      cwd,
      env: { ...env, ...extra },
      windowsHide: true,
      timeout: 60000,
    })
  ).stdout
mkdirSync('dist', { recursive: true })
const temp = mkdtempSync(resolve('dist', 'deploy-'))
const dir = join(temp, '.holobus')
await run(temp, cli, ['init', '--scaffold'])
const secrets = JSON.parse(readFileSync(join(dir, 'secrets.json'), 'utf8'))
const example = readFileSync('.dev.vars.example', 'utf8').trim().split(/\r?\n/)
assert.deepEqual(example, ['ADMIN_TOKEN=', 'STORAGE_KEY='])
assert.ok(secrets.ADMIN_TOKEN && secrets.STORAGE_KEY && secrets.STORAGE_KEY !== secrets.ADMIN_TOKEN)
const local = resolve('scripts/local.mjs')
await run(temp, local, [])
const first = readFileSync(join(temp, '.dev.vars'), 'utf8')
await run(temp, local, [])
assert.equal(readFileSync(join(temp, '.dev.vars'), 'utf8'), first)
assert.ok(!first.includes(secrets.ADMIN_TOKEN))
await run(dir, wrangler, ['d1', 'migrations', 'apply', 'DB', '--local'])
await run(dir, wrangler, ['deploy', '--dry-run', '--secrets-file', 'secrets.json'])
process.chdir(dir)
let worker
try {
  worker = await unstable_dev('worker/index.ts', {
    local: true,
    ip: '127.0.0.1',
    port: 0,
    config: 'wrangler.toml',
    persist: true,
    vars: secrets,
    logLevel: 'error',
    experimental: { disableExperimentalWarning: true, watch: false },
  })
  const origin = 'http://127.0.0.1:' + worker.port
  for (const [path, content] of Object.entries({
    '/': 'text/html',
    '/app.js': 'javascript',
    '/consent.js': 'javascript',
    '/ui.js': 'javascript',
    '/icons.js': 'javascript',
    '/logo.svg': 'image/svg',
    '/geist.woff2': 'font/woff2',
    '/style.css': 'text/css',
  })) {
    const res = await fetch(origin + path)
    assert.equal(res.status, 200, path)
    assert.ok(res.headers.get('content-type')?.includes(content), path + ' MIME type')
    assert.match(res.headers.get('content-security-policy'), /default-src 'self'/)
    await res.arrayBuffer()
  }
  const fake = await fetch(origin + '/secrets.json')
  assert.equal(fake.status, 404)
  const auth = { HOLOBUS_URL: origin, HOLOBUS_ADMIN_TOKEN: secrets.ADMIN_TOKEN }
  const agents = []
  for (const [id, task] of [
    ['writer', 'Edit drafts'],
    ['research', 'Check claims'],
    ['archive', 'Find records'],
  ]) {
    const agent = JSON.parse(await run(temp, cli, ['agent', 'add', id, '--ask', task], auth))
    assert.equal(agent.mcp, origin + '/mcp')
    agents.push(agent)
  }
  const post = async (i, name, args = {}) => {
    const res = await fetch(agents[i].mcp, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + agents[i].token,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    })
    assert.equal(res.status, 200)
    const rpc = await res.json()
    assert.ok(rpc.result?.structuredContent, name + ' failed')
    return rpc.result.structuredContent
  }
  for (const [i, agent] of agents.entries()) {
    const directory = await post(i, 'list_agents')
    assert.equal(directory.self, agent.id)
    assert.equal(directory.agents.filter((a) => a.can_send && a.can_reply).length, 2)
  }
  const first = await post(0, 'send_message', { to: 'research', body: 'Verify this claim.' })
  assert.equal((await post(1, 'read_inbox')).messages[0].message_id, first.message_id)
  await post(1, 'reply_thread', { thread_id: first.thread_id, body: 'Checked.' })
  await post(1, 'ack_message', { message_id: first.message_id })
  const reply = (await post(0, 'read_inbox')).messages[0]
  assert.equal(reply.content.body, 'Checked.')
  await post(0, 'ack_message', { message_id: reply.message_id })
  console.log(
    'Wrangler passed · local keys, scaffold, D1 migrations, dry-run deploy, assets, automatic network, MCP round trip',
  )
} finally {
  await worker?.stop()
  process.chdir(root)
}
