import { check, name, str, type Agent, type Row } from './core.ts'
import type { ProtectedStore } from './storage.ts'
import { configure } from './wake.ts'
import { connectorFor, platforms, recommended, wakeDefaults } from '../dashboard/presets.js'

export function platform(p: Row, current?: Agent) {
  const value = p.platform ?? current?.platform
  if (value === undefined) {
    // Inferred names affect the display icon only. Presets are opt-in on the CLI.
    if (p.wake === 'mailbox') return connectorFor(p.id) ?? 'mcp'
    if (['grok', 'hermes', 'openclaw'].includes(p.wake)) return p.wake
    if (p.wake === 'events' && p.config?.profile === 'chatgpt') return 'chatgpt'
    return 'mcp'
  }
  check(typeof value === 'string' && Object.hasOwn(platforms, value), 'Unknown platform')
  return value
}

// Stage the same encrypted agent and audit entry for owner setup and OAuth.
// The caller commits them together with the chosen credential.
export async function stageAgent(
  db: ProtectedStore,
  stmts: D1PreparedStatement[],
  p: Row,
  now: number,
  eventGrant?: string,
) {
  const id = name(p.id)
  check(!(await db.one('SELECT id FROM agents WHERE id=?', id)), 'Name already registered', 409)
  const app = platform(p)
  const preset = p.platform ? recommended(app) : undefined
  const wake = p.wake ?? preset?.wake ?? 'mailbox'
  const configInput: Row = { ...(preset ? wakeDefaults(app, wake) : {}), ...p.config }
  if (
    wake === 'grok' &&
    !p.config?.format &&
    typeof configInput.secret === 'string' &&
    configInput.secret.startsWith('whsec_')
  )
    configInput.format = 'standard'
  const settings = configure(wake, configInput)
  if (eventGrant) settings.eventGrant = eventGrant
  const config = await db.seal('agents.config', id, JSON.stringify(settings))
  stmts.push(
    db.sql(
      'INSERT INTO agents(id,role,ask_when,wake,config,created,platform) VALUES(?,?,?,?,?,?,?)',
      id,
      p.role ? str(p.role, 200) : '',
      p.ask_when ? str(p.ask_when, 600) : '',
      wake,
      config,
      now,
      app,
    ),
    db.audit('owner', 'add', id),
  )
  return { id, wake, preset }
}
