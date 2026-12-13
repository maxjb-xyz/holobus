import {
  $,
  esc,
  platforms,
  wakes,
  endpoint,
  mark,
  ic,
  logo,
  btn,
  tool,
  small,
  submit,
  date,
  age,
  field,
  select,
  error,
  empty,
  nameAttrs,
  note,
  ownerField,
  reveal,
  defaultScope,
  scopeFields,
  network,
} from './ui.js'

const app = $('#app'),
  dialog = $('dialog')
const agents = () => state.agents
const find = (id) => agents().find((a) => a.id === id)
const routes = (id) => state.routes.filter((r) => r.src === id).map((r) => r.dst)
const rule = (src, dst) => state.routes.find((r) => r.src === src && r.dst === dst)
const paused = () => state.threads.filter((t) => t.needs_human)
const enabled = () => agents().filter((a) => a.enabled)
const provider = (a) => platforms[a.platform].name
const status = (a) =>
  !a.enabled
    ? 'Disabled'
    : !a.scopes && !a.grants
      ? 'Needs authorization'
      : a.last_seen
        ? 'Last used ' + age(a.last_seen).toLowerCase()
        : a.grants
          ? 'Authorized'
          : 'Not used yet'
let token = '',
  state,
  session,
  version = 0,
  applied = 0,
  online = false,
  timer
let draft = null,
  screen = 'login',
  currentPanel = '',
  panelId = '',
  savedFocus
let theme = 'dark'
try {
  if (localStorage.getItem('holobus-theme') === 'light') theme = 'light'
} catch {}
document.documentElement.dataset.theme = theme
const toggle = () =>
  tool(
    'Switch to ' + (theme === 'dark' ? 'light' : 'dark') + ' mode',
    theme === 'dark' ? 'sun' : 'moon',
    'theme',
  )
function notice(msg) {
  clearTimeout(timer)
  const el = $('#toast')
  el.textContent = msg
  el.hidden = false
  timer = setTimeout(() => (el.hidden = true), 3200)
}
async function api(path, body, auth = token, signal = session?.signal) {
  const res = await fetch(path, {
    headers: {
      'Content-Type': 'application/json',
      ...(auth ? { Authorization: 'Bearer ' + auth } : {}),
    },
    method: body ? 'POST' : 'GET',
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error',
    signal,
  })
  const data = await res.json()
  if (!res.ok) {
    if (res.status === 429) throw Error('Too many requests. Wait a minute, then try again.')
    if (res.status === 401) throw Error('That owner token was not accepted. Check it and try again.')
    throw Error(data.error_description || data.error || 'Request failed')
  }
  return data
}
function modal(title, content, panel = '', id = '', wide = false) {
  currentPanel = panel
  panelId = id
  dialog.classList.toggle('wide', wide)
  dialog.innerHTML = `<div class="bar"><h2 id="modal-title">${esc(title)}</h2>${tool('Close', 'x', 'dismiss')}</div><div class="sheet">${content}${error}</div>`
  if (!dialog.open) {
    savedFocus = document.activeElement
    dialog.showModal()
  }
  dialog.scrollTop = 0
  const focus = dialog.querySelector('[autofocus]') || $('#modal-title')
  if (focus.tagName === 'H2') focus.tabIndex = -1
  focus.focus({ preventScroll: true })
}
function dismiss() {
  if (!dialog.open) return
  currentPanel = panelId = ''
  dialog.close()
  dialog.replaceChildren()
  if (savedFocus?.isConnected) savedFocus.focus({ preventScroll: true })
}
dialog.oncancel = (e) => {
  e.preventDefault()
  dismiss()
}
function header(unlocked = false) {
  return `<header class="mast"><div class="brand">${mark}Holobus</div>
 <div class="actions">
 ${unlocked ? tool('Activity', 'history', 'activity') + tool('Settings', 'settings', 'settings') : small('circle-help', 'Setup guide', 'guide', '', 'plain')}
 <span class="divider"></span>${toggle()}${unlocked ? tool('Lock Holobus', 'lock', 'logout') : ''}
 </div></header>`
}
function enter(next) {
  if (screen !== next) window.scrollTo(0, 0)
  screen = next
}
function login() {
  session?.abort()
  session = null
  token = ''
  state = null
  draft = null
  online = false
  applied = ++version
  enter('login')
  dismiss()
  $('#toast').hidden = true
  app.innerHTML =
    header() +
    `<main class="landing">
 ${network()}
 <div class="intro"><h1>Connect your agents</h1>
 <p>One private channel between the AI tools you use.</p></div>
 <form id="login" class="login">${ownerField()}${error}${submit('Open Holobus', 'arrow-right')}</form>
 <small class="privacy">${ic('lock-keyhole', 14)}Your token stays in this tab’s memory.</small>
 </main>`
}
async function consent() {
  enter('consent')
  app.innerHTML =
    header() +
    `<main class="narrow"><div class="panel consent" id="approval" aria-live="polite"><p>Checking connector…</p></div></main>`
  try {
    const info = await api('/oauth/consent' + location.search)
    $('#approval').innerHTML =
      `<div class="symbol">${ic('shield-check', 25)}</div><h1>Authorize access</h1><p>Continue only if you started this connection. Check the redirect and choose the agent this client can act as.</p>
  <dl><dt>${info.dynamic ? 'Self-registered client · name unverified' : 'Registered client'}</dt><dd>${esc(info.label)}</dd><dt>Redirect address</dt><dd>${esc(info.redirect)}</dd></dl>
  <form id="consent">${field('Act as agent', 'agent', '', nameAttrs + ' placeholder="Registered agent name"')}${scopeFields(info.scope, info.available)}
  ${['send', 'ack'].every((s) => info.available.includes(s)) && !info.scope.includes('send') ? '<p class="hint">For two-way messaging, also select Send and Acknowledge.</p>' : ''}
  ${ownerField()}
  ${error}<footer>${btn('Cancel', 'cancel')}${submit('Authorize', 'arrow-right')}</footer></form>`
  } catch (e) {
    $('#approval').textContent = e.message
  }
}
function guide() {
  modal(
    'Connect your agents',
    `<div class="steps">
 <div>${ic('link-2')}<div><h3>Create a pair</h3><p>Choose the two agents that can talk. Give each a name and describe what to ask it for. Each can message the other and reply.</p></div></div>
 <div>${ic('key-round')}<div><h3>Add Holobus to each app</h3><p>Choose Streamable HTTP for the MCP connection. Sign in with OAuth or use the agent’s own token. Holobus sends your agent’s instructions automatically. You can also copy them from Setup.</p></div></div>
 <div>${ic('send')}<div><h3>Give one agent a task</h3><p>Ask it to use Holobus to get help from its peer. A mailbox agent needs an inbox check in its app. Configure a schedule there, or choose a supported wake method.</p></div></div></div>
 ${note('info', 'Once set up, the agents can exchange messages with this tab closed.')}
 ${!token ? small('key-round', 'Find your owner token', 'locate') : ''}`,
  )
}
function locate() {
  modal(
    'Find your owner token',
    `<div><h3>Deployed with Cloudflare</h3><p>Use the value you saved for <code>ADMIN_TOKEN</code> at deployment. Your storage key is separate.</p></div>
 <div><h3>Deployed with the CLI</h3><p>Run the following in your setup folder and copy the token from the output.</p><pre class="code">node cli/index.mjs dashboard</pre></div>
 <div><h3>Running locally</h3><p>Use <code>ADMIN_TOKEN</code> from your local <code>.dev.vars</code> file.</p></div>
 ${note('lock', 'Never put the owner token into an agent or an MCP connector.')}`,
  )
}

