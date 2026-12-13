#!/usr/bin/env node
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { spawnSync } from 'node:child_process'
import { generate, seal, open } from './crypto.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const dir = resolve('.holobus')
const file = (name) => join(dir, name)
const read = (name) => readFileSync(file(name), 'utf8')
const write = (name, data) => writeFileSync(file(name), data, { mode: 0o600 })
const output = (value) => console.log(JSON.stringify(value, null, 2))
const help = `Holobus · a private MCP bus on your Cloudflare account

  holobus init [--name worker-name] [--scaffold] [--database-id uuid]
  holobus deploy
  holobus storage-init                      Add a key to an old scaffold
  holobus seal-storage                      Encrypt legacy D1 records on the Worker
  holobus relay                             Run the optional pinned webhook relay
  holobus pair <first> <second>             Allow both agents to message and reply
     [--oauth name] [--existing name]       Repeat either flag for both agents
     [--first-ask "task"] [--second-ask "task"]
  holobus agent add <name> [--wake mailbox|events|grok|hermes|openclaw]
     [--role "specialty"] [--ask "when to delegate"] [--oauth-only]
     [--platform mcp|chatgpt|claude|hermes|openclaw|grok]
     [--profile sep|chatgpt] [--url https://endpoint/path] [--scopes "read ack"]
  holobus agent list
  holobus agent rotate|revoke|enable|disable <name>
  holobus routes <sender> [recipient ...]   Replace outgoing allowlist
  holobus dashboard                         Show owner URL and token
  holobus keygen | seal [--kid key-id] | open

Use HOLOBUS_WAKE_SECRET for webhook credentials, HOLOBUS_KEY for seal/open.
Run from the initialization directory, or set HOLOBUS_URL and HOLOBUS_ADMIN_TOKEN.`

