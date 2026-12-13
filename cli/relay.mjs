import { createHash } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { createServer } from 'node:http'
import { request } from 'node:https'
import { isIP } from 'node:net'
import { checkServerIdentity } from 'node:tls'
import { publicIP } from '../worker/address.js'
import { unwrapWake } from '../worker/relay-wire.js'

async function bounded(input, max) {
  const buffers = []
  let length = 0
  for await (const chunk of input) {
    length += chunk.length
    if (length > max) throw Error('Too large')
    buffers.push(chunk)
  }
  return Buffer.concat(buffers).toString()
}

// Only operator-configured destinations can be contacted. No forwarding of
// arbitrary methods, inbound request headers, redirect locations or responses.
export async function pinnedOptions(url, headers, resolve = lookup) {
  const addresses = await resolve(url.hostname, { all: true })
  if (!addresses.length || !addresses.every((a) => isIP(a.address) && publicIP(a.address)))
    throw Error('Blocked DNS answer')
  const selected = addresses.find((a) => a.family === 4) ?? addresses[0]
  const allowed = {}
  for (const [name, value] of Object.entries(headers)) {
    if (
      !/^(content-type|authorization|idempotency-key|webhook-(id|signature|timestamp)|x-[a-z0-9-]+)$/i.test(
        name,
      ) ||
      typeof value !== 'string'
    )
      throw Error('Unsupported header')
    allowed[name] = value
  }
  return {
    method: 'POST',
    hostname: selected.address,
    port: 443,
    path: url.pathname + url.search,
    servername: url.hostname,
    headers: { ...allowed, Host: url.hostname },
    agent: false,
    rejectUnauthorized: true,
    checkServerIdentity: (_host, cert) => checkServerIdentity(url.hostname, cert),
    signal: AbortSignal.timeout(6000),
  }
}
async function deliverPinned(url, { headers, body }) {
  const opts = await pinnedOptions(url, headers)
  const response = await new Promise((resolve, reject) => {
    const req = request(opts, resolve)
    req.on('error', reject)
    req.end(body)
  })
  const status = response.statusCode
  if (status < 200 || status >= 300 || JSON.parse(body).type !== 'verification') {
    response.destroy()
    return { status }
  }
  const echo = JSON.parse(await bounded(response, 262144))
  return { status, challenge: echo.challenge }
}

export function createRelay(targets, secret, deliver = deliverPinned) {
  if (!Array.isArray(targets) || !targets.length || !/^[\w-]{43}$/.test(secret || ''))
    throw Error('Set HOLOBUS_RELAY_TARGETS and HOLOBUS_RELAY_KEY')
  const approved = new Map(
    targets.map((raw) => {
      const url = new URL(raw)
      if (
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        url.port ||
        url.hash ||
        !url.hostname.includes('.') ||
        isIP(url.hostname) ||
        url.hostname.startsWith('[')
      )
        throw Error('Use exact public HTTPS endpoint URLs')
      return [createHash('sha256').update(url.href).digest('base64url'), url]
    }),
  )
  const seen = new Map()
  return createServer({ requestTimeout: 10000, headersTimeout: 5000 }, async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/holobus-wake') return res.writeHead(404).end()
    let message
    try {
      message = await unwrapWake(secret, await bounded(req, 65536))
    } catch {
      return res.writeHead(403).end()
    }
    const { nonce, target, payload } = message
    for (const [id, expires] of seen) if (expires <= Date.now()) seen.delete(id)
    if (seen.has(nonce) || !approved.has(target)) return res.writeHead(403).end()
    seen.set(nonce, Date.now() + 125000)
    try {
      const { status, challenge } = await deliver(approved.get(target), payload)
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify({ challenge }))
    } catch {
      res.writeHead(502).end()
    }
  })
}
export async function startRelay() {
  const targets = JSON.parse(process.env.HOLOBUS_RELAY_TARGETS || '[]')
  const relay = createRelay(targets, process.env.HOLOBUS_RELAY_KEY)
  const port = Number(process.env.HOLOBUS_RELAY_PORT || 8645)
  await new Promise((resolve, reject) => relay.on('error', reject).listen(port, '127.0.0.1', resolve))
  console.log(
    'Holobus relay listening on loopback port ' +
      port +
      ' for ' +
      targets.length +
      ' configured destinations',
  )
}