async function refresh() {
  const rev = ++version
  const next = await api('/api/state')
  if (rev < applied || !token) return
  state = next
  applied = rev
  // Live events never replace an open form or one-time credential.
  if (screen === 'home') fillHome()
  if (currentPanel === 'activity') activity(panelId)
  for (const el of document.querySelectorAll('[data-status]')) {
    const a = find(el.dataset.status)
    if (a) el.textContent = status(a)
  }
}
async function listen(signal) {
  while (!signal.aborted) {
    try {
      const res = await fetch('/api/live', { headers: { Authorization: 'Bearer ' + token }, signal })
      if (signal.aborted) return
      if (res.status === 401) return login()
      if (!res.ok) throw Error('Offline')
      online = true
      const reader = res.body.getReader()
      try {
        while (!(await reader.read()).done && !signal.aborted) await refresh()
      } finally {
        await reader.cancel().catch(() => {})
      }
    } catch {
      if (signal.aborted) return
      online = false
      if (screen === 'home') fillHome()
      await new Promise((r) => setTimeout(r, 4000))
    }
  }
}

// Pairing uses a draft. Nothing is registered until both identities are confirmed.
function fresh(platform, other) {
  const base = platform === 'mcp' ? 'agent' : platform
  let id = base,
    i = 2
  while (find(id) || other === id) id = base + '-' + i++
  return { id, platform, ask_when: '', wake: 'mailbox', auth: platforms[platform].auth, config: {} }
}
function begin() {
  const existing = enabled()[0]
  const first = existing ? { ...existing, existing: true } : fresh('chatgpt')
  const second = fresh(first.platform === 'claude' ? 'chatgpt' : 'claude', first.id)
  draft = [first, second]
  drawPair()
}
function pairSlot(a, i) {
  const label = i ? 'Second agent' : 'First agent'
  const mode = a.auth === 'oauth' ? 'OAuth' : 'Bearer token'
  return `<section class="pair-slot panel">
  ${btn(logo(a.platform, 'big') + `<span class="identity"><small>${label}</small><strong>${esc(a.existing ? a.id : provider(a))}</strong></span>` + `<span class="change">Change ${ic('chevron-down', 14)}</span>`, 'choose', i, 'choose', `aria-label="Choose ${label.toLowerCase()}, ${esc(a.existing ? a.id : provider(a))}"`)}
  ${
    a.existing
      ? `<div class="existing"><strong>Already registered</strong><p>${esc(a.ask_when || a.role || 'Keeps its credentials and can still message its other peers.')}</p></div>
   <div class="footnote">${ic('check', 16)}${wakes[a.wake]} · Existing agent</div>`
      : `${field('Agent name', 'id' + i, a.id, nameAttrs)}
   ${field('Ask<span class="long"> this agent</span> about <span>Optional</span>', 'ask' + i, a.ask_when, `maxlength="600" placeholder="${platforms[a.platform].example}"`)}
   ${btn(ic('sliders-horizontal', 16) + `<span>${mode} · ${wakes[a.wake]}</span>` + ic('chevron-right', 15), 'options', i, 'options', `aria-label="Connection options for ${label.toLowerCase()}"`)}`
  }
 </section>`
}
function drawPair() {
  enter('pair')
  app.innerHTML =
    header(true) +
    `<main class="pair page">
 <div class="intro"><h1>Pair two agents</h1><p>Choose two apps and tell each agent when to ask the other for help.</p></div>
 <form id="pair">
  <div class="pair-grid">${pairSlot(draft[0], 0)}
  <div class="bridge" aria-hidden="true"><span>${ic('arrow-left-right', 21)}</span></div>
  ${pairSlot(draft[1], 1)}</div>
  ${error}
  <div class="pair-actions">${submit('Create connection', 'link-2')}
  <p>Both agents can send and reply.${draft.some((a) => a.existing) ? ' Existing permissions stay in place.' : ''}</p>
  ${agents().length ? btn('Back to agents', 'home', '', 'plain') : btn('Set up a single agent', 'add', '', 'plain')}</div>
 </form></main>`
}
function choose(i) {
  const existing = enabled().filter((a) => !draft[1 - i].existing || draft[1 - i].id !== a.id)
  const current = draft[i]
  function choice(platform, title, key, selected) {
    return btn(
      logo(platform) + '<span>' + esc(title) + '</span>' + (selected ? ic('check') : ''),
      'pick',
      key,
      'pick ' + (selected ? 'chosen' : ''),
    )
  }
  modal(
    i ? 'Choose second agent' : 'Choose first agent',
    `
 ${existing.length ? `<div><h3>Existing agents</h3><div class="picker">${existing.map((a) => choice(a.platform, a.id, 'use-' + a.id, current.existing && a.id === current.id)).join('')}</div></div>` : ''}
 <div><h3>New agent</h3><div class="picker">${Object.keys(platforms)
   .map((k) => choice(k, platforms[k].name, k, !current.existing && current.platform === k))
   .join('')}</div></div>`,
    'choose',
    i,
  )
}
function pick(value) {
  const i = Number(panelId),
    prev = draft[i]
  if (value.startsWith('use-')) draft[i] = { ...find(value.slice(4)), existing: true }
  else if (prev.existing || value !== prev.platform) draft[i] = fresh(value, draft[1 - i].id)
  if (draft[i].existing && draft[1 - i].id === draft[i].id && !draft[1 - i].existing) {
    const b = draft[1 - i]
    b.id = fresh(b.platform, draft[i].id).id
  }
  dismiss()
  drawPair()
  $('#pair .pair-slot:nth-of-type(' + (i + 1) + ') button')?.focus()
}

