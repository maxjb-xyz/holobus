import {
  adapters,
  base64,
  check,
  digest,
  equalSecret,
  encode,
  Fault,
  iso,
  limited,
  number,
  object,
  random,
  Store,
  str,
  type Agent,
  type Row,
  type Write,
} from './core.ts'
import type { ProtectedStore } from './storage.ts'
import { activeEventGrant, dotsTarget } from './dots.ts'
import { wrapWake } from './relay-wire.js'

export const eventName = 'inbox.message'
const string = { type: 'string' }
export const descriptor = {
  name: eventName,
  description:
    'New mail. Drain read_inbox and acknowledge each handled message. Bursts may share a wake.',
  delivery: ['webhook'],
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  payloadSchema: {
    type: 'object',
    properties: { thread_id: string, message_id: string, sender_id: string },
    required: ['thread_id', 'message_id', 'sender_id'],
    additionalProperties: false,
  },
}
export function callback(raw: unknown) {
  let url: URL
  try {
    url = new URL(str(raw, 2048))
  } catch {
    throw new Fault('Invalid callback URL')
  }
  const host = url.hostname
  check(
    url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.href.includes('#') &&
      /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) &&
      !/\.(localhost|local|internal|lan|home|invalid|onion)$/.test(host),
    'Use a public HTTPS hostname on port 443',
  )
  return url
}
import { publicIP } from './address.js'
export { publicIP }
async function verifyDNS(host: string) {
  const addresses = await Promise.all(
    ['A', 'AAAA'].map(async (type) => {
      const response = await fetch(
        'https://cloudflare-dns.com/dns-query?name=' + host + '&type=' + type,
        {
          headers: { accept: 'application/dns-json' },
          redirect: 'manual',
          signal: AbortSignal.timeout(4000),
        },
      )
      check(response.ok, 'DNS lookup failed')
      const answer = JSON.parse(await limited(response))
      check(answer.Status === 0, 'DNS lookup failed')
      return (answer.Answer || [])
        .filter((a: Row) => a.type === 1 || a.type === 28)
        .map((a: Row) => a.data)
    }),
  )
  check(
    addresses.flat().length && addresses.flat().every(publicIP),
    'Callback must resolve only to public IPs',
  )
}
export function standardKey(secret: string) {
  check(/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(secret), 'Expected whsec_ and base64')
  let decoded: string
  try {
    decoded = atob(secret.slice(6))
  } catch {
    throw new Fault('Invalid webhook key')
  }
  check(
    decoded.length >= 24 && decoded.length <= 64 && btoa(decoded) === secret.slice(6),
    'Use 24–64 random bytes encoded as base64',
  )
  return Uint8Array.from(decoded, (c) => c.charCodeAt(0))
}
export function configure(wake: string, input: Row, previous: Row = {}): Row {
  check(adapters.includes(wake), 'Unknown wake mode')
  if (wake === 'mailbox') return {}
  if (wake === 'events') {
    const profile = input.profile === 'chatgpt' ? 'chatgpt' : 'sep'
    const entries = input.urls ?? (input.url ? [input.url] : [])
    check(Array.isArray(entries) && entries.length <= 4, 'Approve up to four callback URLs')
    const urls = [...new Set(entries.map((raw) => callback(raw).href))]
    if (input.host) {
      const host = str(input.host, 253).toLowerCase()
      check(
        urls.length && urls.every((raw) => new URL(raw).hostname === host),
        'Enter exact callback URLs, including paths. A hostname alone cannot approve callbacks.',
      )
    }
    return { urls, profile }
  }
  check(input.url, 'Enter a webhook URL or choose Mailbox')
  const url = callback(input.url)
  if (wake === 'hermes' && url.pathname === '/') url.pathname = '/webhooks/holobus'
  if (wake === 'openclaw' && url.pathname === '/') url.pathname = '/hooks/agent'
  if (!input.secret) {
    check(previous.secret, 'Enter a webhook key or choose Mailbox')
    check(url.href === previous.url, 'Provide a secret for the new destination')
    check(
      wake !== 'grok' || !input.format || input.format === previous.format,
      'Provide a new key when changing the Grok webhook type',
    )
  }
  let secret = str(input.secret || previous.secret, 512)
  const format = input.format ?? previous.format
  if (wake === 'grok' && format === 'routine') {
    secret = secret.trim().replace(/^(?:Authorization:\s*)?Bearer\s+/i, '')
    check(!secret.startsWith('whsec_'), 'Select Grok automation for a whsec_ signing secret')
  }
  check(
    secret.length >= 16 && !/[^!-~]/.test(secret) && !secret.startsWith('hb_'),
    'Expected a dedicated webhook secret (16+ printable characters)',
  )
  if (wake === 'hermes') standardKey(secret)
  if (wake === 'openclaw') {
    check(url.pathname === '/hooks/agent', 'OpenClaw requires /hooks/agent')
    return {
      url: url.href,
      secret,
      header: input.header === 'x-openclaw-token' ? input.header : 'Authorization',
    }
  }
  if (wake === 'grok') {
    check(
      format === undefined || ['routine', 'standard', 'custom', 'auto'].includes(format),
      'Unknown Grok webhook type',
    )
    if (format === 'routine') return { url: url.href, secret, format }
    if (format === 'standard' || (secret.startsWith('whsec_') && format !== 'custom')) {
      standardKey(secret)
      return { url: url.href, secret, format: 'standard' }
    }
    const header = str(input.header || 'X-Hub-Signature-256', 64)
    const prefix = input.prefix ?? 'sha256='
    check(
      /^x-[a-z0-9-]+$/i.test(header) &&
        header.toLowerCase() !== 'x-holobus-timestamp' &&
        /^[\w=,.-]{0,32}$/.test(prefix),
      'Invalid signature options',
    )
    return {
      url: url.href,
      secret,
      format: 'custom',
      header,
      prefix,
      encoding: input.encoding === 'base64' ? 'base64' : 'hex',
    }
  }
  return { url: url.href, secret }
}
async function hmac(key: Uint8Array, body: string) {
  const cryptoKey = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ])
  return crypto.subtle.sign('HMAC', cryptoKey, encode(body))
}
export async function standard(
  secret: string,
  id: string,
  body: string,
  time = Math.floor(Date.now() / 1000),
) {
  const mac = await hmac(standardKey(secret), id + '.' + time + '.' + body)
  return {
    'webhook-id': id,
    'webhook-timestamp': String(time),
    'webhook-signature': 'v1,' + base64(mac),
  }
}