function wrangler(...args) {
  const pkg = createRequire(import.meta.url).resolve('wrangler/package.json')
  const result = spawnSync(process.execPath, [join(dirname(pkg), 'bin/wrangler.js'), ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, CI: 'true', NO_COLOR: '1', WRANGLER_SEND_METRICS: 'false' },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  if (result.error) throw result.error
  process.stderr.write(result.stdout)
  if (result.status !== 0)
    throw new Error(
      'Wrangler ' +
        args[0] +
        ' failed. Check Cloudflare login and permissions. Your scaffold is preserved.',
    )
  return result.stdout
}
const placeholder = '00000000-0000-0000-0000-000000000000'
function init(opt) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (!existsSync(file('.gitignore'))) write('.gitignore', '*\n')
  const name = opt.name || 'holobus-' + generate().slice(0, 8).toLowerCase().replaceAll('_', 'x')
  if (!/^[a-z][a-z0-9-]{0,49}$/.test(name)) throw new Error('Invalid Worker name')
  const fresh = !existsSync(file('wrangler.toml'))
  if (fresh) {
    for (const source of ['worker', 'dashboard'])
      cpSync(join(root, source), file(source), { recursive: true, force: false, errorOnExist: true })
    write(
      'wrangler.toml',
      readFileSync(join(root, 'wrangler.toml'), 'utf8').replaceAll('= "holobus"', '= "' + name + '"'),
    )
  }
  if (!existsSync(file('secrets.json'))) {
    if (!fresh) throw new Error('Missing secrets.json. Restore the original from backup.')
    write('secrets.json', JSON.stringify({ ADMIN_TOKEN: generate(), STORAGE_KEY: generate() }))
  }
  if (opt['database-id']) setDatabase(opt['database-id'])
  if (opt.scaffold) console.log('Scaffold ready in ' + dir + '. Run holobus deploy when ready.')
  else deploy()
}
function setDatabase(uuid) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(uuid) || uuid === placeholder)
    throw new Error('Invalid D1 ID')
  const config = read('wrangler.toml')
  if (!config.includes(placeholder))
    throw new Error('D1 already configured. Review .holobus/wrangler.toml.')
  write('wrangler.toml', config.replace(placeholder, uuid))
}
function deploy() {
  const config = read('wrangler.toml')
  const secrets = JSON.parse(read('secrets.json'))
  if (!secrets.ADMIN_TOKEN || !secrets.STORAGE_KEY)
    throw new Error(
      'Missing Worker secrets. Restore from backup or run storage-init for a pre-encryption upgrade.',
    )
  for (const binding of ['MCP_LIMIT', 'OWNER_FAILURE_LIMIT', 'REGISTER_LIMIT', 'TOKEN_LIMIT'])
    if (!config.includes(binding))
      throw new Error(
        'Missing rate limit binding ' + binding + '. Update .holobus/wrangler.toml before deploying.',
      )
  if (config.includes(placeholder)) {
    const db = config.match(/database_name\s*=\s*"([\w-]+)"/)?.[1]
    if (!db) throw new Error('Missing database name')
    const result = wrangler('d1', 'create', db, '--no-update-config')
    const id = result.match(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i)?.[0]
    if (!id)
      throw new Error(
        'Set database_id in .holobus/wrangler.toml from the output above, then run holobus deploy',
      )
    setDatabase(id)
  }
  wrangler('d1', 'migrations', 'apply', 'DB', '--remote')
  const log = wrangler('deploy', '--secrets-file', 'secrets.json')
  const url = log.match(/https:\/\/[a-z0-9.-]+\.workers\.dev\b/i)?.[0]
  if (!url) throw new Error('Set HOLOBUS_URL to your deployed Worker origin')
  write('origin', url)
  console.log('Dashboard: ' + url + '\nUse holobus dashboard to reveal your owner token.')
}
function connection() {
  const url = new URL(process.env.HOLOBUS_URL || read('origin').trim())
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))
  )
    throw new Error('Use HTTPS outside localhost')
  const token = process.env.HOLOBUS_ADMIN_TOKEN || JSON.parse(read('secrets.json')).ADMIN_TOKEN
  return { url: url.origin, token }
}
async function admin(action, body) {
  const { url, token } = connection()
  const res = await fetch(url + '/api/' + action, {
    method: body ? 'POST' : 'GET',
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error_description || data.error || 'Request failed')
  return data
}

async function main() {
  const strings = [
    'name',
    'platform',
    'first-ask',
    'second-ask',
    'database-id',
    'wake',
    'url',
    'host',
    'profile',
    'format',
    'header',
    'prefix',
    'encoding',
    'role',
    'ask',
    'scopes',
    'kid',
  ]
  const {
    values: opt,
    positionals: [cmd, sub, id, ...rest],
  } = parseArgs({
    allowPositionals: true,
    options: {
      ...Object.fromEntries(strings.map((s) => [s, { type: 'string' }])),
      'oauth-only': { type: 'boolean' },
      oauth: { type: 'string', multiple: true, default: [] },
      existing: { type: 'string', multiple: true, default: [] },
      scaffold: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (!cmd || opt.help) return console.log(help)
  if (cmd === 'init') return init(opt)
  if (cmd === 'deploy') return deploy()
  if (cmd === 'relay') return (await import('./relay.mjs')).startRelay()
  if (cmd === 'storage-init') {
    const secrets = JSON.parse(read('secrets.json'))
    if (secrets.STORAGE_KEY) throw new Error('STORAGE_KEY already exists. Refusing to replace it.')
    if (!secrets.ADMIN_TOKEN) throw new Error('Missing ADMIN_TOKEN. Restore secrets.json from backup.')
    write('secrets.json', JSON.stringify({ ...secrets, STORAGE_KEY: generate() }))
    return console.log('Storage key added. Back up .holobus/secrets.json securely before deploying.')
  }
  if (cmd === 'seal-storage') {
    let total = 0
    while (true) {
      const result = await admin('seal-storage', {})
      if (result.done) return console.log('Storage protected. Encrypted ' + total + ' legacy fields.')
      if (!Number.isSafeInteger(result.processed) || result.processed <= 0)
        throw new Error('Storage migration did not advance.')
      total += result.processed
      console.log('Encrypted ' + total + ' fields…')
    }
  }
  if (cmd === 'dashboard') return output(connection())
  if (cmd === 'keygen') return console.log(generate())
  if (cmd === 'seal')
    return output(seal(process.env.HOLOBUS_KEY, opt.kid || 'default', readFileSync(0, 'utf8')))
  if (cmd === 'open')
    return process.stdout.write(open(process.env.HOLOBUS_KEY, JSON.parse(readFileSync(0, 'utf8'))))
  if (cmd === 'pair') {
    const names = [sub, id]
    if (
      !sub ||
      !id ||
      rest.length ||
      [...opt.existing, ...opt.oauth].some((n) => !names.includes(n)) ||
      opt.oauth.some((n) => opt.existing.includes(n))
    )
      throw new Error('Use pair <first> <second> [--oauth name] [--existing name]')
    const agents = names.map((name, index) => {
      if (opt.existing.includes(name)) return { id: name, existing: true }
      const platform = ['hermes', 'openclaw', 'chatgpt', 'grok', 'claude'].includes(name) ? name : 'mcp'
      return {
        id: name,
        platform,
        ask_when: opt[index ? 'second-ask' : 'first-ask'],
        static: !opt['oauth-only'] && !opt.oauth.includes(name),
      }
    })
    return output(await admin('pair', { agents }))
  }
  if (cmd === 'routes' && sub)
    return output(await admin('routes', { id: sub, to: id ? [id, ...rest] : [] }))
  if (cmd === 'agent' && sub === 'list') return output((await admin('state')).agents)
  if (cmd === 'agent' && id && ['add', 'rotate', 'revoke', 'disable', 'enable'].includes(sub)) {
    const { wake = 'mailbox', url, host, header, prefix, encoding, role, ask, scopes } = opt
    return output(
      await admin(sub, {
        id,
        platform: opt.platform,
        wake,
        role,
        ask_when: ask,
        scopes,
        static: !opt['oauth-only'],
        config: {
          url,
          host,
          profile: opt.profile,
          format: opt.format,
          header,
          prefix,
          encoding,
          secret: process.env.HOLOBUS_WAKE_SECRET,
        },
      }),
    )
  }
  throw new Error(help)
}
main().catch((err) => {
  console.error(err.message)
  process.exitCode = 1
})
