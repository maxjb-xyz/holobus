import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { boot, admin, origin } from './runtime.mjs'

test('OAuth discovery, redirect binding, owner approval, PKCE, rotation and family replay revocation', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  const { request, add, tool } = bus
  await add('duet', { static: false })
  const meta = await (await request('/.well-known/oauth-authorization-server')).json()
  assert.deepEqual(meta.code_challenge_methods_supported, ['S256'])
  const redirect_uri = 'https://client.example.org/callback'
  const { client_id } = await (
    await request('/oauth/register', null, { redirect_uris: [redirect_uri] })
  ).json()
  assert.ok(client_id)
  const verifier = randomBytes(32).toString('base64url')
  const code_challenge = createHash('sha256').update(verifier).digest('base64url')
  const params = new URLSearchParams({
    client_id,
    redirect_uri,
    response_type: 'code',
    code_challenge,
    code_challenge_method: 'S256',
    resource: origin + '/mcp',
    scope: 'directory read',
    state: 'opaque',
  })
  const path = '/oauth/consent?' + params
  assert.equal((await request(path, admin, { agent: 'duet', scope: 'send' })).status, 400)
  assert.equal((await request(path, 'wrong', { agent: 'duet' })).status, 401)
  assert.equal(
    (await request(path.replace('client.example.org', 'bad.example.org'), admin, { agent: 'duet' }))
      .status,
    400,
  )
  const grant = async () =>
    new URL((await (await request(path, admin, { agent: 'duet' })).json()).location)
  const location = await grant()
  assert.equal(location.searchParams.get('state'), 'opaque')
  const code = location.searchParams.get('code')
  const token = (body) =>
    request('/oauth/token', null, new URLSearchParams({ client_id, ...body }).toString(), {
      'content-type': 'application/x-www-form-urlencoded',
    })
  const exchange = { code, redirect_uri, grant_type: 'authorization_code', code_verifier: verifier }
  assert.equal((await token({ ...exchange, resource: 'https://bad.example.org' })).status, 400)
  assert.equal((await token({ ...exchange, code_verifier: 'x'.repeat(43) })).status, 400)
  const result = await (await token(exchange)).json()
  assert.equal((await tool(result.access_token, 'list_agents')).self, 'duet')
  const alias = await bus.mf.dispatchFetch('https://other.example.org/mcp', {
    headers: { authorization: 'Bearer ' + result.access_token },
  })
  assert.equal(alias.status, 401)
  await assert.rejects(tool(result.access_token, 'send_message', { to: 'a', body: 'x' }), /Scope/)
  const refresh = { grant_type: 'refresh_token', refresh_token: result.refresh_token }
  assert.equal((await token({ ...refresh, scope: 'send' })).status, 400)
  const next = await (await token(refresh)).json()
  assert.notEqual(next.refresh_token, result.refresh_token)
  assert.equal((await token(refresh)).status, 400)
  assert.equal((await request('/mcp', next.access_token, {})).status, 401)
  assert.equal((await token(exchange)).status, 400)
  const rebound = { ...exchange, code: (await grant()).searchParams.get('code') }
  const results = await Promise.all([token(rebound), token(rebound)])
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 400])
})

test('confidential clients require the registered secret and can revoke their grant', async (t) => {
  const bus = await boot()
  t.after(bus.close)
  await bus.add('dots', { static: false })
  const redirect_uri = 'https://plugin.example.org/oauth'
  for (const mode of ['manual', 'client_secret_post', 'client_secret_basic']) {
    const client =
      mode === 'manual'
        ? await bus.api('client', { label: 'Plugin', redirect: redirect_uri, confidential: true })
        : await (
            await bus.request('/oauth/register', null, {
              token_endpoint_auth_method: mode,
              redirect_uris: [redirect_uri],
            })
          ).json()
    const { client_id, client_secret } = client
    assert.ok(client_secret)
    const code_verifier = randomBytes(32).toString('base64url')
    const code_challenge = createHash('sha256').update(code_verifier).digest('base64url')
    const auth = new URLSearchParams({
      client_id,
      redirect_uri,
      response_type: 'code',
      code_challenge,
      code_challenge_method: 'S256',
    })
    const consent = await bus.request('/oauth/consent?' + auth, admin, { agent: 'dots' })
    const code = new URL((await consent.json()).location).searchParams.get('code')
    const headers = { 'content-type': 'application/x-www-form-urlencoded' }
    const p = new URLSearchParams({
      client_id,
      redirect_uri,
      code,
      code_verifier,
      grant_type: 'authorization_code',
    })
    assert.equal((await bus.request('/oauth/token', null, p.toString(), headers)).status, 401)
    if (mode === 'client_secret_basic')
      headers.authorization = 'Basic ' + Buffer.from(client_id + ':' + client_secret).toString('base64')
    else p.set('client_secret', client_secret)
    const tokens = await (await bus.request('/oauth/token', null, p.toString(), headers)).json()
    assert.equal(tokens.scope, 'directory read')
    assert.equal((await bus.tool(tokens.access_token, 'list_agents')).self, 'dots')
    p.set('token', tokens.refresh_token)
    assert.equal((await bus.request('/oauth/revoke', null, p.toString(), headers)).status, 200)
    assert.equal((await bus.request('/mcp', tokens.access_token, {})).status, 401)
  }
})