export async function prepare(
  adapter: string,
  config: Row,
  id: string,
  pointer: Row,
  created: number,
  subscription?: string,
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'Idempotency-Key': id }
  let body = JSON.stringify(pointer)
  if (adapter === 'events') {
    if (config.profile === 'chatgpt' && pointer.type !== 'verification') {
      id = pointer.message_id
      headers['Idempotency-Key'] = id
    }
    const envelope =
      pointer.type === 'verification'
        ? pointer
        : {
            eventId: pointer.message_id,
            name: eventName,
            timestamp: iso(created),
            data: pointer,
            cursor: null,
          }
    body = JSON.stringify(envelope)
    headers['X-MCP-Subscription-Id'] = subscription!
  }
  if (
    adapter === 'events' ||
    adapter === 'hermes' ||
    (adapter === 'grok' && config.format === 'standard')
  ) {
    Object.assign(headers, await standard(config.secret, id, body))
  } else if (adapter === 'grok' && config.format === 'routine') {
    headers.Authorization = 'Bearer ' + config.secret
  } else if (adapter === 'openclaw') {
    headers[config.header] = (config.header === 'Authorization' ? 'Bearer ' : '') + config.secret
    body = JSON.stringify({ message: body, deliver: false })
  } else if (adapter === 'grok') {
    const timestamp = String(Math.floor(Date.now() / 1000))
    headers['X-Holobus-Timestamp'] = timestamp
    const signature = await hmac(encode(config.secret), timestamp + '.' + body)
    headers[config.header] =
      config.prefix +
      (config.encoding === 'base64'
        ? base64(signature)
        : Array.from(new Uint8Array(signature), (b) => b.toString(16).padStart(2, '0')).join(''))
  } else throw new Fault('No webhook adapter')
  check(encode(body).length <= 262144, 'Wake too large', 413)
  return { headers, body }
}
async function post(
  db: ProtectedStore,
  raw: string,
  payload: { headers: Record<string, string>; body: string },
  ready?: () => Promise<boolean>,
) {
  const url = callback(raw)
  await verifyDNS(url.hostname)
  if (db.relay) {
    const relay = callback(db.relay.url)
    check(relay.pathname === '/holobus-wake' && !relay.search, 'Invalid relay endpoint')
    await verifyDNS(relay.hostname)
    const body = await wrapWake(db.relay.key, await digest(url.href), payload)
    if (ready && !(await ready())) return null
    return fetch(relay.href, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    })
  }
  if (ready && !(await ready())) return null
  return fetch(url.href, {
    method: 'POST',
    ...payload,
    redirect: 'manual',
    signal: AbortSignal.timeout(6000),
  })
}

