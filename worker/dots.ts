import { check, digest, type Agent, type Row } from './core.ts'
import type { ProtectedStore } from './storage.ts'
import { dotsCallbackHost } from '../dashboard/presets.js'

export const dotsReturn = (uri: string) =>
  /^https:\/\/chatgpt\.com\/(?:connector_platform_oauth_redirect|connector\/oauth\/[A-Za-z0-9_-]+)$/.test(
    uri,
  )

export function dotsTarget(agent: Pick<Agent, 'platform' | 'wake'>, config: Row, url: URL) {
  return (
    agent.platform === 'chatgpt' &&
    agent.wake === 'events' &&
    config.profile === 'chatgpt' &&
    config.urls?.length === 0 &&
    url.origin === 'https://' + dotsCallbackHost
  )
}

// The OAuth grant remains responsible for all of its individual task URLs.
// A later sign-in cannot inherit a live subscription or replace manual URLs.
export async function canConnectDots(db: ProtectedStore, id: string) {
  const agent = await db.one<Agent & { subscribed: number }>(
    `SELECT a.*, EXISTS (SELECT 1 FROM subscriptions s WHERE s.agent=a.id AND s.expires>?) subscribed
     FROM agents a WHERE a.id=? AND a.enabled=1 AND a.platform='chatgpt' AND a.wake='events'`,
    Date.now(),
    id,
  )
  if (!agent) return
  const config = await db.config(agent)
  if (config.profile !== 'chatgpt' || config.urls?.length !== 0) return
  if (agent.subscribed && (!config.eventGrant || (await activeEventGrant(db, id, config.eventGrant))))
    return
  return config
}

export async function reconnectDots(
  db: ProtectedStore,
  stmts: D1PreparedStatement[],
  id: string,
  redirect: string,
  scope: string,
  family: string,
) {
  check(
    dotsReturn(redirect) && scope.split(' ').includes('events'),
    'Dots Events authorization required',
  )
  const config = await canConnectDots(db, id)
  check(config, 'Keep the current callback settings and retry')
  config.eventGrant = await digest(family)
  // Revoke any abandoned lease before rebinding so an old receiver cannot
  // inherit authorization from a later sign-in.
  stmts.push(
    db.sql('DELETE FROM subscriptions WHERE agent=?', id),
    db.sql(
      `UPDATE deliveries SET status='cancelled',burst_id=NULL WHERE recipient=? AND subscription IS NOT NULL AND status IN ('pending','coalesced','held')`,
      id,
    ),
    db.sql(
      'UPDATE agents SET config=? WHERE id=?',
      await db.seal('agents.config', id, JSON.stringify(config)),
      id,
    ),
    db.audit('owner', 'events.authorize', id),
  )
}

export async function activeEventGrant(db: ProtectedStore, agent: string, grant: string) {
  const rows = await db.all(
    `SELECT DISTINCT family FROM credentials WHERE agent=? AND family IS NOT NULL
     AND kind IN ('access','refresh') AND used=0 AND expires>? AND instr(' '||scopes||' ',' events ')>0`,
    agent,
    Date.now(),
  )
  for (const row of rows) if ((await digest(row.family)) === grant) return true
  return false
}
