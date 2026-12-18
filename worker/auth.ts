import {
  bearer,
  check,
  digest,
  equalSecret,
  encode,
  Fault,
  json,
  key64,
  limited,
  name,
  owner,
  parse,
  random,
  scopes,
  Store,
  str,
  type Env,
  type Principal,
  type Row,
} from './core.ts'

import { dotsReturn, reconnectDots } from './dots.ts'
import { enroll, localClient, suggestedPlatform } from './enrollment.ts'
import type { ProtectedStore } from './storage.ts'
import { dotsCallbackHost, oauthDefaults } from '../dashboard/presets.js'

export const resourcePath = '/.well-known/oauth-protected-resource'
export function metadata(origin: string, path: string) {
  if (path === resourcePath || path === resourcePath + '/mcp') {
    return json({
      resource: origin + '/mcp',
      authorization_servers: [origin],
      scopes_supported: scopes,
      bearer_methods_supported: ['header'],
    })
  }
  if (path === '/.well-known/oauth-authorization-server') {
    return json({
      issuer: origin,
      authorization_response_iss_parameter_supported: true,
      authorization_endpoint: origin + '/oauth/authorize',
      token_endpoint: origin + '/oauth/token',
      registration_endpoint: origin + '/oauth/register',
      revocation_endpoint: origin + '/oauth/revoke',
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
      code_challenge_methods_supported: ['S256'],
      scopes_supported: scopes,
    })
  }
}
export function permissions(value: unknown) {
  const granted = [...new Set(str(value, 256).trim().split(/\s+/))]
  check(granted.length && granted.every((s) => scopes.includes(s)), 'invalid_scope')
  return granted.join(' ')
}
export async function authenticate(db: Store, req: Request, touch = true): Promise<Principal | null> {
  const token = bearer(req)
  if (!token) return null
  const cred = await db.one(
    `SELECT agent,scopes,last_seen,family FROM credentials JOIN agents ON agent=id
    WHERE hash=? AND enabled=1 AND (kind='static' OR (kind='access' AND audience=?))
    AND (expires IS NULL OR expires>?)`,
    await digest(token),
    new URL(req.url).origin + '/mcp',
    Date.now(),
  )
  if (!cred) return null
  if (touch && (!cred.last_seen || Date.now() - cred.last_seen >= 30000))
    await db.sql('UPDATE agents SET last_seen=? WHERE id=?', Date.now(), cred.agent).run()
  return { id: cred.agent, scopes: cred.scopes.split(' '), family: cred.family }
}
export function redirectURI(value: unknown, label = '') {
  const uri = str(value, 1500)
  // Match the unnormalized URI so no aliases, extra path segments or query
  // parameters can slip into a loopback exception.
  if (localClient(uri, label)) return uri
  let parsed: URL
  try {
    parsed = new URL(uri)
  } catch {
    throw new Fault('invalid_redirect_uri')
  }
  check(
    parsed.protocol === 'https:' &&
      !parsed.username &&
      !parsed.password &&
      !uri.includes('#') &&
      !/[\s\\]/.test(uri),
    'invalid_redirect_uri',
  )
  return uri
}