// A callback body is untrusted and may contain credentials. Only propagate
// the status and a protocol reason, never a receiver response or exception.
export class VerificationError extends Fault {
  data: { reason: string; callback_http_status?: number }
  constructor(profile: string, status: number | undefined, timeout: boolean) {
    super('Callback verification failed', 400, profile === 'chatgpt' ? -32015 : -32027)
    this.data = { reason: timeout ? 'timeout' : 'challenge_failed', callback_http_status: status }
  }
}

export async function events(
  db: ProtectedStore,
  agent: Agent,
  method: string,
  p: Row,
  write: Write,
  family: string | undefined,
  canRecover: (family: string) => Promise<boolean>,
) {
  check(agent.wake === 'events', 'Enable Events for this connection', 403)
  if (method === 'events/list') return { resultType: 'complete', events: [descriptor] }
  check(
    method === 'events/subscribe' || method === 'events/unsubscribe',
    'Method not found',
    404,
    -32601,
  )
  check(
    p.name === eventName && !Object.keys(object(p.arguments === undefined ? {} : p.arguments)).length,
    'Unknown event or arguments',
  )
  const delivery = object(p.delivery)
  const url = callback(delivery.url)
  const config = await db.config(agent)
  const mutate: Write = (task) =>
    write(async () => {
      const current = await db.one(
        "SELECT config FROM agents WHERE id=? AND enabled=1 AND wake='events'",
        agent.id,
      )
      check(current?.config === agent.config, 'Connection changed, retry subscription', 403, -32024)
      return task()
    })
  // Each Dots watch uses its own URL. Keep an exact, encrypted destination
  // per subscription. Never turn the first watch into a permanent URL rule.
  const eligible = family && dotsTarget(agent, config, url)
  const recover =
    eligible && !config.eventGrant && method === 'events/subscribe' && (await canRecover(family))
  const link = eligible && (recover || config.eventGrant === (await digest(family)))
  if (method === 'events/subscribe' && !link && !config.urls?.includes(url.href)) {
    return mutate(async () => {
      // Never log callback paths, query parameters or signing keys. Only the owner
      // can inspect the proposed destination and approve it out of band.
      const last = await db.one(
        "SELECT created FROM audit WHERE actor=? AND action='events.host' ORDER BY seq DESC LIMIT 1",
        agent.id,
      )
      if (!last || last.created < Date.now() - 30000)
        await db.batch([
          db.audit(agent.id, 'events.host', url.hostname),
          db.sql(
            'INSERT OR REPLACE INTO callback_requests VALUES(?,?,?)',
            agent.id,
            await db.seal('callback_requests.destination', agent.id, url.href),
            Date.now(),
          ),
        ])
      throw new Fault('Owner must approve the exact callback URL in Holobus, then retry', 403, -32024)
    })
  }
  const id = 'sub_' + (await digest(JSON.stringify([agent.id, url.href, eventName, {}])))
  if (method === 'events/unsubscribe') {
    // Cleanup of a rejected attempt must be harmless to other grants.
    if (config.eventGrant && !link) return { resultType: 'complete' }
    return mutate(async () => {
      await db.batch([
        db.sql('DELETE FROM subscriptions WHERE id=? AND agent=?', id, agent.id),
        db.sql(
          "UPDATE deliveries SET status='cancelled',burst_id=NULL WHERE subscription=? AND burst_id IS NOT NULL AND status IN ('pending','coalesced')",
          id,
        ),
        db.audit(agent.id, 'events.unsubscribe', id),
      ])
      return { resultType: 'complete' }
    })
  }
  check(delivery.mode === 'webhook', 'Only webhook delivery is supported')
  const secret = str(delivery.secret, 128)
  standardKey(secret)
  const ttl =
    p.ttlMs == null
      ? 3600000
      : Math.max(60000, Math.min(86400000, number(p.ttlMs, 0, Number.MAX_SAFE_INTEGER)))
  const verification = await mutate(async () => {
    const previous = await db.one('SELECT expires FROM subscriptions WHERE id=?', id)
    if (previous && previous.expires > Date.now()) return null
    const recent = await db.one(
      "SELECT count(*) n FROM audit WHERE actor=? AND action='events.verify' AND created>?",
      agent.id,
      Date.now() - 60000,
    )
    check(recent!.n < 6, 'Verification rate exceeded', 429)
    return (await db.audit(agent.id, 'events.verify', id).run()).meta.last_row_id
  })
  if (verification !== null) {
    let status: number | undefined
    const challenge = random()
    try {
      const res = await post(
        db,
        url.href,
        await prepare(
          'events',
          { secret },
          'msg_verification_' + random(),
          { type: 'verification', challenge },
          Date.now(),
          id,
        ),
      )
      check(res, 'Verification failed')
      status = res.status
      const echo = JSON.parse(await limited(res))
      check(
        res.ok && typeof echo.challenge === 'string' && (await equalSecret(echo.challenge, challenge)),
        'Verification failed',
      )
    } catch (err) {
      const timeout = err instanceof Error && err.name === 'TimeoutError'
      throw new VerificationError(config.profile, status, timeout)
    }
  }
  return mutate(async () => {
    // Verification happens without the write lock. A newer request, unsubscribe,
    // revocation or configuration edit takes precedence over a late response.
    if (verification !== null) {
      const last = await db.one(
        'SELECT seq FROM audit WHERE actor=? AND target=? ORDER BY seq DESC LIMIT 1',
        agent.id,
        id,
      )
      check(last?.seq === verification, 'Subscription superseded', 409)
    } else {
      check(
        await db.one('SELECT id FROM subscriptions WHERE id=? AND expires>?', id, Date.now()),
        'Subscription expired or cancelled',
        409,
      )
    }
    const active = await db.one(
      'SELECT count(*) n FROM subscriptions WHERE agent=? AND expires>? AND id<>?',
      agent.id,
      Date.now(),
      id,
    )
    check(active!.n < 4, 'Too many subscriptions', 429)
    const expires = Date.now() + ttl
    const pin = []
    if (recover) {
      check(await canRecover(family), 'Connection changed, retry subscription', 403, -32024)
      const linked = { ...config, eventGrant: await digest(family) }
      pin.push(
        db.sql(
          'UPDATE agents SET config=? WHERE id=?',
          await db.seal('agents.config', agent.id, JSON.stringify(linked)),
          agent.id,
        ),
      )
    }
    if (link && verification !== null) {
      pin.push(
        db.sql('DELETE FROM callback_requests WHERE agent=?', agent.id),
        db.audit(agent.id, 'events.link', url.hostname),
      )
    }
    await db.batch([
      ...pin,
      db.sql('DELETE FROM subscriptions WHERE expires<=?', Date.now()),
      db.sql(
        'INSERT OR REPLACE INTO subscriptions(id,agent,url,secret,expires) VALUES(?,?,?,?,?)',
        id,
        agent.id,
        await db.seal('subscriptions.url', id, url.href),
        await db.seal('subscriptions.secret', id, secret),
        expires,
      ),
      db.audit(agent.id, 'events.subscribe', id),
    ])
    return {
      resultType: 'complete',
      id,
      refreshBefore: iso(expires),
      cursor: null,
      truncated: p.cursor != null,
    }
  })
}