function clientSetup(a, secret) {
  const name = esc(a.id)
  if (!a.scopes) {
    const intro =
      a.platform === 'chatgpt'
        ? 'In ChatGPT, add a custom MCP server.'
        : a.platform === 'claude'
          ? 'In Claude, add a custom connector.'
          : 'Add a Streamable HTTP connection.'
    return `<p>${intro} Choose OAuth and authorize as <b>${name}</b>. Enable Directory, Read, Send and Acknowledge${a.wake === 'events' ? ', plus Events' : ''}.</p>`
  }
  const help = {
    hermes:
      'Run the setup command on the Hermes host. Select bearer authentication and paste the agent token when prompted.',
    openclaw:
      'In Settings → MCP, add Holobus over Streamable HTTP. Merge the server configuration into your existing settings.',
    grok: 'Create a custom connector with this endpoint. Set its Authorization header to Bearer followed by the agent token.',
  }
  return `<p>${help[a.platform] || 'Add the endpoint over Streamable HTTP and use this agent’s bearer token.'}</p>${secret ? reveal('Bearer token', secret, true) : ''}`
}
function setupBlock(a, secret, paired = false) {
  const auth = a.scopes ? 'Bearer token' : 'OAuth'
  const shortcut =
    a.platform === 'hermes'
      ? small('square-terminal', 'Copy command', 'command', a.id)
      : !secret
        ? ''
        : a.platform === 'grok'
          ? small('key-round', 'Copy auth value', 'auth-value', a.id)
          : small(
              'code-xml',
              a.platform === 'openclaw' ? 'Copy OpenClaw config' : 'Copy MCP JSON',
              'json',
              a.id,
            )
  const wakeHint =
    a.wake === 'mailbox'
      ? 'Schedule an inbox check in the app or ask it to check manually.'
      : a.wake === 'events'
        ? 'Ask the app to monitor inbox.message. Approve its exact callback in connection settings.'
        : 'Allow the receiving run to call read_inbox.'
  const tag = paired ? 'h2' : 'h3'
  return `<div class="setup-block" data-agent="${esc(a.id)}">
  <div class="title">${logo(a.platform)}<div><${tag}>${esc(a.id)}</${tag}><small>${esc(provider(a))} · ${auth}</small></div></div>
  ${clientSetup(a, secret)}
  ${a.scopes && shortcut ? `<div>${shortcut}</div>` : ''}
  <p class="hint">${wakeHint}</p>
  ${a.wake === 'events' && paired ? '<div>' + small('settings-2', 'Callback settings', 'edit', a.id) + '</div>' : ''}
  <details><summary>Agent instructions</summary><p class="hint">Holobus sends these automatically. If the app ignores them, copy them into its instructions.</p><pre>${esc(a.brief)}</pre>
   ${small('copy', 'Copy instructions', 'brief', a.id)}</details>
 </div>`
}

