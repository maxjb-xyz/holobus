export interface Env {
  DB: D1Database
  BUS: DurableObjectNamespace
  ADMIN_TOKEN: string
  STORAGE_KEY: string
  RELAY_URL?: string
  RELAY_KEY?: string
  MCP_LIMIT: RateLimit
  REGISTER_LIMIT: RateLimit
  TOKEN_LIMIT: RateLimit
  OWNER_FAILURE_LIMIT: RateLimit
  ASSETS: Fetcher
}

export type Row = Record<string, any>
export type Write = <T>(task: () => Promise<T>) => Promise<T>
export interface Agent {
  id: string
  platform: string
  wake: string
  role: string
  ask_when: string
  config: string
  enabled: number
}
export interface Principal {
  id: string
  scopes: string[]
  family?: string
}
export const version = '0.5.0'
export const scopes = ['directory', 'read', 'send', 'ack', 'channels', 'events']
export const adapters = ['mailbox', 'events', 'grok', 'hermes', 'openclaw']
export const encode = (s: string) => new TextEncoder().encode(s)
export const base64 = (bytes: ArrayBuffer) => {
  const data = new Uint8Array(bytes)
  let result = ''
  for (let i = 0; i < data.length; i += 8192)
    result += String.fromCharCode(...data.subarray(i, i + 8192))
  return btoa(result)
}
export const key64 = (bytes: ArrayBuffer) =>
  base64(bytes).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
export const random = () => key64(crypto.getRandomValues(new Uint8Array(32)).buffer)
export const digest = async (value: string) =>
  key64(await crypto.subtle.digest('SHA-256', encode(value)))
export async function equalSecret(a: string, b: string) {
  const [left, right] = await Promise.all([a, b].map((s) => crypto.subtle.digest('SHA-256', encode(s))))
  return crypto.subtle.timingSafeEqual(left, right)
}
export const iso = (n: number) => new Date(n).toISOString()
export const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'no-store', ...headers } })

export class Fault extends Error {
  status: number
  code: number
  constructor(message: string, status = 400, code = -32602) {
    super(message)
    this.status = status
    this.code = code
  }
}
export function check(ok: unknown, message: string, status = 400, code = -32602): asserts ok {
  if (!ok) throw new Fault(message, status, code)
}
export function object(v: unknown): Row {
  check(v && typeof v === 'object' && !Array.isArray(v), 'Expected an object')
  return v
}
export function str(v: unknown, max = 128): string {
  check(
    typeof v === 'string' && v.trim() && v.length <= max && !v.includes('\0'),
    'Missing or invalid string (max ' + max + ')',
  )
  return v
}
export function name(v: unknown): string {
  check(/^[a-z][a-z0-9_-]{0,39}$/.test(str(v, 40)), 'Use lowercase names beginning with a letter')
  return v as string
}
export function number(v: unknown, min: number, max: number): number {
  check(
    typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max,
    'Expected integer ' + min + '–' + max,
  )
  return v
}
export function list(v: unknown, max = 16): string[] {
  check(Array.isArray(v) && v.length <= max, 'Expected a list of at most ' + max)
  return [...new Set(v.map(name))]
}
export async function limited(input: Request | Response, max = 262144) {
  check(Number(input.headers.get('content-length')) <= max, 'Payload too large', 413)
  const reader = input.body?.getReader()
  if (!reader) return ''
  const decoder = new TextDecoder()
  let value = '',
    length = 0
  while (true) {
    const chunk = await reader.read()
    if (chunk.done) return value + decoder.decode()
    length += chunk.value.byteLength
    if (length > max) {
      void reader.cancel()
      throw new Fault('Payload too large', 413)
    }
    value += decoder.decode(chunk.value, { stream: true })
  }
}
export async function parse(req: Request) {
  const raw = await limited(req)
  try {
    return object(JSON.parse(raw))
  } catch {
    throw new Fault('Invalid JSON object', 400, -32700)
  }
}
export const bearer = (req: Request) =>
  req.headers.get('authorization')?.match(/^Bearer ([^ ]+)$/i)?.[1] || ''
export async function owner(env: Env, token: string) {
  check(env.ADMIN_TOKEN?.length >= 32, 'Set ADMIN_TOKEN (at least 32 characters)', 503)
  check(await equalSecret(token, env.ADMIN_TOKEN), 'Owner authentication required', 401)
}
export class Store {
  db: D1Database
  constructor(db: D1Database) {
    this.db = db
  }
  sql(query: string, ...values: unknown[]) {
    const stmt = this.db.prepare(query)
    return values.length ? stmt.bind(...values) : stmt
  }
  async all(query: string, ...values: unknown[]) {
    return (await this.sql(query, ...values).all<Row>()).results
  }
  one<T = Row>(query: string, ...values: unknown[]) {
    return this.sql(query, ...values).first<T>()
  }
  audit(actor: string, action: string, target: string) {
    return this.sql(
      'INSERT INTO audit(created,actor,action,target) VALUES(?,?,?,?)',
      Date.now(),
      actor,
      action,
      target,
    )
  }
  batch(stmts: D1PreparedStatement[]) {
    return this.db.batch<Row>(stmts)
  }
}