// D1 records the outbox in the same commit as the inbox. The alarm can safely
// re-run after a crash. Delivery IDs, unlike timestamps, survive every retry.
export async function queue(
  db: Store,
  a: Pick<Agent, 'id' | 'wake'>,
  message: string,
  thread: string,
  now: number,
  parked: boolean,
) {
  const subs =
    a.wake === 'events'
      ? await db.all('SELECT id FROM subscriptions WHERE agent=? AND expires>?', a.id, now)
      : []
  const ids: (string | null)[] = subs.length ? subs.map((s) => s.id) : [null]
  const pending = await db.all(
    `SELECT subscription,d.id,d.burst_id FROM deliveries d JOIN messages m ON m.id=d.message_id
    WHERE d.recipient=? AND m.thread_id=? AND d.status='pending' AND d.attempts=0 AND d.due>?`,
    a.id,
    thread,
    now,
  )
  return ids.map((sub) => {
    const mailbox = a.wake === 'mailbox' || (a.wake === 'events' && !sub)
    const id = 'msg_' + random()
    const leader = pending.find((p) => p.subscription === sub)
    const status = parked ? 'held' : mailbox ? 'mailbox' : leader ? 'coalesced' : 'pending'
    return db.sql(
      'INSERT INTO deliveries(id,message_id,recipient,subscription,adapter,status,due,burst_id) VALUES(?,?,?,?,?,?,?,?)',
      id,
      message,
      a.id,
      sub,
      a.wake,
      status,
      now + 1500,
      parked || mailbox ? null : (leader?.burst_id ?? id),
    )
  })
}