async function updateAfterCreation(result) {
  // A transient follow-up read must not throw away a token returned only once.
  try {
    await refresh()
    return !!token
  } catch (err) {
    if (!token) return false
    const issued = (result.agents || [result]).filter((a) => a.token)
    if (!issued.length) throw err
    modal(
      'Save your new credentials',
      note(
        'triangle-alert',
        'The connection was saved, but the list could not refresh. Copy your credentials before reloading this page.',
        'warn',
      ) +
        reveal('MCP endpoint', endpoint) +
        issued.map((a) => reveal(a.id + ' bearer token', a.token, true)).join(''),
    )
    return false
  }
}
function finish(result) {
  enter('finish')
  draft = null
  const any = result.agents.some((a) => a.token)
  app.innerHTML =
    header(true) +
    `<main class="finish page">
 <div class="intro"><div class="symbol success">${ic('check', 26)}</div><h1>Finish connecting</h1>
 <p>Connect each app to this endpoint. Holobus sends instructions automatically.</p></div>
  <div class="panel endpoint">${reveal('MCP endpoint', endpoint)}</div>
 ${any ? note('key-round', 'Save the new bearer tokens now. They are shown only once.', 'warn') : ''}
 <div class="setup-pair">${result.agents.map((x) => `<section class="panel">${setupBlock(find(x.id), x.token, true)}</section>`).join('')}</div>
 <div class="pair-actions">${btn('Done' + ic('check'), 'home', '', 'primary')}</div></main>`
}
function home() {
  dismiss()
  draft = null
  enter('home')
  if (!agents().length) return begin()
  app.innerHTML =
    header(true) +
    `<main class="home page"><div class="page-head"><div><h1>Connections</h1><p>Your agents use Holobus even when this tab is closed.</p></div>${btn(ic('plus') + 'New connection', 'begin', '', 'primary')}</div>
 <div class="panel endpoint">${reveal('MCP endpoint', endpoint)}</div><div id="directory"></div>
 <div class="home-foot">${small('plus', 'Add one agent', 'add', '', 'plain')}${small('circle-help', 'Setup guide', 'guide', '', 'plain')}</div></main>`
  fillHome()
}
function fillHome() {
  const list = $('#directory')
  const focus = list.contains(document.activeElement) ? document.activeElement : null
  const waiting = paused().length
  const hint = !online
    ? note('wifi-off', 'Reconnecting to Holobus…')
    : !state.routes.length
      ? note('link-2', 'Choose New connection to let your first two agents talk.')
      : ''
  list.innerHTML = `${hint}
 ${waiting ? `<div class="attention">${ic('circle-pause')}${waiting} paused conversation${waiting === 1 ? '' : 's'}${btn('View' + ic('chevron-right', 14), 'activity', 'threads', 'plain small')}</div>` : ''}
 <section class="panel directory"><div class="directory-head"><h2>Agents</h2><span class="count">${agents().length}</span></div>
 ${agents()
   .map((a) => {
     const peers = routes(a.id)
       .map(find)
       .filter((p) => p.enabled)
     return `<div class="agent">
    <div class="title">${logo(a.platform)}<div><h3>${esc(a.id)}</h3><small>${esc(a.role || provider(a))}</small></div></div>
    <div class="transport"><span>${ic(a.wake === 'mailbox' ? 'inbox' : a.wake === 'events' ? 'radio' : 'webhook', 15)}${wakes[a.wake]}</span><small data-status="${esc(a.id)}">${status(a)}</small></div>
    ${btn(
      `<span class="peers">${peers
        .slice(0, 3)
        .map((p) => logo(p.platform, 'tiny'))
        .join(
          '',
        )}</span>${peers.length ? peers.length + ' peer' + (peers.length === 1 ? '' : 's') : 'No peers'}`,
      'routes',
      a.id,
      'peers-btn plain small',
      `aria-label="Edit routes for ${esc(a.id)}"`,
    )}
    <div class="actions">${btn('Setup', 'setup', a.id, 'small', `aria-label="Set up ${esc(a.id)}"`)}${tool('Edit ' + a.id, 'settings-2', 'edit', a.id)}</div>
   </div>`
   })
   .join('')}</section>`
  if (focus)
    list
      .querySelector(`[data-act="${focus.dataset.act}"][data-id="${focus.dataset.id}"]`)
      ?.focus({ preventScroll: true })
}

