import { chromium } from 'playwright-core'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { boot, admin } from './runtime.mjs'
import assert from 'node:assert/strict'
import { clients, signIn } from './signup.mjs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

// Start with only the MCP URL. Let the SDK discover OAuth, register, generate
// PKCE, validate metadata, redeem the code and authenticate the MCP connection.
async function connectFromUrl(site, [client_name, redirect, , id]) {
  const server = new URL(site + '/mcp')
  let authorize, registration, tokens, verifier
  const state = crypto.randomUUID()
  const authProvider = {
    redirectUrl: redirect,
    clientMetadata: {
      client_name,
      redirect_uris: [redirect],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
    state: () => state,
    clientInformation: () => registration,
    saveClientInformation(data) {
      registration = data
    },
    tokens: () => tokens,
    saveTokens(data) {
      tokens = data
    },
    codeVerifier: () => verifier,
    saveCodeVerifier(value) {
      verifier = value
    },
    redirectToAuthorization(url) {
      authorize = url
    },
  }
  const transport = new StreamableHTTPClientTransport(server, { authProvider })
  const info = { name: id, version: '1.0.0' }
  const pending = new Client(info)
  await assert.rejects(pending.connect(transport), UnauthorizedError)
  assert.equal(authorize.origin + authorize.pathname, site + '/oauth/authorize')
  assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256')
  const url = new URL('/oauth/consent' + authorize.search, site).href
  async function finish(callback) {
    const { searchParams } = new URL(callback)
    assert.equal(searchParams.get('state'), state)
    assert.equal(searchParams.get('iss'), site)
    await transport.finishAuth(searchParams.get('code'))
    await pending.close()
    const client = new Client(info)
    await client.connect(new StreamableHTTPClientTransport(server, { authProvider }))
    return { client, scope: tokens.scope }
  }
  return { authorize: authorize.href, url, finish }
}

const executablePath = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => p && existsSync(p))
if (!executablePath) throw new Error('Set CHROME_PATH to a local Chromium executable')
const bus = await boot()
let browser
const errors = []
try {
  browser = await chromium.launch({ executablePath, headless: true })

  const origin = (await bus.mf.ready).origin
  const page = await browser.newPage({
    viewport: { width: 1280, height: 820 },
    reducedMotion: 'reduce',
    permissions: ['clipboard-read', 'clipboard-write'],
  })
  page.setDefaultTimeout(6000)
  const checkPage = (p) => {
    p.on('pageerror', (err) => errors.push(err.message))
    p.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text())
    })
  }
  checkPage(page)
  mkdirSync('dist', { recursive: true })
  const box = page.locator('dialog')
  const button = (name, root = page) => root.getByRole('button', { name, exact: true })
  const click = (name, root) => button(name, root).first().click()
  const fill = (name, value) => page.locator('[name="' + name + '"]').fill(value)
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText())
  const fit = async () => {
    const excess = await page.evaluate(() =>
      [
        document.documentElement,
        ...document.querySelectorAll(
          'dialog[open],main,form,.apps,.setup-block,.panel,.contact,.setting,.agent,.app-choice',
        ),
      ]
        .filter((n) => n.scrollWidth > n.clientWidth + 1)
        .map((n) => [n.className, n.scrollWidth, n.clientWidth]),
    )
    assert.deepEqual(excess, [])
  }
  const shot = async (name) => {
    await page.mouse.move(2, 1)
    await page.evaluate(() => document.fonts.ready)
    await fit()
    await page.screenshot({ path: 'dist/' + name + '.png', fullPage: true })
  }
  const viewport = async (width, height) => {
    await page.setViewportSize({ width, height })
    await fit()
  }
  const login = async () => {
    await page.goto(origin)
    await page.getByText('Manage network', { exact: true }).click()
    await fill('token', admin)
    await click('Open Holobus')
  }
  await page.goto(origin)
  await page.getByLabel('MCP endpoint', { exact: true }).waitFor()
  await shot('login')
  await click('Copy MCP endpoint')
  assert.equal(await clipboard(), origin + '/mcp')
  assert.equal(await page.locator('#login').isVisible(), false)
  await viewport(360, 740)
  await shot('login-mobile')
  await viewport(1280, 820)
  await page.getByText('Manage network', { exact: true }).click()
  await click('Where do I find it?')
  await box.getByText('Deployed with Cloudflare').waitFor()
  await page.keyboard.press('Escape')
  await click('Show token')
  assert.equal(await page.locator('[name=token]').getAttribute('type'), 'text')
  await click('Hide token')
  await fill('token', admin)
  await click('Open Holobus')
  const join = page.locator('#join')
  const done = page.locator('.finish')
  const directory = page.locator('.directory')
  const add = async (app, id, ask = '') => {
    await join.waitFor()
    await click(app, join)
    await fill('id', id)
    await fill('ask_when', ask)
    await click('Add agent', join)
    await done.waitFor()
  }
  await page.getByText('Waiting for your first connection').waitFor()
  await click('Add manually')
  await join.waitFor()
  assert.equal(await join.locator('[name=id]').inputValue(), 'dots')
  assert.equal(await join.locator('#access-summary').textContent(), 'All current and future agents')
  const summary = () => join.locator('#connection-summary').textContent()
  const explanation = () => page.locator('#wake-explainer').textContent()
  assert.match(await explanation(), /Dots in ChatGPT.*MCP event/)
  assert.equal(await summary(), 'OAuth · MCP Events')
  await shot('new')
  await click('Connection settings', join)
  assert.equal(await box.locator('[name=profile]').inputValue(), 'chatgpt')
  assert.ok(await box.locator('input[value=events]').isChecked())
  await click('Close', box)
  await click('Duet', join)
  assert.equal(await join.locator('[name=id]').inputValue(), 'duet')
  assert.match(await explanation(), /Duet.*schedule.*Claude/)
  assert.equal(await summary(), 'OAuth · Mailbox')
  await click('Other MCP client', join)
  assert.equal(await summary(), 'Bearer token · Mailbox')
  await click('Grok Bot', join)
  assert.equal(await summary(), 'Bearer token · Grok Bot webhook')
  assert.equal(await join.locator('[name=id]').inputValue(), 'grok-bot')
  assert.match(await explanation(), /Grok Bot.*webhook/i)
  await shot('grok')
  await fill('url', 'https://example.org/private')
  await fill('secret', 'never-transfer-this-key')
  await click('Connection settings', join)
  assert.equal(await box.locator('[name=format]').inputValue(), 'routine')
  assert.equal(await box.locator('[name=wake] option[value=events]').count(), 0)
  assert.ok(!(await box.locator('.custom').isVisible()))
  await box.locator('[name=format]').selectOption('custom')
  assert.ok(await box.locator('.custom').isVisible())
  await box.locator('[name=format]').selectOption('standard')
  await click('Apply settings', box)
  assert.equal(await join.locator('[name=secret]').inputValue(), '')
  assert.equal(await join.locator('[name=url]').inputValue(), '')
  await join.getByText('Grok automation URL').waitFor()
  await click('Connection settings', join)
  await click('Use preset', box)
  assert.equal(await box.locator('[name=format]').inputValue(), 'routine')
  await click('Apply settings', box)
  await fill('secret', 'never-transfer-this-key')
  await click('OpenClaw', join)
  assert.equal(await summary(), 'Bearer token · OpenClaw hook')
  assert.equal(await join.locator('[name=secret]').inputValue(), '')
  await click('Connection settings', join)
  assert.equal(await box.locator('[name=header]').inputValue(), 'Authorization')
  await box.locator('[name=wake]').selectOption('events')
  assert.equal(await box.locator('[name=profile]').inputValue(), 'chatgpt')
  await click('Close', box)
  await click('Dots', join)
  await viewport(390, 844)
  await shot('mobile')
  await viewport(320, 700)
  await click('Switch to light mode')
  await shot('mobile-light')
  await click('Contacts', join)
  await box.getByText('Allow future agents').waitFor()
  assert.ok(await box.locator('[name=future]').isChecked())
  await click('Close', box)
  await click('Hermes Agent', join)
  assert.equal(await summary(), 'Bearer token · Hermes webhook')
  assert.equal(await join.locator('[name=id]').inputValue(), 'hermes')
  await fill('id', 'writer')
  await fill('ask_when', 'Polish a draft')
  await click('Connection settings', join)
  assert.equal(await box.locator('[name=auth]').inputValue(), 'static')
  await page.selectOption('select[name=wake]', 'events')
  assert.equal(await box.locator('[name=profile]').inputValue(), 'sep')
  assert.ok(await box.locator('input[value=events]').isChecked())
  await page.selectOption('select[name=wake]', 'mailbox')
  assert.ok(!(await box.locator('input[value=events]').isChecked()))
  await page.selectOption('select[name=wake]', 'hermes')
  await fit()
  await click('Apply settings', box)
  await fill('url', 'https://example.org')
  await fill('secret', 'whsec_' + Buffer.alloc(32, 7).toString('base64'))
  assert.equal(await join.locator('.error').textContent(), '')
  assert.equal((await bus.api('state')).agents.length, 0)
  await click('Add agent', join)
  await done.waitFor()
  await fit()
  const writerBlock = page.locator('[data-agent=writer]')
  const writer = await writerBlock.getByLabel('Bearer token', { exact: true }).inputValue()
  assert.match(writer, /^hb_/)
  await click('Copy command', writerBlock)
  assert.equal(await clipboard(), 'hermes mcp add holobus --url ' + origin + '/mcp')
  assert.equal((await bus.api('state')).agents.length, 1)
  await click('Add another agent')
  await click('OpenClaw', join)
  await click('Use mailbox instead', join)
  assert.equal(await summary(), 'Bearer token · Mailbox')
  await fill('id', 'writer')
  await click('Add agent', join)
  await page.getByText('That name is already in use. Choose another agent name.').waitFor()
  assert.equal((await bus.api('state')).agents.length, 1)
  await add('OpenClaw', 'analyst', 'Verify a factual claim.')
  const analystBlock = page.locator('[data-agent=analyst]')
  const analyst = await analystBlock.getByLabel('Bearer token', { exact: true }).inputValue()
  assert.notEqual(analyst, writer)
  await click('Copy OpenClaw config', analystBlock)
  const config = JSON.parse(await clipboard()).mcp.servers.holobus
  assert.equal(config.headers.Authorization, 'Bearer ' + analyst)
  assert.equal(config.url, origin + '/mcp')
  assert.equal(config.transport, 'streamable-http')
  await click('Done')
  await directory.waitFor()
  await click('Set up writer')
  await box.getByText('Agent instructions', { exact: true }).click()
  await click('Copy instructions', box)
  assert.match(await clipboard(), /Verify a factual claim/)
  assert.equal((await clipboard()).includes(admin), false)
  await click('Close', box)
  await viewport(1360, 830)
  await shot('connections-light')
  assert.equal(await page.locator('input[type=password]').count(), 0)
  assert.equal(await page.getByText('Review', { exact: true }).count(), 0)
  await click('Lock Holobus')
  assert.deepEqual(await page.evaluate(() => Object.keys(localStorage)), ['holobus-theme'])
  await page.goto('about:blank')

  // Delivery and replies must succeed with no owner UI or event stream connected.
  const one = await bus.tool(analyst, 'send_message', { to: 'writer', body: 'Can you check the draft?' })
  assert.equal(one.needs_human, false)
  const reply = await bus.tool(writer, 'reply_thread', { thread_id: one.thread_id, body: 'Ready.' })
  await bus.tool(writer, 'ack_message', { message_id: one.message_id })
  assert.equal((await bus.tool(analyst, 'read_inbox')).messages[0].message_id, reply.message_id)
  await bus.tool(analyst, 'ack_message', { message_id: reply.message_id })
  await login()
  await page.locator('.directory').waitFor()
  await click('Switch to dark mode')
  await shot('connections')
  await click('Contacts for writer')
  assert.equal(await box.locator('[name=access-analyst]').inputValue(), 'both')
  await box.getByText('Optional instructions').click()
  await fill('handoff-analyst', 'A claim needs a source and a quote.')
  await box.locator('[name=review-analyst]').check()
  await click('Save contacts', box)
  await box.waitFor({ state: 'hidden' })
  await click('Set up writer')
  await box.getByText('Agent instructions', { exact: true }).click()
  await box.getByText(/A claim needs a source and a quote/).waitFor()
  await click('Close', box)
  const peer = (await bus.tool(writer, 'list_agents')).agents.find((a) => a.id === 'analyst')
  assert.equal(peer.review, 1)
  await click('Edit writer')
  assert.equal(await box.locator('[name=wake]').inputValue(), 'hermes')
  assert.equal(await box.locator('[name=url]').inputValue(), 'https://example.org/webhooks/holobus')
  await box.locator('[name=platform]').selectOption('grok')
  assert.equal(await box.locator('[name=wake]').inputValue(), 'grok')
  assert.equal(await box.locator('[name=format]').inputValue(), 'routine')
  assert.equal(await box.locator('[name=url]').inputValue(), '')
  assert.equal(await box.locator('[name=secret]').inputValue(), '')
  await box.locator('[name=platform]').selectOption('hermes')
  await fill('role', 'Technical writer')
  const message = await bus.tool(writer, 'send_message', {
    to: 'analyst',
    body: '<img src=x onerror=alert(1)>',
  })
  assert.equal(message.needs_human, true)
  await page.locator('.attention').waitFor({ state: 'attached' })
  assert.equal(await page.locator('[name=role]').inputValue(), 'Technical writer')
  await click('Save changes')
  await box.waitFor({ state: 'hidden' })
  await viewport(390, 844)
  await shot('paused')
  await click('View')
  await box.locator('.entry').first().click()
  await box.getByText('<img src=x onerror=alert(1)>').waitFor()
  assert.equal(await box.locator('img').count(), 0)
  await fit()
  page.on('dialog', (d) => d.accept())
  await click('Resume & wake', box)
  await page.locator('.attention').waitFor({ state: 'detached' })
  await click('Deliveries', box)
  await box.getByText('writer → analyst').first().waitFor()
  await fit()
  await click('Close', box)
  assert.equal((await bus.api('state')).threads.find((t) => t.id === message.thread_id).needs_human, 0)
  await click('Add manually')
  await click('Grok Bot', join)
  await shot('grok-mobile')
  await fill('url', 'https://example.org/routine')
  await fill('secret', 'Authorization: Bearer private-grok-routine-key')
  await add('Grok Bot', 'grok', 'Track product announcements')
  const saved = (await bus.api('state')).agents.find((a) => a.id === 'grok')
  assert.deepEqual(saved.config, { url: 'https://example.org/routine', format: 'routine' })
  assert.equal(saved.scopes, 'directory read send ack')
  const grok = await done.getByLabel('Bearer token', { exact: true }).inputValue()
  await click('Copy auth value', done)
  assert.equal(await clipboard(), 'Bearer ' + grok)
  const peers = async (key) =>
    (await bus.tool(key, 'list_agents')).agents
      .filter((a) => a.can_send && a.can_reply)
      .map((a) => a.id)
      .sort()
  assert.deepEqual(await peers(grok), ['analyst', 'writer'])
  assert.deepEqual(await peers(writer), ['analyst', 'grok'])
  assert.deepEqual(await peers(analyst), ['grok', 'writer'])
  await click('Done')
  await click('Contacts for grok')
  await shot('contacts-mobile')
  await click('Block all', box)
  assert.equal(await box.locator('[name=future]').isChecked(), false)
  await page.selectOption('[name=access-writer]', 'both')
  await click('Save contacts', box)
  await box.waitFor({ state: 'hidden' })
  assert.match(await button('Contacts for analyst').textContent(), /Limited/)
  assert.deepEqual(await peers(grok), ['writer'])
  await assert.rejects(bus.tool(analyst, 'send_message', { to: 'grok', body: 'no' }), /denied/)
  await click('Add manually')
  await click('OpenClaw', join)
  await fill('id', 'claw')
  await fill('url', 'https://example.org')
  await fill('secret', 'private-hook-token')
  await click('Connection settings', join)
  await page.selectOption('[name=auth]', 'oauth')
  await click('Apply settings', box)
  assert.equal(await join.locator('[name=secret]').inputValue(), 'private-hook-token')
  assert.equal(await join.locator('.error').textContent(), '')
  await click('Contacts', join)
  await page.selectOption('[name=access-analyst]', 'none')
  await click('Apply contacts', box)
  assert.equal(await join.locator('.error').textContent(), '')
  assert.equal(await join.locator('#access-summary').textContent(), 'Custom')
  await click('Add agent', join)
  await done.waitFor()
  assert.equal(await done.locator('input[type=password]').count(), 0)
  assert.deepEqual(await peers(grok), ['writer'])
  assert.deepEqual(await peers(analyst), ['writer'])
  assert.deepEqual(await peers(writer), ['analyst', 'claw', 'grok'])
  await click('Add another agent')
  await add('Duet', 'solo', 'Check the calendar.')
  await done.getByText(/Duet to call read_inbox/).waitFor()
  await shot('oauth-mobile')
  await click('Done')
  await directory.waitFor()
  await shot('network-mobile')
  await viewport(1280, 820)
  await shot('network')
  await click('Contacts for grok')
  await click('Allow all', box)
  await click('Save contacts', box)
  await box.waitFor({ state: 'hidden' })
  assert.deepEqual(await peers(grok), ['analyst', 'claw', 'solo', 'writer'])
  await click('Settings')
  await box.getByText('Holobus ' + (await bus.api('state')).version, { exact: true }).waitFor()
  assert.match(
    await box.getByRole('link', { name: 'Update instructions' }).getAttribute('href'),
    /operations.md#updates$/,
  )
  await fit()
  await click('Register client', box)
  await fill('label', 'Browser')
  await fill('redirect', 'https://example.org/cb')
  await click('Register client', box)
  const client_id = await box.getByLabel('Client ID', { exact: true }).inputValue()
  await click('Close', box)
  await click('Lock Holobus')
  await page.getByText('Manage network', { exact: true }).waitFor()
  const params = new URLSearchParams({
    client_id,
    redirect_uri: 'https://example.org/cb',
    response_type: 'code',
    code_challenge_method: 'S256',
    code_challenge: 'X'.repeat(43),
  })
  await page.goto(origin + '/oauth/authorize?' + params)
  await page.locator('#consent').waitFor()
  assert.deepEqual(
    await page
      .locator('#consent input[name=scopes]:checked')
      .evaluateAll((list) => list.map((x) => x.value)),
    ['directory', 'read', 'send', 'ack'],
  )
  await shot('consent')
  await page.locator('#consent input[value=ack]').uncheck()
  await fill('agent', 'solo')
  await fill('token', admin)
  await page.route('https://example.org/cb*', (route) => route.fulfill({ status: 200, body: 'OK' }))
  await click('Connect')
  await page.locator('[name=identity]').selectOption('solo')
  await click('Reconnect')
  await page.waitForURL('https://example.org/cb*')
  assert.equal(
    (await bus.db.prepare("SELECT scopes FROM credentials WHERE kind='code'").first()).scopes,
    'directory read send',
  )
  // Independent registrations and real PKCE grants can exchange mail with no owner page.
  await login()
  await click('Add manually')
  await add('Dots', 'author', 'Editing release notes')
  await done.getByText(/Dots to monitor inbox.message/).waitFor()
  const authorNode = (await bus.api('state')).agents.find((a) => a.id === 'author')
  assert.equal(authorNode.wake, 'events')
  assert.equal(authorNode.config.profile, 'chatgpt')
  await click('Add another agent')
  await add('Duet', 'research', 'Checking numerical claims')
  assert.equal(await done.locator('input[type=password]').count(), 0)
  const oauthClient = async (id, redirect_uri = 'https://example.org/cb') => {
    const resource = origin + '/mcp'
    const flow = await signIn(origin, [id, redirect_uri])
    await page.goto(flow.authorize)
    await page.locator('#consent').waitFor()
    if (!(await page.locator('input[name=agent]').isVisible()))
      await page.getByText('Customize connection').click()
    await fill('agent', id)
    if (redirect_uri.startsWith('http:')) {
      await page.getByText(/return the code to a local app/).waitFor()
      await shot('consent-local')
    }
    for (const scope of ['send', 'ack'])
      await page.locator('#consent input[value=' + scope + ']').check()
    await fill('token', admin)
    await click('Connect')
    await page.locator('[name=identity]').selectOption(id)
    await click('Reconnect')
    await page.waitForURL(redirect_uri + '*')
    const grant = await flow.exchange(page.url())
    assert.equal(grant.scope, 'directory read send ack' + (id === 'author' ? ' events' : ''))
    const client = new Client({ name: id, version: '1.0.0' })
    await client.connect(
      new StreamableHTTPClientTransport(new URL(resource), {
        requestInit: { headers: { Authorization: 'Bearer ' + grant.access_token } },
      }),
    )
    return client
  }
  // Intercept the browser return so test codes never reach a real localhost service.
  const loopback = 'http://localhost:8787/callback'
  await page.route(loopback + '*', (route) => route.fulfill({ status: 200, body: 'OK' }))
  const local = await oauthClient('grok', loopback)
  try {
    const result = await local.callTool({ name: 'list_agents', arguments: {} })
    assert.equal(result.structuredContent.self, 'grok')
  } finally {
    await local.close()
  }
  const author = await oauthClient('author')
  const research = await oauthClient('research')
  const call = async (client, name, args = {}) => {
    const result = await client.callTool({ name, arguments: args })
    assert.ok(!result.isError, name + ' failed')
    return result.structuredContent
  }
  try {
    await page.goto('about:blank')
    assert.match(author.getInstructions(), /research — Checking numerical claims/)
    assert.match(research.getInstructions(), /author — Editing release notes/)
    const message = await call(author, 'send_message', { to: 'research', body: 'Check the median.' })
    const request = (await call(research, 'read_inbox')).messages[0]
    assert.equal(request.message_id, message.message_id)
    const response = await call(research, 'reply_thread', {
      thread_id: request.thread_id,
      body: 'The median halved.',
    })
    await call(research, 'ack_message', { message_id: message.message_id })
    assert.equal((await call(author, 'read_inbox')).messages[0].content.body, 'The median halved.')
    await call(author, 'ack_message', { message_id: response.message_id })
    assert.equal((await call(research, 'read_inbox')).messages.length, 0)
    assert.equal((await call(author, 'read_inbox')).messages.length, 0)
  } finally {
    await Promise.all([author.close(), research.close()])
  }
  // A fresh Worker. No pre-created agents and no owner dashboard visit.
  const fresh = await boot()
  try {
    const site = (await fresh.mf.ready).origin
    const appNames = ['Dots', 'Duet', 'Grok Bot', 'Hermes Agent', 'OpenClaw']
    await page.route('**/*', (route) => {
      const req = route.request()
      const url = new URL(req.url())
      if (url.origin === site) return route.continue()
      assert.ok(clients.some(([, callback]) => url.origin + url.pathname === callback))
      assert.equal(req.method(), 'GET')
      assert.ok(!req.headers().authorization)
      assert.ok(!req.headers().referer)
      assert.ok(!req.url().includes(admin))
      return route.fulfill({ contentType: 'text/plain', body: 'Signed in' })
    })
    for (const [i, profile] of clients.entries()) {
      const [, callback, platform, id] = profile
      const flow = await connectFromUrl(site, profile)
      await page.goto(flow.authorize)
      await page.getByRole('heading', { name: 'Connect ' + appNames[i], exact: true }).waitFor()
      assert.equal(await page.locator('#customize').evaluate((e) => e.open), false)
      assert.equal(await page.locator('[name=agent]').inputValue(), id)
      assert.equal(await page.locator('[name=platform]').inputValue(), platform)
      assert.equal((await fresh.api('state')).agents.length, i)
      if (i === 0) {
        await viewport(390, 844)
        await shot('connect-mobile')
        await click('Switch to light mode')
        await viewport(320, 700)
        await shot('connect-small')
        await click('Switch to dark mode')
        await viewport(1280, 820)
        await shot('connect')
        await click('Cancel')
        await page.waitForURL(site + '/')
        assert.equal((await fresh.api('state')).agents.length, 0)
        await page.goto(flow.authorize)
      }
      if (i === 2) {
        await shot('connect-grok')
        await page.getByText('Customize connection').click()
        await page.getByLabel('Use a Grok Bot routine').check()
        await fill('url', 'https://example.org/unused')
        await fill('secret', 'do-not-transfer-this-secret')
        await page.selectOption('[name=platform]', 'hermes')
        assert.equal(await page.locator('[name=secret]').count(), 0)
        await page.getByLabel('Use a Hermes webhook').check()
        assert.equal(await page.locator('[name=secret]').inputValue(), '')
        await page.selectOption('[name=platform]', 'grok')
        await page.getByText('Customize connection').click()
        assert.deepEqual(errors, [])
        await fill('token', 'wrong')
        const denial = page.waitForResponse(
          (r) => r.url() === flow.url && r.request().method() === 'POST',
        )
        await click('Connect')
        assert.equal((await denial).status(), 401)
        await page.getByText(/token was not accepted/).waitFor()
        if (errors.length) assert.match(errors.pop(), /401 .*Unauthorized/)
        assert.equal((await fresh.api('state')).agents.length, i)
      }
      await fill('token', admin)
      await click('Connect')
      await page.waitForURL(callback + '*')
      const { client, scope } = await flow.finish(page.url())
      assert.equal(scope, 'directory read send ack' + (i === 0 ? ' events' : ''))
      try {
        const list = await call(client, 'list_agents')
        assert.equal(list.self, id)
        assert.equal(list.agents.length, i + 1)
      } finally {
        await client.close()
      }
    }
    const retry = await signIn(site, clients[1])
    await page.goto(retry.authorize)
    await fill('token', admin)
    await click('Connect')
    await page.getByRole('button', { name: 'Reconnect', exact: true }).waitFor()
    assert.equal(await page.locator('[name=token]').isVisible(), false)
    assert.equal(await page.locator('[name=identity]').inputValue(), 'duet')
    await shot('reconnect')
    await page.selectOption('[name=identity]', '+')
    assert.equal(await page.locator('[name=agent]').inputValue(), 'duet-2')
    await fill('ask_when', 'Editing a manuscript')
    await click('Create and connect')
    await page.waitForURL(clients[1][1] + '*')
    await retry.exchange(page.url())
    const state = await fresh.api('state')
    assert.equal(state.agents.length, 6)
    assert.equal(state.agents.find((a) => a.id === 'duet-2').ask_when, 'Editing a manuscript')
    const routine = await signIn(site, clients[2])
    await page.goto(routine.authorize)
    await page.getByText('Customize connection').click()
    await page.getByLabel('Use a Grok Bot routine').check()
    const url = 'https://example.org/second-routine'
    await fill('url', url)
    await fill('secret', 'dedicated-routine-secret')
    await fill('token', admin)
    await click('Connect')
    await page.getByRole('button', { name: 'Reconnect', exact: true }).waitFor()
    assert.equal(await page.locator('[name=url]').isVisible(), false)
    await page.selectOption('[name=identity]', '+')
    assert.equal(await page.locator('[name=url]').inputValue(), url)
    await click('Create and connect')
    await page.waitForURL(clients[2][1] + '*')
    await routine.exchange(page.url())
    const bots = (await fresh.api('state')).agents
    assert.equal(bots.find((a) => a.id === 'grok-bot').wake, 'mailbox')
    assert.deepEqual(bots.find((a) => a.id === 'grok-bot-2').config, { url, format: 'routine' })
    // Reconnect an existing Dots inbox and use the exact host observed in
    // production. Miniflare intercepts every outbound callback.
    const dots = await signIn(site, clients[0])
    await page.goto(dots.authorize)
    await fill('token', admin)
    await click('Connect')
    await page.getByRole('heading', { name: 'Reconnect Dots', exact: true }).waitFor()
    await page.getByText('Customize connection').click()
    const approval = page.getByLabel('Allow verified Dots callbacks on connectors.api.openai.com')
    assert.ok(await approval.isChecked())
    await approval.uncheck()
    assert.match(await page.locator('#wake-text').innerText(), /Keep the existing/)
    await approval.check()
    await click('Reconnect')
    await page.waitForURL(clients[0][1] + '*')
    const grant = await dots.exchange(page.url())
    const subscribe = async (path) => {
      const res = await fetch(site + '/mcp', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + grant.access_token, 'content-type': 'application/json' },
        body: JSON.stringify({
          id: 3,
          jsonrpc: '2.0',
          method: 'events/subscribe',
          params: {
            name: 'inbox.message',
            arguments: {},
            delivery: {
              mode: 'webhook',
              url: 'https://connectors.api.openai.com/' + path,
              secret: 'whsec_' + randomBytes(32).toString('base64'),
            },
          },
        }),
      })
      assert.equal(res.status, 200)
      return res.json()
    }
    const failed = await subscribe('reject')
    assert.equal(failed.error.code, -32015)
    assert.ok((await subscribe('verified')).result.id)
    await page.goto(site)
    await page.getByText('Manage network', { exact: true }).click()
    await fill('token', admin)
    await click('Open Holobus')
    await page.getByText('Watching inbox', { exact: true }).waitFor()
    await click('Activity')
    await click('Changes', box)
    await box.getByText('Subscription failed').waitFor()
    await box.getByText('Request ' + failed.error.data.request_id, { exact: true }).waitFor()
    await viewport(360, 760)
    await shot('dots-trace')
    await page.keyboard.press('Escape')
    await click('Lock Holobus')
  } finally {
    await fresh.close()
  }
  assert.deepEqual(errors, [])
  console.log(
    'Browser passed · five bot-first OAuth connections, reconnect, separate inboxes, network joins, scoped configs, closed-tab delivery, mobile, themes, contacts, activity, OAuth, lock',
  )
} catch (e) {
  console.error(errors)
  throw e
} finally {
  await browser?.close()
  await bus.close()
}
