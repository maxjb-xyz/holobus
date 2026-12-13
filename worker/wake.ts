import {
  adapters,
  base64,
  check,
  digest,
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
} from './core.ts'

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
export function publicIP(ip: string) {
  if (ip.includes(':')) {
    // Only global unicast, excluding transition mechanisms and documentation ranges.
    try {
      const host = new URL('https://[' + ip + ']/').hostname.slice(1, -1)
      return (
        /^[23][0-9a-f]{3}:/.test(host) &&
        !/^(2001:(:|[0-1]?[0-9a-f]{1,2}:|db8:)|2002:|3fff:[0-9a-f]{0,3}:)/.test(host)
      )
    } catch {
      return false
    }
  }
  const octets = ip.split('.').map(Number)
  const [a, b] = octets
  return (
    octets.length === 4 &&
    octets.every((i) => Number.isInteger(i) && i >= 0 && i <= 255) &&
    a > 0 &&
    a < 224 &&
    a !== 10 &&
    a !== 127 &&
    !(a === 100 && b >= 64 && b <= 127) &&
    !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b <= 31) &&
    !(
      a === 192 &&
      (b === 168 || (b === 0 && [0, 2].includes(octets[2])) || (b === 88 && octets[2] === 99))
    ) &&
    !(a === 198 && ([18, 19].includes(b) || (b === 51 && octets[2] === 100))) &&
    !(a === 203 && b === 0 && octets[2] === 113)
  )
}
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
    if (!input.host) return { host: '', profile }
    const host = str(input.host, 253).toLowerCase()
    check(callback('https://' + host).hostname === host, 'Specify the approved callback hostname only')
    return { host, profile }
  }
  const url = callback(input.url)
  if (!input.secret) check(url.href === previous.url, 'Provide a secret for the new destination')
  const secret = str(input.secret || previous.secret, 512)
  check(
    secret.length >= 16 && !/[^!-~]/.test(secret),
    'Expected a dedicated webhook secret (16+ printable characters)',
  )
  if (wake === 'hermes') standardKey(secret)
  if (wake === 'openclaw') {
    if (url.pathname === '/') url.pathname = '/hooks/agent'
    check(url.pathname === '/hooks/agent', 'OpenClaw requires /hooks/agent')
    return {
      url: url.href,
      secret,
      header: input.header === 'x-openclaw-token' ? input.header : 'Authorization',
    }
  }
  if (wake === 'grok') {
    if (secret.startsWith('whsec_') && input.format !== 'custom') {
      standardKey(secret)
      return { url: url.href, secret, format: 'standard' }
    }
    const header = str(input.header || 'X-Hub-Signature-256', 64)
    const prefix = input.prefix ?? 'sha256='
    check(/^x-[a-z0-9-]+$/i.test(header) && /^[\w=,.-]{0,32}$/.test(prefix), 'Invalid signature options')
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
  } else if (adapter === 'openclaw') {
    headers[config.header] = (config.header === 'Authorization' ? 'Bearer ' : '') + config.secret
    body = JSON.stringify({ message: body, deliver: false })
  } else if (adapter === 'grok') {
    const signature = await hmac(encode(config.secret), body)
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
  raw: string,
  payload: { headers: Record<string, string>; body: string },
  ready?: () => Promise<boolean>,
) {
  const url = callback(raw)
  await verifyDNS(url.hostname)
  if (ready && !(await ready())) return null
  return fetch(url.href, {
    method: 'POST',
    ...payload,
    redirect: 'manual',
    signal: AbortSignal.timeout(6000),
  })
}