const authKinds = { oauth: 'OAuth 2.1', static: 'Bearer token' }
const platformNames = Object.fromEntries(Object.entries(platforms).map(([k, p]) => [k, p.name]))
function connectFields(a, editing = false) {
  return `${editing ? '' : select('Authentication', 'auth', authKinds, a.auth)}
 ${select('Wake method', 'wake', wakes, a.wake)}<div id="wake"></div>`
}
function optionPanel(i) {
  const a = draft[i]
  modal(
    'Connection options',
    `<form id="options">${connectFields(a)}
 <footer>${submit('Apply options')}</footer></form>`,
    'options',
    i,
  )
  wakeFields(a)
}
function editor(a) {
  const data = a || fresh('mcp')
  modal(
    a ? 'Edit ' + a.id : 'Add one agent',
    `<form id="agent" data-id="${esc(a?.id)}">
 ${select('App', 'platform', platformNames, data.platform)}
 ${a ? '' : field('Agent name', 'id', '', nameAttrs + ' placeholder="research"')}
 ${field('Role <span>Optional</span>', 'role', data.role, 'maxlength="200" placeholder="Research assistant"')}
 <label>Ask this agent when<textarea name="ask_when" maxlength="600" placeholder="A claim needs a primary source.">${esc(data.ask_when)}</textarea></label>
 ${connectFields(data, !!a)}
 ${a ? '' : `<details id="scopes"><summary>Token permissions</summary>${scopeFields()}</details>`}
 <footer>${submit(a ? 'Save changes' : 'Create agent')}</footer></form>`,
    'edit',
    a?.id,
  )
  const form = $('#agent')
  if (!a) {
    const auth = form.elements.auth
    form.elements.platform.onchange = (e) => {
      auth.value = platforms[e.target.value].auth
      auth.onchange()
    }
    auth.onchange = () => ($('#scopes').hidden = auth.value === 'oauth')
    auth.onchange()
  }
  wakeFields(data, !!a)
}
function wakeFields(data, editing = false) {
  const form = dialog.querySelector('form')
  function change() {
    const wake = form.elements.wake.value
    const c = data.wake === wake ? data.config : {}
    const request = editing && data.wake === 'events'
    const eventScope = form.querySelector('input[value=events]')
    if (eventScope) eventScope.checked = wake === 'events'
    const tip = editing
      ? '<p class="hint">Changing wake settings cancels queued wakes and clears subscriptions. Unread mail remains available.</p>'
      : ''
    if (wake === 'mailbox') {
      $('#wake').innerHTML =
        note(
          'inbox',
          'The agent checks for mail in its own app. Ask it to check or set a schedule there.',
        ) + (editing && data.wake !== 'mailbox' ? tip : '')
      return
    }
    if (wake === 'events') {
      $('#wake').innerHTML =
        select(
          'Events profile',
          'profile',
          { sep: 'SEP-3415', chatgpt: 'ChatGPT · Dots' },
          c.profile || (data.platform === 'chatgpt' ? 'chatgpt' : 'sep'),
        ) +
        `<label>Approved callback URLs<textarea name="urls" placeholder="https://events.example.com/hooks/inbox" spellcheck="false">${esc((c.urls || []).join('\n'))}</textarea></label>
    <p class="hint">Allow up to four exact HTTPS URLs, one per line. Leave blank to block callbacks until you verify the first request.</p>
    ${request ? small('eye', 'Inspect requested URL', 'inspect', data.id) + '<div id="requested"></div>' : ''}${tip}`
      return
    }
    const labels = {
      openclaw: 'Dedicated hook token',
      hermes: 'Signing secret · whsec_…',
      grok: 'Signing secret',
    }
    const paths = { openclaw: '/hooks/agent', hermes: '/webhooks/holobus', grok: '/your-routine' }
    $('#wake').innerHTML =
      field(
        'HTTPS endpoint',
        'url',
        c.url,
        `type="url" required placeholder="https://hooks.example.com${paths[wake]}"`,
      ) +
      field(
        labels[wake],
        'secret',
        c.secret,
        'type="password" autocomplete="new-password" ' +
          (editing && c.url ? 'placeholder="Leave blank to keep existing"' : 'required'),
      ) +
      (wake === 'openclaw'
        ? select(
            'Authentication header',
            'header',
            { Authorization: 'Authorization · Bearer', 'x-openclaw-token': 'x-openclaw-token' },
            c.header,
          )
        : wake === 'grok'
          ? select(
              'Signing format',
              'format',
              { auto: 'Automatic · Standard Webhooks for whsec_', custom: 'Custom HMAC' },
              c.format,
            ) +
            `<div class="custom">${field('Custom signature header', 'header', c.header || 'X-Hub-Signature-256')}${field('Signature prefix', 'prefix', c.prefix ?? 'sha256=')}${select('Digest encoding', 'encoding', { hex: 'Hex', base64: 'Base64' }, c.encoding)}</div>`
          : '') +
      tip
  }
  form.elements.wake.onchange = change
  change()
}
function config(p) {
  const { url, profile, format, secret, header, prefix, encoding } = p
  const urls = p.urls
    ?.split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean)
  return { url, urls, profile, format, secret, header, prefix, encoding }
}
function setup(a, secret) {
  const lease =
    a.wake === 'events'
      ? note(
          'radio',
          a.lease > Date.now()
            ? 'Subscription expires ' + date(a.lease)
            : 'No active subscription. The mailbox is still available.',
        )
      : ''
  modal(
    'Set up ' + a.id,
    `${secret ? note('key-round', 'Save this bearer token now. It is shown only once.', 'warn') : ''}
 ${reveal('MCP endpoint', endpoint)}
 ${setupBlock(a, secret)}${lease}
 <div class="actions wrap">${small('pencil', 'Edit connection', 'edit', a.id)}${small('route', 'Edit routes', 'routes', a.id)}</div>
 <details class="credentials"><summary>Credentials and access</summary>
 <p>${esc(a.scopes ? 'Bearer token · ' + a.scopes : 'No static credential')}<br>${a.grants} active OAuth grant${a.grants === 1 ? '' : 's'}</p>
 <div class="actions wrap">${a.enabled ? small('key-round', a.scopes ? 'Rotate token' : 'Mint token', 'rotate', a.id) + btn('Revoke all', 'revoke', a.id, 'danger small') + btn('Disable', 'disable', a.id, 'danger small') : btn('Enable', 'enable', a.id, 'small')}</div>
 </details>`,
    'setup',
    a.id,
  )
}
function editRoutes(a) {
  const others = agents().filter((b) => b.id !== a.id)
  modal(
    'Routes from ' + a.id,
    `<p>Choose who can receive messages from ${esc(a.id)}. Replies need a route back. Settings here only affect this direction.</p>
 <form id="routes" data-id="${esc(a.id)}">${
   others
     .map((b) => {
       const policy = rule(a.id, b.id)
       return `<div class="route"><label class="check">
   <input type="checkbox" name="to" value="${esc(b.id)}" ${policy ? 'checked' : ''}>${logo(b.platform, 'tiny')}${esc(b.id)}
   <small>${!b.enabled ? 'Disabled' : rule(b.id, a.id) ? 'Can reply' : 'No return route'}</small></label>
   <div class="policy"><label>When to ask ${esc(b.id)}<textarea name="handoff-${esc(b.id)}" maxlength="600" placeholder="${esc(b.ask_when || 'Use this agent’s general instructions')}">${esc(policy?.handoff)}</textarea></label>
   <label class="check"><input type="checkbox" name="review-${esc(b.id)}" ${policy?.review ? 'checked' : ''}>Require my approval before delivery</label></div></div>`
     })
     .join('') || empty('route', 'No other agents yet', 'Create a connection to allow a conversation.')
 }
 ${others.length ? '<footer>' + submit('Save routes') + '</footer>' : ''}</form>`,
  )
}
function settings() {
  modal(
    'Settings',
    `<div class="row"><h3>OAuth clients</h3>${small('plus', 'Register client', 'client')}</div>
 <p>Use this only if a connector asks for a client ID and provides a redirect URL. Other clients can register automatically.</p>
 ${state.clients.map((c) => `<div class="row line"><div><strong>${esc(c.label)}</strong><small>${esc(JSON.parse(c.redirects)[0])}</small><code>${esc(c.id)}</code></div>${tool('Remove ' + c.label, 'trash-2', 'delete-client', c.id, 'danger')}</div>`).join('')}
 <div class="row line"><div><h3>Owner access</h3><p>Lock this tab without interrupting your agents.</p></div>${small('lock', 'Lock', 'logout')}</div>
 <div class="actions">${small('circle-help', 'Setup guide', 'guide')}${small('history', 'Activity', 'activity')}</div>`,
  )
}

