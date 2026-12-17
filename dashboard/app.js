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
  if (screen !== next) {
    window.scrollTo(0, 0)
    $('#toast').hidden = true
  }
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
 <div class="intro"><h1>Your private agent network</h1>
 <p>One MCP endpoint for all your agents.</p></div>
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
    'Set up your network',
    `<div class="steps">
 <div>${ic('plus')}<div><h3>Add an agent</h3><p>Choose its app and describe what it can help with. Each new agent can exchange messages with all current and future agents. Use Contacts to make exceptions.</p></div></div>
 <div>${ic('key-round')}<div><h3>Add Holobus to each app</h3><p>Choose Streamable HTTP for the MCP connection. Sign in with OAuth or use the agent’s own token. Holobus sends your agent’s instructions automatically. You can also copy them from Setup.</p></div></div>
 <div>${ic('send')}<div><h3>Give one agent a task</h3><p>Ask it to use Holobus to find the right specialist. A mailbox agent needs an inbox check in its app. Configure a schedule there, or choose a supported wake method.</p></div></div></div>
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

function suggestedName(platform) {
  const base = platform === 'mcp' ? 'agent' : platform
  let id = base,
    number = 2
  while (find(id)) id = base + '-' + number++
  return id
}
function begin() {
  dismiss()
  enter('join')
  draft = { contacts: { default: 'both', rules: [] } }
  const existing = agents().length
  app.innerHTML =
    header(true) +
    `<main class="page join">
    <div class="intro"><h1>${existing ? 'Add an agent' : 'Add your first agent'}</h1>
    <p>${existing ? 'Choose an app to join your private network.' : 'Agents can message one another as soon as they join.'}</p></div>
    <form id="join" class="panel">
      <fieldset><legend>App</legend><div class="apps">
        ${Object.entries(platforms)
          .map(([key, platform]) =>
            btn(
              logo(key) + '<span>' + esc(platform.short || platform.name) + '</span>',
              'app',
              key,
              'app-choice',
              'aria-label="' + esc(platform.name) + '" aria-pressed="false"',
            ),
          )
          .join('')}
      </div></fieldset>
      <div class="identity-fields">
      ${field('Agent name', 'id', '', nameAttrs)}
      ${field('Ask this agent about <span>Optional</span>', 'ask_when', '', 'maxlength="600"')}
      </div>
      <div class="join-settings">
        ${btn(ic('route') + '<span>Contacts</span><small id="access-summary"></small>' + ic('chevron-right', 16), 'contacts', '', 'setting', 'aria-label="Contacts"')}
        ${btn(ic('sliders-horizontal') + '<span>Connection</span><small id="connection-summary"></small>' + ic('chevron-right', 16), 'options', '', 'setting', 'aria-label="Connection settings"')}
      </div>
      ${error}
      ${submit('Add agent', 'arrow-right')}
    </form>
    ${existing ? btn(ic('arrow-left', 16) + 'Back to network', 'home', '', 'plain back') : ''}
  </main>`
  chooseApp(Object.keys(platforms).find((k) => !agents().some((a) => a.platform === k)) || 'mcp')
}
function chooseApp(platform) {
  if (platform === draft.platform) return
  const { id, ask_when } = $('#join').elements
  const suggested = suggestedName(platform)
  if (!id.value || id.value === draft.suggested) id.value = suggested
  ask_when.placeholder = platforms[platform].example
  Object.assign(draft, {
    platform,
    suggested,
    auth: platforms[platform].auth,
    wake: 'mailbox',
    config: {},
    scopes: defaultScope,
  })
  for (const button of document.querySelectorAll('.app-choice'))
    button.setAttribute('aria-pressed', button.dataset.id === platform)
  updateSummary()
}
function updateSummary() {
  $('#connection-summary').textContent =
    (draft.auth === 'oauth' ? 'OAuth' : 'Bearer token') + ' · ' + wakes[draft.wake]
  $('#access-summary').textContent = unrestricted(draft.contacts)
    ? enabled().some((a) => a.contacts.default === 'none')
      ? 'All agents that allow it'
      : 'All current and future agents'
    : accessLabel(draft.contacts)
}
function unrestricted(contacts) {
  return contacts.default === 'both' && contacts.rules.every((r) => r.access === 'both')
}
function accessLabel(contacts) {
  if (unrestricted(contacts)) return 'Everyone'
  if (contacts.default === 'both') return 'Custom'
  const n = contacts.rules.filter((r) => r.access !== 'none').length
  return n ? n + ' selected' : 'No contacts'
}

// Show the effect of restrictions set on another node too.
function contactLabel(a) {
  if (!a.enabled) return 'Disabled'
  if (
    unrestricted(a.contacts) &&
    enabled().some(
      (peer) =>
        peer.id !== a.id &&
        (peer.contacts.rules.find((r) => r.id === a.id)?.access ?? peer.contacts.default) !== 'both',
    )
  )
    return 'Limited'
  return accessLabel(a.contacts)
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
function setupBlock(a, secret) {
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
  return `<div class="setup-block" data-agent="${esc(a.id)}">
  <div class="title">${logo(a.platform)}<div><h3>${esc(a.id)}</h3><small>${esc(provider(a))} · ${auth}</small></div></div>
  ${clientSetup(a, secret)}
  ${a.scopes && shortcut ? `<div>${shortcut}</div>` : ''}
  <p class="hint">${wakeHint}</p>
  ${a.wake === 'events' && screen === 'finish' ? '<div>' + small('settings-2', 'Callback settings', 'edit', a.id) + '</div>' : ''}
  <details class="instructions"><summary>Agent instructions</summary><p class="hint">Holobus sends these automatically. If the app ignores them, copy them into its instructions.</p><pre aria-live="polite"></pre>
   ${btn(ic('copy', 16) + 'Copy instructions', 'brief', a.id, 'small', 'disabled')}</details>
 </div>`
}

async function updateAfterCreation(result) {
  // A transient follow-up read must not throw away a token returned only once.
  try {
    await refresh()
    return !!token
  } catch (err) {
    if (!token) return false
    if (!result.token) throw err
    modal(
      'Save your new credentials',
      note(
        'triangle-alert',
        'The agent was saved, but the list could not refresh. Copy your credentials before reloading this page.',
        'warn',
      ) +
        reveal('MCP endpoint', endpoint) +
        reveal(result.id + ' bearer token', result.token, true),
    )
    return false
  }
}
function finish(result) {
  enter('finish')
  draft = null
  const agent = find(result.id)
  app.innerHTML =
    header(true) +
    `<main class="page finish">
    <div class="intro"><div class="symbol success">${ic('check', 26)}</div>
    <h1>Connect ${esc(provider(agent))}</h1><p>${esc(agent.id)} is registered. Finish setup in the app.</p></div>
    <section class="panel setup-card">
      ${result.token ? note('key-round', 'Save the bearer token now. It is shown only once.', 'warn') : ''}
      ${reveal('MCP endpoint', endpoint)}
      ${setupBlock(agent, result.token)}
    </section>
    <footer>${btn(ic('plus', 16) + 'Add another agent', 'begin') + btn('Done' + ic('check', 16), 'home', '', 'primary')}</footer>
  </main>`
}
function home() {
  dismiss()
  draft = null
  if (!agents().length) return begin()
  enter('home')
  app.innerHTML =
    header(true) +
    `<main class="home page"><div class="page-head"><div><h1>Your network</h1><p>Agents can keep talking with this tab closed.</p></div>${btn(ic('plus') + 'Add agent', 'begin', '', 'primary')}</div>
 <div class="panel endpoint">${reveal('MCP endpoint', endpoint)}</div><div id="directory"></div>
 <div class="home-foot">${small('circle-help', 'Setup guide', 'guide', '', 'plain')}</div></main>`
  fillHome()
}
function fillHome() {
  const list = $('#directory')
  const focus = list.contains(document.activeElement) ? document.activeElement : null
  const waiting = paused().length
  const hint = online ? '' : note('wifi-off', 'Reconnecting to Holobus…')
  list.innerHTML = `${hint}
 ${waiting ? `<div class="attention">${ic('circle-pause')}${waiting} paused conversation${waiting === 1 ? '' : 's'}${btn('View' + ic('chevron-right', 14), 'activity', 'threads', 'plain small')}</div>` : ''}
 <section class="panel directory"><div class="directory-head"><h2>Agents</h2><span class="count">${agents().length}</span></div>
 ${agents()
   .map(
     (a) => `<div class="agent">
    <div class="title">${logo(a.platform)}<div><h3>${esc(a.id)}</h3><small>${esc(a.ask_when || a.role || provider(a))}</small></div></div>
    <div class="transport"><span>${ic(a.wake === 'mailbox' ? 'inbox' : a.wake === 'events' ? 'radio' : 'webhook', 15)}${wakes[a.wake]}</span><small data-status="${esc(a.id)}">${status(a)}</small></div>
    ${btn(ic('route', 15) + contactLabel(a), 'contacts', a.id, 'contact-btn plain small', `aria-label="Contacts for ${esc(a.id)}"`)}
    <div class="actions">${btn('Setup', 'setup', a.id, 'small', `aria-label="Set up ${esc(a.id)}"`)}${tool('Edit ' + a.id, 'settings-2', 'edit', a.id)}</div>
   </div>`,
   )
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
function optionPanel() {
  modal(
    'Connection settings',
    `<form id="options">${connectFields(draft)}
  <details id="scopes"><summary>Token permissions</summary>${scopeFields(draft.scopes)}</details>
  <footer>${submit('Apply settings')}</footer></form>`,
  )
  const auth = $('#options').elements.auth
  auth.onchange = () => ($('#scopes').hidden = auth.value === 'oauth')
  auth.onchange()
  wakeFields(draft)
}
function editor(a) {
  modal(
    'Edit ' + a.id,
    `<form id="agent" data-id="${esc(a.id)}">
 ${select('App', 'platform', platformNames, a.platform)}
 ${field('Role <span>Optional</span>', 'role', a.role, 'maxlength="200" placeholder="Research assistant"')}
 <label>Ask this agent about<textarea name="ask_when" maxlength="600" placeholder="Checking a claim against primary sources.">${esc(a.ask_when)}</textarea></label>
 ${connectFields(a, true)}
 <footer>${submit('Save changes')}</footer></form>`,
    'edit',
    a.id,
  )
  wakeFields(a, true)
}
function wakeFields(data, editing = false) {
  const form = dialog.querySelector('form')
  function change(event) {
    const wake = form.elements.wake.value
    const c = data.wake === wake ? data.config : {}
    const request = editing && data.wake === 'events'
    const eventScope = form.querySelector('input[value=events]')
    if (eventScope && event) eventScope.checked = wake === 'events'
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
 <div class="actions wrap">${small('pencil', 'Edit agent', 'edit', a.id)}${small('route', 'Contacts', 'contacts', a.id)}</div>
 <details class="credentials"><summary>Credentials and access</summary>
 <p>${esc(a.scopes ? 'Bearer token · ' + a.scopes : 'No static credential')}<br>${a.grants} active OAuth grant${a.grants === 1 ? '' : 's'}</p>
 <div class="actions wrap">${a.enabled ? small('key-round', a.scopes ? 'Rotate token' : 'Mint token', 'rotate', a.id) + btn('Revoke all', 'revoke', a.id, 'danger small') + btn('Disable', 'disable', a.id, 'danger small') : btn('Enable', 'enable', a.id, 'small')}</div>
 </details>`,
    'setup',
    a.id,
  )
}
const contactModes = { both: 'Two-way', send: 'Send only', receive: 'Receive only', none: 'Blocked' }
function editContacts(a) {
  const id = a?.id || $('#join').elements.id.value
  const settings = a?.contacts ?? draft.contacts
  const contacts = agents().filter((other) => other.id !== a?.id)
  const rows = contacts
    .map((other) => {
      const rule = settings.rules.find((r) => r.id === other.id)
      const own = rule?.access ?? settings.default
      const theirs = other.contacts.rules.find((r) => r.id === id)?.access ?? other.contacts.default
      const constraint = !other.enabled
        ? 'Disabled'
        : theirs === 'none'
          ? 'Blocks this agent'
          : theirs === 'send'
            ? 'Only sends to this agent'
            : theirs === 'receive'
              ? 'Only receives from this agent'
              : ''
      return `<div class="contact" data-peer="${esc(other.id)}">
      <div class="row"><div class="title">${logo(other.platform, 'tiny')}<div><strong>${esc(other.id)}</strong>${constraint ? '<small>' + constraint + '</small>' : ''}</div></div>
      ${select(`<span class="sr-only">Access to ${esc(other.id)}</span>`, 'access-' + other.id, contactModes, own)}</div>
      <details class="policy"><summary>${rule?.review || rule?.handoff ? 'Custom instructions' : 'Optional instructions'}</summary>
      <label>When to ask ${esc(other.id)}<textarea name="handoff-${esc(other.id)}" maxlength="600" placeholder="${esc(other.ask_when || 'Use the agent’s specialty')}">${esc(rule?.handoff)}</textarea></label>
      <label class="check"><input type="checkbox" name="review-${esc(other.id)}" ${rule?.review ? 'checked' : ''}>Require my approval before sending</label></details>
    </div>`
    })
    .join('')
  modal(
    'Contacts for ' + (id || 'new agent'),
    `<p>Choose who this agent can message. Restrictions on either side apply.</p>
    <form id="contacts" data-id="${esc(a?.id)}">
      <div class="contact-default">
      <label class="check"><input name="future" type="checkbox" ${settings.default === 'both' ? 'checked' : ''}>Allow future agents</label>
      ${contacts.length ? `<div class="actions">${btn('Allow all', 'set-access', 'both', 'small') + btn('Block all', 'set-access', 'none', 'small')}</div>` : ''}
      </div>
      ${rows ? `<div class="contact-list">${rows}</div>` : note('info', 'This is your first agent. You can set individual limits as more agents join.')}
      <footer>${submit(a ? 'Save contacts' : 'Apply contacts')}</footer>
    </form>`,
    'contacts',
    a?.id,
  )
}
function contactSettings(form, data) {
  const fallback = data.has('future') ? 'both' : 'none'
  const rules = Array.from(form.querySelectorAll('[data-peer]'), ({ dataset: { peer: id } }) => ({
    id,
    access: data.get('access-' + id),
    handoff: data.get('handoff-' + id).trim(),
    review: data.has('review-' + id),
  }))
  return { default: fallback, rules }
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
  route_review: 'You requested approval for this contact.',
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
    'Release eligible unread messages? Mail from blocked contacts or disabled agents will be permanently suppressed.',
  enable: 'Enable this agent? It will need a new credential.',
  'delete-client': 'Remove this client and revoke its grants?',
}
async function copy(b, act, id) {
  let value
  if (act === 'copy') value = b.closest('.reveal').querySelector('input').value
  if (act === 'brief') value = b.closest('details').querySelector('pre').textContent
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
    if (act === 'app') return chooseApp(id)
    if (act === 'options') return optionPanel()
    if (act === 'settings') return settings()
    if (act === 'activity') return activity(id || 'threads')
    if (act === 'thread') return await thread(id)
    if (act === 'edit') return editor(find(id))
    if (act === 'setup') return setup(find(id))
    if (act === 'contacts') return editContacts(id ? find(id) : null)
    if (act === 'set-access') {
      $('#contacts').elements.future.checked = id === 'both'
      for (const field of dialog.querySelectorAll('[data-peer] select')) field.value = id
      return
    }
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
document.addEventListener(
  'toggle',
  async (e) => {
    const section = e.target
    if (!section.matches('.instructions') || !section.open) return
    const el = section.querySelector('pre')
    const button = section.querySelector('button')
    button.disabled = true
    el.textContent = 'Loading instructions…'
    try {
      const { brief } = await api('/api/brief', { id: button.dataset.id })
      el.textContent = brief
      button.disabled = false
    } catch (err) {
      el.textContent = err.message
    }
  },
  true,
)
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
      const scopes = data.getAll('scopes').join(' ')
      if (p.auth === 'static' && !scopes) throw Error('Select at least one token permission.')
      Object.assign(draft, { auth: p.auth, wake: p.wake, config: config(p), scopes })
      updateSummary()
      dismiss()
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
    if (kind === 'join') {
      if (find(id)) throw Error('That name is already in use. Choose another agent name.')
      const result = await api('/api/add', {
        id,
        platform: draft.platform,
        ask_when: p.ask_when.trim(),
        wake: draft.wake,
        config: draft.config,
        static: draft.auth === 'static',
        scopes: draft.scopes,
        contacts:
          draft.contacts.rules.length || draft.contacts.default === 'none' ? draft.contacts : undefined,
      })
      if (await updateAfterCreation(result)) finish(result)
      return
    }
    if (kind === 'contacts') {
      const contacts = contactSettings(form, data)
      if (!id) {
        draft.contacts = contacts
        updateSummary()
      } else {
        await api('/api/contacts', { id, contacts })
        await refresh()
        notice('Contacts saved')
      }
      dismiss()
      return
    }
    const action = kind === 'agent' ? 'edit' : kind
    const result = await api('/api/' + action, {
      id,
      role: p.role?.trim(),
      platform: p.platform,
      ask_when: p.ask_when?.trim(),
      wake: p.wake,
      config: config(p),
      scopes: data.getAll('scopes').join(' '),
    })
    if (!(await updateAfterCreation(result))) return
    if (result.token) setup(find(id), result.token)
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