export async function events(db: Store, agent: Agent, method: string, p: Row) {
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
  const config = JSON.parse(agent.config)
  if (url.hostname !== config.host) {
    // Record only the hostname, never the callback path or client-supplied key.
    const last = await db.one(
      "SELECT created FROM audit WHERE actor=? AND action='events.host' ORDER BY seq DESC LIMIT 1",
      agent.id,
    )
    if (!last || last.created < Date.now() - 30000)
      await db.audit(agent.id, 'events.host', url.hostname).run()
    throw new Fault('Owner must approve the callback hostname in Holobus, then retry', 403, -32024)
  }
  const id = 'sub_' + (await digest(JSON.stringify([agent.id, url.href, eventName, {}])))
  if (method === 'events/unsubscribe') {
    await db.batch([
      db.sql('DELETE FROM subscriptions WHERE id=? AND agent=?', id, agent.id),
      db.sql("UPDATE deliveries SET status='cancelled' WHERE subscription=? AND status='pending'", id),
      db.audit(agent.id, 'events.unsubscribe', id),
    ])
    return { resultType: 'complete' }
  }
  check(delivery.mode === 'webhook', 'Only webhook delivery is supported')
  const secret = str(delivery.secret, 128)
  standardKey(secret)
  const ttl =
    p.ttlMs == null
      ? 3600000
      : Math.max(60000, Math.min(86400000, number(p.ttlMs, 0, Number.MAX_SAFE_INTEGER)))
  const previous = await db.one('SELECT expires FROM subscriptions WHERE id=?', id)
  if (!previous || previous.expires <= Date.now()) {
    const active = await db.one(
      'SELECT count(*) n FROM subscriptions WHERE agent=? AND expires>?',
      agent.id,
      Date.now(),
    )
    check(active!.n < 4, 'Too many subscriptions', 429)
    const recent = await db.one(
      "SELECT count(*) n FROM audit WHERE actor=? AND action='events.verify' AND created>?",
      agent.id,
      Date.now() - 60000,
    )
    check(recent!.n < 6, 'Verification rate exceeded', 429)
    await db.audit(agent.id, 'events.verify', id).run()
    const challenge = random()
    try {
      const res = await post(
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
      const echo = JSON.parse(await limited(res))
      check(
        res.ok &&
          typeof echo.challenge === 'string' &&
          (await digest(echo.challenge)) === (await digest(challenge)),
        'Verification failed',
      )
    } catch {
      throw new Fault(
        'Callback verification failed',
        400,
        config.profile === 'chatgpt' ? -32015 : -32027,
      )
    }
  }
  const expires = Date.now() + ttl
  await db.batch([
    db.sql('DELETE FROM subscriptions WHERE expires<=?', Date.now()),
    db.sql(
      'INSERT OR REPLACE INTO subscriptions(id,agent,url,secret,expires) VALUES(?,?,?,?,?)',
      id,
      agent.id,
      url.href,
      secret,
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
}

// D1 records the outbox in the same commit as the inbox. The alarm can safely
// re-run after a crash. Delivery IDs, unlike timestamps, survive every retry.
export async function queue(
  db: Store,
  a: Agent,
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
    `SELECT subscription FROM deliveries d JOIN messages m ON m.id=d.message_id
    WHERE d.recipient=? AND m.thread_id=? AND d.status='pending' AND d.attempts=0 AND d.due>?`,
    a.id,
    thread,
    now,
  )
  return ids.map((sub) => {
    const mailbox = a.wake === 'mailbox' || (a.wake === 'events' && !sub)
    const status = parked
      ? 'held'
      : mailbox
        ? 'mailbox'
        : pending.some((p) => p.subscription === sub)
          ? 'coalesced'
          : 'pending'
    return db.sql(
      'INSERT INTO deliveries(id,message_id,recipient,subscription,adapter,status,due) VALUES(?,?,?,?,?,?,?)',
      'msg_' + random(),
      message,
      a.id,
      sub,
      a.wake,
      status,
      now + 1500,
    )
  })
}

export async function deliver(db: Store, id: string) {
  const row = await db.one(
    `SELECT d.*,a.config,a.enabled,a.wake,m.thread_id,m.sender,m.created,t.needs_human,t.expires_at,
    s.expires,s.url,s.secret,r.src FROM deliveries d JOIN agents a ON a.id=d.recipient
    JOIN messages m ON m.id=d.message_id JOIN threads t ON t.id=m.thread_id
    LEFT JOIN subscriptions s ON s.id=d.subscription
    LEFT JOIN routes r ON r.src=m.sender AND r.dst=d.recipient
    WHERE d.id=? AND d.status='pending'`,
    id,
  )
  if (!row) return
  const update =
    "UPDATE deliveries SET status=?,error=?,due=?,attempts=attempts+? WHERE id=? AND status='pending'"
  if (
    !row.enabled ||
    !row.src ||
    row.wake !== row.adapter ||
    row.needs_human ||
    row.expires_at <= Date.now() ||
    (row.subscription && !(row.expires > Date.now()))
  ) {
    await db.sql(update, 'cancelled', null, 0, 0, id).run()
    return
  }
  const config = row.subscription
    ? { url: row.url, secret: row.secret, profile: JSON.parse(row.config).profile }
    : JSON.parse(row.config)
  const pointer = { thread_id: row.thread_id, message_id: row.message_id, sender_id: row.sender }
  let error: string | null = null,
    retry = true
  try {
    const payload = await prepare(row.adapter, config, id, pointer, row.created, row.subscription)
    // The owner may have parked the thread or changed a credential during DNS.
    const res = await post(config.url, payload, async () => {
      const latest = await db.one(
        `SELECT d.status,a.config,s.secret,s.expires FROM deliveries d
        JOIN agents a ON d.recipient=a.id JOIN messages m ON d.message_id=m.id
        JOIN routes r ON r.src=m.sender AND r.dst=d.recipient
        LEFT JOIN subscriptions s ON d.subscription=s.id
        WHERE d.id=? AND a.enabled=1`,
        id,
      )
      return (
        !!latest &&
        latest.status === 'pending' &&
        row.expires_at > Date.now() &&
        latest.config === row.config &&
        (!row.subscription || (latest.secret === row.secret && latest.expires > Date.now()))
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
  } catch {
    error = 'Connection failed'
  }
  const status = !error ? 'delivered' : retry && row.attempts < 4 ? 'pending' : 'failed'
  await db.sql(update, status, error, Date.now() + 5000 * 4 ** row.attempts, 1, id).run()
}
