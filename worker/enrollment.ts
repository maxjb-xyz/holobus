import { check, digest, name, object, type Row } from './core.ts'
import type { ProtectedStore } from './storage.ts'
import { dotsReturn, canConnectDots } from './dots.ts'
import { stageAgent } from './agents.ts'
import { platforms } from '../dashboard/presets.js'

// These rules are for browser returns only. A client name is an unverified
// compatibility hint. It never identifies an existing agent or permits a wake.
export function localClient(uri: string, label: string) {
  if (uri === 'http://localhost:8787/callback') return 'grok'
  const match = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):([1-9]\d{3,4})(\/[a-z/]+)$/.exec(uri)
  if (!match || Number(match[2]) < 1024 || Number(match[2]) > 65535) return
  if (/^Hermes( Agent)?( MCP)?$/i.test(label) && match[3] === '/callback') return 'hermes'
  if (/^OpenClaw( MCP)?$/i.test(label) && ['/oauth/mcp/callback', '/oauth/callback'].includes(match[3]))
    return 'openclaw'
}

export function suggestedPlatform(label: string, redirect: string) {
  const local = localClient(redirect, label)
  if (local) return local
  const { hostname } = new URL(redirect)
  if (hostname === 'chatgpt.com') return 'chatgpt'
  if (hostname === 'claude.ai' || hostname === 'claude.com') return 'claude'
  if (hostname === 'grok.com' || hostname === 'bot.grok.com') return 'grok'
  if (/\b(openclaw|open claw)\b/i.test(label)) return 'openclaw'
  if (/\bhermes\b/i.test(label)) return 'hermes'
  if (/\b(grok|grokbot)\b/i.test(label)) return 'grok'
  if (/\b(claude|duet|anthropic)\b/i.test(label)) return 'claude'
  if (/\b(chatgpt|dots|openai)\b/i.test(label)) return 'chatgpt'
  return 'mcp'
}

// Called inside the bus writer, after PKCE, redirect, owner and scope checks.
// Never merge a self-registered client into a live identity on a name match.
export async function enroll(
  db: ProtectedStore,
  stmts: D1PreparedStatement[],
  value: unknown,
  suggested: string,
  client: string,
  redirect: string,
  scope: string,
  family: string,
) {
  const input = object(value)
  check(
    Object.keys(input).every((k) =>
      ['id', 'platform', 'ask_when', 'separate', 'linkEvents', 'hook', 'eventsUrl'].includes(k),
    ),
    'Invalid setup option',
  )
  const app = input.platform ?? suggested
  check(typeof app === 'string' && Object.hasOwn(platforms, app), 'Unknown platform')
  const preset = platforms[app as keyof typeof platforms]
  const id = name(input.id ?? (app === 'mcp' ? 'agent' : preset.preset))
  if (input.separate !== true) {
    const choices = await db.all(
      `SELECT id,platform,wake,enabled FROM agents
       WHERE id=? OR platform=? OR id IN (
         SELECT agent FROM credentials WHERE client=? AND expires>? AND used=0
       ) ORDER BY id=? DESC, id`,
      id,
      app,
      client,
      Date.now(),
      id,
    )
    if (choices.length) {
      if (dotsReturn(redirect)) {
        for (const choice of choices) {
          if (
            choice.enabled &&
            choice.platform === 'chatgpt' &&
            choice.wake === 'events' &&
            (await canConnectDots(db, choice.id))
          )
            choice.canLinkEvents = true
        }
      }
      const taken = new Set((await db.all('SELECT id FROM agents')).map((a) => a.id))
      let next = id
      for (let n = 2; taken.has(next); n++) {
        const suffix = '-' + n
        next = id.slice(0, 40 - suffix.length) + suffix
      }
      return { choices, next }
    }
  }

  // Only owner form fields can supply a receiver. Never reuse the OAuth
  // redirect, registration metadata or the connector's access token for wakes.
  const permissions = scope.split(' ')
  const events = permissions.includes('events')
  check(!events || !['grok', 'claude'].includes(app), 'Events unavailable for this agent')
  check(!input.eventsUrl || events, 'Enable Events to approve a callback')
  let wake = events ? 'events' : 'mailbox'
  let config: Row = input.eventsUrl ? { url: input.eventsUrl } : {}
  if (input.hook !== undefined) {
    check(
      permissions.includes('read') && !events && ['grok', 'hermes', 'openclaw'].includes(app),
      'Invalid webhook choice',
    )
    const hook = object(input.hook)
    wake = app
    config = { url: hook.url, secret: hook.secret }
  }
  const linkEvents =
    input.linkEvents === true && events && !input.eventsUrl && app === 'chatgpt' && dotsReturn(redirect)
  await stageAgent(
    db,
    stmts,
    { id, platform: app, wake, config, ask_when: input.ask_when },
    Date.now(),
    linkEvents ? await digest(family) : undefined,
  )
  return { id }
}
