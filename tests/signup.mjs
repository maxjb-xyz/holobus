import { createHash, randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'

export const clients = [
  ['ChatGPT', 'https://chatgpt.com/connector_platform_oauth_redirect', 'chatgpt', 'dots'],
  ['Claude', 'https://claude.ai/api/mcp/auth_callback', 'claude', 'duet'],
  ['Grok Bot', 'http://localhost:8787/callback', 'grok', 'grok-bot'],
  ['Hermes Agent', 'http://127.0.0.1:49123/callback', 'hermes', 'hermes'],
  ['OpenClaw MCP', 'http://127.0.0.1:18789/oauth/mcp/callback', 'openclaw', 'openclaw'],
]

export async function signIn(origin, client, scope, send = fetch) {
  const [client_name, redirect_uri] = client
  const resource = origin + '/mcp'
  const registration = await send(origin + '/oauth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name, redirect_uris: [redirect_uri] }),
  })
  assert.equal(registration.status, 201, client_name)
  const { client_id } = await registration.json()
  const code_verifier = randomBytes(32).toString('base64url')
  const state = randomBytes(16).toString('hex')
  const query = new URLSearchParams({
    resource,
    client_id,
    redirect_uri,
    response_type: 'code',
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(code_verifier).digest('base64url'),
    state,
    ...(scope ? { scope } : {}),
  })
  const url = origin + '/oauth/consent?' + query
  const authorize = origin + '/oauth/authorize?' + query
  const approve = (body, owner) =>
    send(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + owner },
      body: JSON.stringify(body),
    })
  const exchange = async (location) => {
    const callback = new URL(location)
    assert.equal(callback.origin + callback.pathname, redirect_uri)
    assert.equal(callback.searchParams.get('iss'), origin)
    assert.equal(callback.searchParams.get('state'), state)
    assert.ok(callback.searchParams.get('code'))
    const result = await send(origin + '/oauth/token', {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id,
        resource,
        redirect_uri,
        code_verifier,
        code: callback.searchParams.get('code'),
      }),
    })
    assert.equal(result.status, 200)
    return result.json()
  }
  return { query, url, authorize, approve, exchange }
}