// Dynamic clients use signed, self-contained registrations, so unauthenticated
// registration cannot fill D1. Consent still requires the owner's explicit approval.
async function sign(env: Env, payload: string) {
  check(env.ADMIN_TOKEN?.length >= 32, 'Owner key missing', 503)
  const key = await crypto.subtle.importKey(
    'raw',
    encode(env.ADMIN_TOKEN),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  return key64(await crypto.subtle.sign('HMAC', key, encode('client:' + payload)))
}
async function clientInfo(db: Store, env: Env, id: string): Promise<Row> {
  if (id.startsWith('dcr.')) {
    const [, data, signature, ...rest] = id.split('.')
    check(
      data && signature && !rest.length && (await equalSecret(signature, await sign(env, data))),
      'invalid_client',
    )
    const bytes = Uint8Array.from(atob(data.replaceAll('-', '+').replaceAll('_', '/')), (c) =>
      c.charCodeAt(0),
    )
    return JSON.parse(new TextDecoder().decode(bytes))
  }
  const client = await db.one('SELECT * FROM clients WHERE id=?', id)
  check(client, 'invalid_client')
  return { ...client, redirects: JSON.parse(client.redirects) }
}

// Before 0.5.0 the approval screen had no Dots callback option. Repair only
// an already-blocked, unambiguous OAuth login from before that option shipped
// (5f4529d). Later opt-outs also have a blank URL list, so absence of URLs
// alone is never evidence of consent. A reconnect handles ambiguous cases.
const explicitLinking = Date.parse('2026-12-17T18:25:14Z')
export async function blockedDotsLogin(db: Store, env: Env, agent: string, family: string) {
  const previous = await db.one(
    `SELECT client FROM credentials WHERE agent=?1 AND family=?2 AND kind='access'
     AND expires>?3 AND instr(' '||scopes||' ',' events ')>0
     AND EXISTS (SELECT 1 FROM audit WHERE actor=?1 AND action='events.host'
                 AND target=?4 AND created<?5)
     AND (SELECT COUNT(*)=1 AND MAX(created)<?5 FROM audit WHERE actor='owner' AND action='oauth.grant' AND target=?1)
     AND NOT EXISTS (SELECT 1 FROM audit WHERE actor=?1 AND action IN ('events.link','events.subscribe'))
     AND NOT EXISTS (SELECT 1 FROM audit WHERE actor='owner' AND target=?1
                     AND action IN ('events.authorize','disable','revoke'))`,
    agent,
    family,
    Date.now(),
    dotsCallbackHost,
    explicitLinking,
  )
  if (!previous?.client) return false
  try {
    // Check every registered redirect since the original authorization code
    // can have expired. A DCR label alone is never an identity.
    const { redirects } = await clientInfo(db, env, previous.client)
    return redirects.length > 0 && redirects.every((uri: string) => dotsReturn(uri))
  } catch {
    return false
  }
}

export async function oauth(req: Request, db: ProtectedStore, env: Env, changed?: () => void) {
  const { origin, pathname, searchParams } = new URL(req.url)
  const resource = origin + '/mcp'
  if (pathname === '/oauth/register' && req.method === 'POST') {
    const body = await parse(req)
    const method = body.token_endpoint_auth_method ?? 'none'
    check(
      ['none', 'client_secret_basic', 'client_secret_post'].includes(method),
      'invalid_client_metadata',
    )
    check(
      Array.isArray(body.redirect_uris) &&
        body.redirect_uris.length > 0 &&
        body.redirect_uris.length <= 5,
      'invalid_redirect_uri',
    )
    const label = str(body.client_name || 'Public connector', 100)
    const redirects = body.redirect_uris.map((r) => redirectURI(r, label))
    const secret = method === 'none' ? null : random()
    const payload = key64(
      encode(
        JSON.stringify({
          redirects,
          label,
          nonce: random(),
          method,
          secret_hash: secret ? await digest(secret) : null,
        }),
      ).buffer as ArrayBuffer,
    )
    check(payload.length < 3500, 'invalid_client_metadata')
    return json(
      {
        client_id: 'dcr.' + payload + '.' + (await sign(env, payload)),
        client_name: label,
        redirect_uris: redirects,
        ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
        token_endpoint_auth_method: method,
        response_types: ['code'],
        grant_types: ['authorization_code', 'refresh_token'],
      },
      201,
    )
  }
  if (pathname === '/oauth/consent') {
    const p = searchParams
    for (const key of [
      'client_id',
      'state',
      'scope',
      'response_type',
      'code_challenge',
      'code_challenge_method',
    ])
      check(p.getAll(key).length <= 1, 'invalid_request')
    const client = str(p.get('client_id'), 4096)
    const info = await clientInfo(db, env, client)
    check(p.getAll('redirect_uri').length === 1, 'invalid_redirect_uri')
    const redirect = redirectURI(p.get('redirect_uri'), info.label)
    check(info.redirects.includes(redirect), 'invalid_redirect_uri')
    check(
      p.get('response_type') === 'code' &&
        p.get('code_challenge_method') === 'S256' &&
        /^[\w-]{43}$/.test(p.get('code_challenge') || ''),
      'Authorization code with S256 PKCE required',
    )
    check(
      !p.has('resource') || (p.getAll('resource').length === 1 && p.get('resource') === resource),
      'invalid_target',
    )
    const requested = permissions(p.get('scope') || 'directory read')
    const available = p.get('scope') ? requested.split(' ') : scopes
    const platform = suggestedPlatform(info.label, redirect)
    const defaults = oauthDefaults(platform, available)
    if (req.method === 'GET')
      return json({
        redirect,
        platform,
        defaults,
        canLinkEvents: dotsReturn(redirect) && available.includes('events'),
        scope: requested,
        available,
        label: info.label,
        dynamic: client.startsWith('dcr.'),
      })
    check(req.method === 'POST', 'Method not allowed', 405)
    await owner(env, bearer(req))
    const consent = await parse(req)
    const creating = consent.enroll !== undefined
    check(!creating || consent.agent === undefined, 'invalid_request')
    const scope = permissions(consent.scope ?? (creating ? defaults.scope : requested))
    check(
      scope.split(' ').every((s) => available.includes(s)),
      'invalid_scope',
    )
    const stmts: D1PreparedStatement[] = []
    const family = random()
    let agent: string
    if (creating) {
      const result = await enroll(db, stmts, consent.enroll, platform, client, redirect, scope, family)
      if (result.choices) return json(result)
      agent = result.id
    } else {
      agent = name(consent.agent)
      check(
        await db.one('SELECT id FROM agents WHERE enabled=1 AND id=?', agent),
        'Unknown or disabled agent',
      )
      if (consent.linkEvents === true) await reconnectDots(db, stmts, agent, redirect, scope, family)
    }
    const code = random()
    await db.batch([
      ...stmts,
      db.sql(
        `INSERT INTO credentials(hash,agent,kind,scopes,expires,client,redirect,challenge,audience,family)
      VALUES(?,?,'code',?,?,?,?,?,?,?)`,
        await digest(code),
        agent,
        scope,
        Date.now() + 90000,
        client,
        redirect,
        p.get('code_challenge'),
        resource,
        family,
      ),
      db.audit('owner', 'oauth.grant', agent),
    ])
    changed?.()
    const url = new URL(redirect)
    url.searchParams.set('code', code)
    url.searchParams.set('iss', origin)
    if (p.has('state')) url.searchParams.set('state', p.get('state')!)
    return json({ location: url.href })
  }
  check(req.method === 'POST' && ['/oauth/token', '/oauth/revoke'].includes(pathname), 'Not found', 404)
  const params = new URLSearchParams(await limited(req, 16384))
  const p = Object.fromEntries(params)
  let client = p.client_id,
    secret = p.client_secret
  const auth = req.headers.get('authorization')
  if (auth?.startsWith('Basic ')) {
    try {
      const pair = atob(auth.slice(6)).split(':')
      client = decodeURIComponent(pair[0])
      secret = decodeURIComponent(pair[1])
    } catch {
      throw new Fault('invalid_client', 401)
    }
  }
  const info = await clientInfo(db, env, str(client, 4096))
  if (info.method === 'client_secret_basic') check(auth?.startsWith('Basic '), 'invalid_client', 401)
  if (info.method === 'client_secret_post') check(!auth, 'invalid_client', 401)
  check(
    !info.secret_hash || (secret && (await equalSecret(await digest(secret), info.secret_hash))),
    'invalid_client',
    401,
  )
  if (pathname === '/oauth/revoke') {
    await db
      .sql(
        'DELETE FROM credentials WHERE family IN (SELECT family FROM credentials WHERE client=? AND hash=? AND family IS NOT NULL)',
        client,
        await digest(str(p.token)),
      )
      .run()
    return json({})
  }
  check(
    !params.has('resource') || (params.getAll('resource').length === 1 && p.resource === resource),
    'invalid_target',
  )
  const refresh = p.grant_type === 'refresh_token'
  check(refresh || p.grant_type === 'authorization_code', 'unsupported_grant_type')
  const hash = await digest(str(refresh ? p.refresh_token : p.code))
  const now = Date.now()
  const row = await db.one(
    `SELECT * FROM credentials WHERE hash=? AND kind=? AND client=? AND expires>? AND audience=?
    AND agent IN (SELECT id FROM agents WHERE enabled=1)`,
    hash,
    refresh ? 'refresh' : 'code',
    client,
    now,
    resource,
  )
  check(row, 'invalid_grant')
  if (row.used) {
    await db.sql('DELETE FROM credentials WHERE family=?', row.family).run()
    throw new Fault('invalid_grant')
  }
  if (!refresh) {
    check(
      params.getAll('redirect_uri').length === 1 &&
        row.redirect === p.redirect_uri &&
        /^[A-Za-z0-9._~-]{43,128}$/.test(p.code_verifier || '') &&
        (await equalSecret(await digest(p.code_verifier), row.challenge)),
      'invalid_grant',
    )
  }
  const scope = refresh && p.scope ? permissions(p.scope) : row.scopes
  check(
    scope.split(' ').every((s: string) => row.scopes.split(' ').includes(s)),
    'invalid_scope',
  )
  const family = row.family || random()
  const access = random(),
    next = random()
  // Public OAuth requests never take the bus lock. Both inserts and consumption
  // are conditional on the same unspent grant in a single D1 transaction.
  const insert = `INSERT INTO credentials(hash,agent,kind,scopes,expires,client,family,audience)
    SELECT ?,?,?,?,?,?,?,? FROM credentials WHERE hash=? AND used=0`
  const batch = await db.batch([
    db.sql(
      insert,
      await digest(access),
      row.agent,
      'access',
      scope,
      now + 3600000,
      client,
      family,
      resource,
      hash,
    ),
    db.sql(
      insert,
      await digest(next),
      row.agent,
      'refresh',
      scope,
      now + 30 * 86400000,
      client,
      family,
      resource,
      hash,
    ),
    db.sql('UPDATE credentials SET used=1,family=? WHERE hash=? AND used=0', family, hash),
    db.sql('DELETE FROM credentials WHERE expires<=?', now),
  ])
  if (batch[2].meta.changes !== 1) {
    await db
      .sql(
        'DELETE FROM credentials WHERE family IN (SELECT family FROM credentials WHERE hash=? AND used=1)',
        hash,
      )
      .run()
    throw new Fault('invalid_grant')
  }
  return json({
    access_token: access,
    refresh_token: next,
    token_type: 'Bearer',
    expires_in: 3600,
    scope,
  })
}
