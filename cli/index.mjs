#!/usr/bin/env node
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { spawnSync } from 'node:child_process'
import { generate, seal, open } from './crypto.mjs'
import { connectorFor, platforms, recommended } from '../dashboard/presets.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const dir = resolve('.holobus')
const file = (name) => join(dir, name)
const read = (name) => readFileSync(file(name), 'utf8')
const write = (name, data) => writeFileSync(file(name), data, { mode: 0o600 })
const output = (value) => console.log(JSON.stringify(value, null, 2))
const help = `Holobus · a private MCP bus on your Cloudflare account

  holobus init [--name worker-name] [--scaffold] [--database-id uuid]
  holobus deploy
  holobus relay                             Run the optional pinned webhook relay
  holobus agent add <name> [--wake mailbox|events|grok|hermes|openclaw]
     [--role "specialty"] [--ask "when to delegate"] [--oauth-only | --bearer]
     [--preset dots|duet|grok-bot|hermes|openclaw|mcp]
     [--profile sep|chatgpt] [--url https://endpoint/path] [--scopes "read ack"]
     [--format routine|standard|custom]
     [--only a,b | --except a,b | --none]
  holobus agent presets                      Show connection defaults and how agents read mail
  holobus agent list
  holobus agent rotate|revoke|enable|disable <name>
  holobus contacts <name> [--all | --only a,b | --except a,b | --none]
  holobus url                               Print just the MCP URL to paste into each bot
  holobus dashboard                         Show owner URL and token
  holobus keygen | seal [--kid key-id] | open

Add the MCP URL in your bot and select OAuth to join automatically.
New agents can message all current and future agents by default.
Contacts apply in both directions. Each agent’s restrictions stay in effect.
--preset chooses authentication and wake settings. Override with --wake mailbox
to skip webhook setup. Set HOLOBUS_WAKE_SECRET for a webhook, HOLOBUS_KEY for seal/open.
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
    throw new Error('Missing Worker secrets. Restore the original secrets from backup.')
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
  console.log(
    'Add ' +
      url +
      '/mcp in each bot and choose OAuth.\nUse holobus dashboard to reveal your owner token.',
  )
}
function workerOrigin() {
  const url = new URL(process.env.HOLOBUS_URL || read('origin').trim())
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))
  )
    throw new Error('Use HTTPS outside localhost')
  return url.origin
}
function connection() {
  const url = workerOrigin()
  const token = process.env.HOLOBUS_ADMIN_TOKEN || JSON.parse(read('secrets.json')).ADMIN_TOKEN
  return { url, token }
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
    'preset',
    'platform',
    'only',
    'except',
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
      bearer: { type: 'boolean' },
      all: { type: 'boolean' },
      none: { type: 'boolean' },
      scaffold: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (!cmd || opt.help) return console.log(help)
  const modes = ['all', 'none', 'only', 'except'].filter((key) => opt[key] !== undefined)
  if (modes.length > 1 || (modes.length && !(cmd === 'contacts' || (cmd === 'agent' && sub === 'add'))))
    throw new Error('Use a single contact option with agent add or contacts.')
  const mode = modes[0]
  const selected = mode === 'only' || mode === 'except' ? opt[mode].split(',').map((s) => s.trim()) : []
  if (selected.some((id) => !id)) throw new Error('Specify comma-separated agent names.')
  const contacts = mode
    ? {
        default: mode === 'only' || mode === 'none' ? 'none' : 'both',
        rules: selected.map((id) => ({ id, access: mode === 'only' ? 'both' : 'none' })),
      }
    : undefined
  if (cmd === 'init') return init(opt)
  if (cmd === 'deploy') return deploy()
  if (cmd === 'relay') return (await import('./relay.mjs')).startRelay()
  if (cmd === 'url') return console.log(workerOrigin() + '/mcp')
  if (cmd === 'dashboard') return output(connection())
  if (cmd === 'keygen') return console.log(generate())
  if (cmd === 'seal')
    return output(seal(process.env.HOLOBUS_KEY, opt.kid || 'default', readFileSync(0, 'utf8')))
  if (cmd === 'open')
    return process.stdout.write(open(process.env.HOLOBUS_KEY, JSON.parse(readFileSync(0, 'utf8'))))
  if (cmd === 'contacts' && sub && !id) {
    if (contacts) return output(await admin('contacts', { id: sub, contacts }))
    const agent = (await admin('state')).agents.find((a) => a.id === sub)
    if (!agent) throw new Error('Unknown agent')
    return output(agent.contacts)
  }
  if (cmd === 'agent' && sub === 'presets')
    return output(
      Object.values(platforms).map(({ preset, name, host, auth, wake }) => ({
        preset,
        name,
        host,
        auth,
        wake,
        retrieval: 'read_inbox',
      })),
    )
  if (cmd === 'agent' && sub === 'list') return output((await admin('state')).agents)
  if (
    cmd === 'agent' &&
    id &&
    !rest.length &&
    ['add', 'rotate', 'revoke', 'disable', 'enable'].includes(sub)
  ) {
    if (opt['oauth-only'] && opt.bearer) throw new Error('Choose --oauth-only or --bearer.')
    if (opt.platform !== undefined && opt.preset !== undefined)
      throw new Error('Choose one preset with --preset.')
    const selectedPreset = opt.preset ?? opt.platform
    const platform = connectorFor(selectedPreset)
    if (selectedPreset !== undefined && !platform)
      throw new Error('Unknown preset. Run holobus agent presets to list the choices.')
    const { url, host, header, prefix, encoding, role, ask, scopes } = opt
    const preset = platform && recommended(platform)
    const wake = opt.wake ?? preset?.wake ?? 'mailbox'
    const bearer = opt['oauth-only'] ? false : (opt.bearer ?? preset?.auth !== 'oauth')
    const hook = sub === 'add' && ['grok', 'hermes', 'openclaw'].includes(wake)
    if (hook && (!url || !process.env.HOLOBUS_WAKE_SECRET))
      throw new Error('Set --url and HOLOBUS_WAKE_SECRET for the webhook or choose --wake mailbox.')
    if (sub === 'add' && !bearer && scopes)
      throw new Error('OAuth scopes are chosen during consent. Use --bearer for --scopes.')
    return output(
      await admin(sub, {
        id,
        contacts,
        platform,
        wake,
        role,
        ask_when: ask,
        scopes,
        static: bearer,
        config: {
          url,
          host,
          profile: opt.profile,
          format: opt.format,
          header,
          prefix,
          encoding,
          secret: hook ? process.env.HOLOBUS_WAKE_SECRET : undefined,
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