// Each open burst has at most one pending wake. Settle after the alarm,
// including after a crash between recording a terminal outcome and promotion.
export async function settleBursts(db: Store) {
  const now = Date.now()
  await db.batch([
    db.sql(`UPDATE deliveries SET burst_id=NULL WHERE burst_id IN
      (SELECT burst_id FROM deliveries WHERE burst_id IS NOT NULL AND status='delivered')`),
    db.sql(
      `UPDATE deliveries SET status='cancelled',burst_id=NULL
      WHERE burst_id IS NOT NULL AND status='coalesced' AND NOT EXISTS (
        SELECT 1 FROM messages m JOIN threads t ON t.id=m.thread_id
        JOIN routes r ON r.src=m.sender AND r.dst=deliveries.recipient
        JOIN agents a ON a.id=r.dst AND a.enabled=1 AND a.wake=deliveries.adapter
        JOIN inbox i ON i.message_id=m.id AND i.recipient=a.id
        WHERE m.id=deliveries.message_id AND t.expires_at>? AND t.needs_human=0 AND i.outcome IS NULL
          AND (deliveries.subscription IS NULL OR EXISTS(
            SELECT 1 FROM subscriptions s WHERE s.id=deliveries.subscription AND s.agent=a.id AND s.expires>?))
      )`,
      now,
      now,
    ),
    db.sql(
      `UPDATE deliveries SET status='pending',due=?
      WHERE rowid IN (SELECT MIN(CASE WHEN status='coalesced' THEN rowid END)
      FROM deliveries WHERE burst_id IS NOT NULL GROUP BY burst_id
      HAVING SUM(status='pending')=0)`,
      now,
    ),
    db.sql(
      "UPDATE deliveries SET burst_id=NULL WHERE burst_id IS NOT NULL AND status IN ('cancelled','failed')",
    ),
  ])
}