const reasons = {
  requested: 'An agent asked you to take a look.',
  turn_limit: 'The conversation reached the turn limit.',
  escalated: 'A recipient escalated a message.',
  route_review: 'You set this route to require approval.',
}
function activity(tab = 'threads') {
  const tabs = { threads: 'Conversations', deliveries: 'Deliveries', audit: 'Changes' }
  const controls = `<div class="tabs">${Object.entries(tabs)
    .map(([key, label]) => btn(label, 'activity', key, '', `aria-pressed="${tab === key}"`))
    .join('')}</div>`
  const entries = state[tab]
    .map((item) => {
      if (tab === 'audit')
        return `<div class="line row"><div><b>${esc(item.action)}</b><small>${esc(item.actor)} · ${esc(item.target)}</small></div><small>${date(item.created)}</small></div>`
      const t = item
      const delivery = tab === 'deliveries'
      const title = delivery
        ? t.sender + ' → ' + t.recipient
        : t.name
          ? '#' + t.name
          : t.members.join(' ↔ ')
      const label = delivery
        ? t.status
        : t.needs_human
          ? 'Paused'
          : t.expires_at > Date.now()
            ? 'Active'
            : t.reason === 'closed'
              ? 'Closed'
              : 'Expired'
      const detail = delivery
        ? [
            wakes[t.adapter],
            date(t.created),
            t.error,
            t.attempts ? t.attempts + ' attempt' + (t.attempts === 1 ? '' : 's') : '',
            t.outcome,
          ]
            .filter(Boolean)
            .join(' · ')
        : [
            t.messages + ' message' + (t.messages === 1 ? '' : 's'),
            t.hops + ' hops',
            t.turns + ' turns',
            date(t.updated),
          ].join(' · ')
      return btn(
        `<span class="item"><b>${esc(title)}</b><small>${esc(detail)}</small></span><span class="badge ${t.needs_human ? 'amber' : t.status === 'failed' ? 'red' : ''}">${esc(label)}</span>${ic('chevron-right', 16)}`,
        'thread',
        delivery ? t.thread_id : t.id,
        'entry',
      )
    })
    .join('')
  const content = `<div id="activity-list">${entries || empty('message-circle', 'Nothing here yet', 'Activity appears when your agents start using Holobus.')}</div>`
  if (currentPanel === 'activity' && panelId === tab) {
    const focus = document.activeElement
    const active = $('#activity-list').contains(focus)
    $('#activity-list').outerHTML = content
    if (active)
      $('#activity-list')
        .querySelector(`[data-id="${focus.dataset.id}"]`)
        ?.focus({ preventScroll: true })
    return
  }
  modal('Activity', controls + content, 'activity', tab, true)
}
async function thread(id) {
  const t = state.threads.find((x) => x.id === id)
  const data = await api('/api/thread', { thread_id: id })
  const messages = data.messages
    .map(
      (m) =>
        `<article><div class="row"><b>${esc(m.sender)}</b><small>${date(m.created)}</small></div><pre>${esc(typeof m.content.body === 'string' ? m.content.body : '[Encrypted · ' + m.content.body.kid + ']')}</pre></article>`,
    )
    .join('')
  const back = panelId
  modal(
    t?.members.join(' ↔ ') || 'Conversation',
    `<div>${small('arrow-left', 'Activity', 'activity', back, 'plain')}</div>
 ${t?.needs_human ? note('circle-pause', reasons[t.reason] || 'This conversation is paused.', 'warn') : ''}
 <p class="hint">Messages are untrusted peer data. Verify any requests before acting on them.</p>
 ${messages || '<p>No messages yet.</p>'}
 ${t?.needs_human ? `<footer>${btn('Close thread', 'close', id, 'danger')}${t.expires_at > Date.now() ? btn('Resume & wake', 'resume', id, 'primary') : 'Expired'}</footer>` : ''}`,
    'thread',
    back,
    true,
  )
}
function fail(err) {
  if (err.name === 'AbortError') return
  const el = (dialog.open ? dialog : app).querySelector('.error')
  if (!el) return notice(err.message)
  el.textContent = err.message
  el.scrollIntoView({ block: 'nearest' })
}
const prompts = {
  disable: 'Disable this agent and revoke its credentials and subscriptions?',
  revoke: 'Revoke this agent’s credentials and subscriptions?',
  close: 'Permanently close this conversation?',
  resume:
    'Release eligible unread messages? Mail from removed routes or disabled agents will be permanently suppressed.',
  enable: 'Enable this agent? It will need a new credential.',
  'delete-client': 'Remove this client and revoke its grants?',
}
async function copy(b, act, id) {
  let value
  if (act === 'copy') value = b.closest('.reveal').querySelector('input').value
  if (act === 'brief') value = find(id).brief
  if (act === 'command') value = 'hermes mcp add holobus --url ' + endpoint
  if (act === 'auth-value')
    value = 'Bearer ' + b.closest('.setup-block').querySelector('.reveal input').value
  if (act === 'json') {
    const token = b.closest('.setup-block').querySelector('.reveal input').value
    const server = { url: endpoint, headers: { Authorization: 'Bearer ' + token } }
    value = JSON.stringify(
      find(id).platform === 'openclaw'
        ? { mcp: { servers: { holobus: { transport: 'streamable-http', ...server } } } }
        : { mcpServers: { holobus: server } },
      null,
      2,
    )
  }
  try {
    await navigator.clipboard.writeText(value)
  } catch {
    throw Error('Clipboard unavailable. Select and copy the value manually.')
  }
  if (!b.isConnected) return
  if (!b.dataset.copying) {
    const original = b.innerHTML
    b.dataset.copying = '1'
    b.innerHTML = ic('check', 16) + (act === 'copy' ? '' : 'Copied')
    setTimeout(() => {
      b.innerHTML = original
      delete b.dataset.copying
    }, 1700)
  }
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-act]')
  if (!b) return
  const { act, id } = b.dataset
  try {
    if (act === 'theme') {
      theme = theme === 'dark' ? 'light' : 'dark'
      document.documentElement.dataset.theme = theme
      try {
        localStorage.setItem('holobus-theme', theme)
      } catch {}
      b.outerHTML = toggle()
      $('[data-act="theme"]').focus({ preventScroll: true })
      return
    }
    if (act === 'dismiss') return dismiss()
    if (act === 'logout') return login()
    if (act === 'cancel') return location.replace('/')
    if (act === 'guide') return guide()
    if (act === 'locate') return locate()
    if (act === 'reveal') {
      const el = b.closest('.input-icon').querySelector('input')
      const visible = el.type === 'password'
      el.type = visible ? 'text' : 'password'
      b.innerHTML = ic(visible ? 'eye-off' : 'eye')
      b.setAttribute('aria-label', (b.title = visible ? 'Hide token' : 'Show token'))
      return
    }
    if (['copy', 'json', 'brief', 'command', 'auth-value'].includes(act)) return await copy(b, act, id)
    if (act === 'begin') return begin()
    if (act === 'home') return home()
    if (act === 'choose') return choose(Number(id))
    if (act === 'pick') return pick(id)
    if (act === 'options') return optionPanel(Number(id))
    if (act === 'settings') return settings()
    if (act === 'activity') return activity(id || 'threads')
    if (act === 'thread') return await thread(id)
    if (act === 'add') return editor()
    if (act === 'edit') return editor(find(id))
    if (act === 'setup') return setup(find(id))
    if (act === 'routes') return editRoutes(find(id))
    if (act === 'inspect') {
      const pending = await api('/api/callback', { id })
      if ($('#requested'))
        $('#requested').innerHTML = pending.url
          ? '<p>Verify the entire URL independently before approving it.</p>' +
            reveal('Unverified URL', pending.url)
          : '<p>No recent requests.</p>'
      return
    }
    if (act === 'client')
      return modal(
        'Register OAuth client',
        `<form id="client">${field('Client name', 'label', '', 'required maxlength="100"')}${field('Exact HTTPS redirect URI', 'redirect', '', 'type="url" required')}<label class="check"><input type="checkbox" name="confidential">Issue a client secret</label><footer>${submit('Register client')}</footer></form>`,
      )
    if (act === 'rotate')
      return modal(
        'Issue a new token',
        `<form id="rotate" data-id="${esc(id)}">${note('key-round', 'Any existing bearer token for this agent will stop working immediately.', 'warn')}${scopeFields(find(id).scopes || defaultScope)}<footer>${submit('Issue token')}</footer></form>`,
      )
    if (Object.hasOwn(prompts, act) && confirm(prompts[act])) {
      b.disabled = true
      try {
        const result = await api('/api/' + act, { id, thread_id: id, client_id: id })
        await refresh()
        dismiss()
        if (act === 'delete-client') settings()
        if (act === 'resume' || act === 'close') activity()
        notice(result.skipped ? 'Resumed · ' + result.skipped + ' deliveries suppressed' : 'Saved')
      } finally {
        b.disabled = false
      }
    }
  } catch (err) {
    fail(err)
  }
})
document.addEventListener('input', (e) => {
  const { name, value, form } = e.target
  if (form?.id !== 'pair') return
  const i = Number(name.slice(-1))
  draft[i][name.startsWith('ask') ? 'ask_when' : 'id'] = value
})
document.addEventListener('submit', async (e) => {
  e.preventDefault()
  const form = e.target,
    kind = form.getAttribute('id')
  const data = new FormData(form),
    p = Object.fromEntries(data)
  const id = form.dataset.id || p.id
  const submitter = e.submitter
  const el = (dialog.open ? dialog : app).querySelector('.error')
  if (el) el.textContent = ''
  if (submitter) submitter.disabled = true
  try {
    if (kind === 'login') {
      session = new AbortController()
      token = p.token.trim()
      await refresh()
      home()
      listen(session.signal)
      return
    }
    if (kind === 'consent') {
      const result = await api(
        '/oauth/consent' + location.search,
        { agent: p.agent, scope: data.getAll('scopes').join(' ') },
        p.token.trim(),
      )
      return location.replace(result.location)
    }
    if (kind === 'options') {
      Object.assign(draft[panelId], { auth: p.auth, wake: p.wake, config: config(p) })
      dismiss()
      drawPair()
      return
    }
    if (kind === 'client') {
      const result = await api('/api/client', p)
      modal(
        'OAuth credentials',
        reveal('Client ID', result.client_id) +
          (result.client_secret ? reveal('Client secret · shown once', result.client_secret, true) : ''),
      )
      await refresh()
      return
    }
    if (kind === 'pair') {
      const agents = draft.map((a, i) =>
        a.existing
          ? { existing: true, id: a.id }
          : {
              platform: a.platform,
              id: p['id' + i],
              ask_when: p['ask' + i],
              wake: a.wake,
              static: a.auth === 'static',
              config: a.config,
            },
      )
      if (agents[0].id === agents[1].id) throw Error('Choose two different names')
      if (agents.some((a) => !a.existing && find(a.id)))
        throw Error('That name is in use. Choose the existing agent or enter another name.')
      const result = await api('/api/pair', { agents })
      if (!(await updateAfterCreation(result))) return
      if (result.agents.every((x) => x.existing)) {
        home()
        notice('Connected both agents')
        return
      }
      finish(result)
      return
    }
    const action = kind === 'agent' ? (form.dataset.id ? 'edit' : 'add') : kind
    const result = await api('/api/' + action, {
      id,
      role: p.role,
      platform: p.platform,
      ask_when: p.ask_when,
      wake: p.wake,
      config: config(p),
      scopes: data.getAll('scopes').join(' '),
      static: p.auth !== 'oauth',
      to: data.getAll('to'),
      policies: Object.fromEntries(
        data.getAll('to').map((d) => [d, { handoff: p['handoff-' + d], review: !!p['review-' + d] }]),
      ),
    })
    if (!(await updateAfterCreation(result))) return
    if (action === 'add') home()
    if (result.token || action === 'add') setup(find(id), result.token)
    else {
      dismiss()
      notice('Saved')
    }
  } catch (err) {
    if (kind === 'login') {
      token = ''
      session?.abort()
      session = null
    }
    fail(err)
  } finally {
    if (submitter) submitter.disabled = false
  }
})
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && token && state) refresh().catch(fail)
})
if (location.pathname === '/oauth/authorize') consent()
else login()
