import { Store, Fault, check, digest, encode, key64 } from './core.ts'

const prefix = 'hb1:'
function decode(value: string) {
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))
}
const fields = [
  ['agents', 'config'],
  ['subscriptions', 'secret'],
  ['subscriptions', 'url'],
  ['messages', 'body'],
] as const

// The deployment key never enters D1. A verifier prevents a missing or replaced
// Worker secret from silently creating a database with incompatible keys.
export class ProtectedStore extends Store {
  private secret: string
  private key?: CryptoKey
  private legacy = false
  relay?: { url: string; key: string }
  constructor(db: D1Database, secret: string, relay?: { url: string; key: string }) {
    super(db)
    this.secret = secret
    this.relay = relay
  }
  async ready() {
    if (this.key) return this.key
    // Allow the CLI's base64url key or a password manager's 64 hex digits.
    const hex = /^[a-f\d]{64}$/i.test(this.secret || '')
    check(
      hex || /^[\w-]{43}$/.test(this.secret || ''),
      'Set STORAGE_KEY to 32 random bytes in hex or base64url',
      503,
    )
    const raw = hex
      ? Uint8Array.from(this.secret.match(/../g)!, (pair) => parseInt(pair, 16))
      : decode(this.secret)
    const canonical = key64(raw.buffer)
    check(raw.length === 32 && (hex || canonical === this.secret), 'Invalid STORAGE_KEY', 503)
    const fingerprint = await digest('holobus:v1:storage:' + canonical)
    await this.sql(
      `INSERT OR IGNORE INTO storage_meta(singleton,key_check,legacy)
      SELECT 1,?,EXISTS(SELECT 1 FROM agents) OR EXISTS(SELECT 1 FROM messages) OR EXISTS(SELECT 1 FROM subscriptions)`,
      fingerprint,
    ).run()
    const meta = await this.one('SELECT key_check,legacy FROM storage_meta WHERE singleton=1')
    check(meta?.key_check === fingerprint, 'STORAGE_KEY mismatch. Restore the original secret.', 503)
    this.legacy = !!meta.legacy
    this.key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
    return this.key
  }
  async seal(field: string, id: string, value: string) {
    const key = await this.ready()
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const additionalData = encode(JSON.stringify([prefix, field, id]))
    const encrypted = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData },
      key,
      encode(value),
    )
    return prefix + key64(iv.buffer) + '.' + key64(encrypted)
  }
  async open(field: string, id: string, value: string) {
    const key = await this.ready()
    if (this.legacy && !value.startsWith(prefix)) return value
    try {
      const [nonce, cipher, ...extra] = value.slice(prefix.length).split('.')
      if (!value.startsWith(prefix) || nonce.length !== 16 || !cipher || extra.length) throw Error()
      const plain = await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: decode(nonce),
          additionalData: encode(JSON.stringify([prefix, field, id])),
        },
        key,
        decode(cipher),
      )
      return new TextDecoder().decode(plain)
    } catch {
      throw new Fault('Stored record failed authentication', 503)
    }
  }
  async config(agent: { id: string; config: string }) {
    return JSON.parse(await this.open('agents.config', agent.id, agent.config))
  }

  // Owner-only, bounded and resumable. No plaintext or keys cross the HTTP API.
  async backfill() {
    await this.ready()
    if (!this.legacy) return { done: true, processed: 0 }
    for (const [table, column] of fields) {
      const rows = await this.all(
        `SELECT id,${column} value FROM ${table}
        WHERE substr(${column},1,4)<>? LIMIT 20`,
        prefix,
      )
      if (!rows.length) continue
      await this.batch(
        await Promise.all(
          rows.map(async (row) =>
            this.sql(
              `UPDATE ${table} SET ${column}=? WHERE id=? AND ${column}=?`,
              await this.seal(table + '.' + column, row.id, row.value),
              row.id,
              row.value,
            ),
          ),
        ),
      )
      return { done: false, processed: rows.length }
    }
    await this.batch([
      this.sql('UPDATE storage_meta SET legacy=0 WHERE singleton=1'),
      this.audit('owner', 'storage.sealed', 'D1'),
    ])
    this.legacy = false
    return { done: true, processed: 0 }
  }
}