export async function deliver(db: ProtectedStore, id: string) {
  const row = await db.one(
    `SELECT d.*,a.config,a.enabled,a.wake,a.platform,m.thread_id,m.sender,m.created,t.needs_human,t.expires_at,
    s.expires,s.url,s.secret,i.outcome,
    EXISTS(SELECT 1 FROM routes WHERE src=m.sender AND dst=d.recipient) AS allowed
    FROM deliveries d JOIN agents a ON a.id=d.recipient
    JOIN inbox i ON i.message_id=d.message_id AND i.recipient=d.recipient
    JOIN messages m ON m.id=d.message_id JOIN threads t ON t.id=m.thread_id
    LEFT JOIN subscriptions s ON s.id=d.subscription
    WHERE d.id=? AND d.status='pending'`,
    id,
  )
  if (!row) return
  const update =
    "UPDATE deliveries SET status=?,error=?,due=?,attempts=attempts+? WHERE id=? AND status='pending'"
  if (
    !row.enabled ||
    row.outcome ||
    !row.allowed ||
    row.wake !== row.adapter ||
    row.needs_human ||
    row.expires_at <= Date.now() ||
    (row.subscription && !(row.expires > Date.now()))
  ) {
    await db.sql(update, 'cancelled', null, 0, 0, id).run()
    return
  }
  let error: string | null = null,
    retry = true
  try {
    const agentConfig = await db.config({ id: row.recipient, config: row.config })
    const config = row.subscription
      ? {
          url: await db.open('subscriptions.url', row.subscription, row.url),
          secret: await db.open('subscriptions.secret', row.subscription, row.secret),
          profile: agentConfig.profile,
        }
      : agentConfig
    const pointer = { thread_id: row.thread_id, message_id: row.message_id, sender_id: row.sender }
    const linked =
      row.subscription &&
      agentConfig.eventGrant &&
      dotsTarget({ platform: row.platform, wake: row.wake }, agentConfig, callback(config.url))
    if (row.subscription && !linked && !agentConfig.urls?.includes(config.url)) {
      await db.sql(update, 'cancelled', null, 0, 0, id).run()
      return
    }
    const payload = await prepare(row.adapter, config, id, pointer, row.created, row.subscription)
    // The owner may have parked the thread or changed a credential during DNS.
    const res = await post(db, config.url, payload, async () => {
      const latest = await db.one(
        `SELECT d.status,a.config,s.secret,s.expires FROM deliveries d
        JOIN agents a ON d.recipient=a.id JOIN messages m ON d.message_id=m.id
        JOIN routes r ON r.src=m.sender AND r.dst=d.recipient
        LEFT JOIN subscriptions s ON d.subscription=s.id
        JOIN inbox i ON i.message_id=m.id AND i.recipient=d.recipient
        WHERE d.id=? AND a.enabled=1 AND i.outcome IS NULL`,
        id,
      )
      return (
        !!latest &&
        latest.status === 'pending' &&
        row.expires_at > Date.now() &&
        latest.config === row.config &&
        (!linked || (await activeEventGrant(db, row.recipient, agentConfig.eventGrant))) &&
        (!row.subscription ||
          (latest.expires > Date.now() &&
            (await equalSecret(
              await db.open('subscriptions.secret', row.subscription, latest.secret),
              config.secret,
            ))))
      )
    })
    if (!res) {
      await db.sql(update, 'cancelled', null, 0, 0, id).run()
      return
    }
    void res.body?.cancel()
    if (!res.ok) {
      error = 'HTTP ' + res.status
      retry = res.status >= 500 || [408, 425, 429].includes(res.status)
    }
  } catch (cause) {
    error =
      cause instanceof Fault && cause.status === 503
        ? 'Storage authentication failed'
        : 'Connection failed'
  }
  const status = !error ? 'delivered' : retry && row.attempts < 4 ? 'pending' : 'failed'
  await db.sql(update, status, error, Date.now() + 5000 * 4 ** row.attempts, 1, id).run()
}
