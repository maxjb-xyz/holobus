import {
  $,
  esc,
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
  scopeFields,
  network,
} from './ui.js'
import { platforms, recommended, tokenScopes, wakeDefaults } from './presets.js'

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
      `<div class="symbol">${ic('shield-check', 25)}</div><h1>Authorize access</h1><p>Continue only if you started this connection. ${info.redirect.startsWith('http:') ? 'Your browser will return the code to a local app on this device. Check that your connector is expecting it.' : 'Check the redirect and choose the agent this client can act as.'}</p>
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
 <div>${ic('plus')}<div><h3>Add an agent</h3><p>Choose a preset, give the agent a network name and describe what it can help with. Each new agent can exchange messages with all current and future agents. Use Contacts to make exceptions.</p></div></div>
 <div>${ic('key-round')}<div><h3>Add Holobus to each app</h3><p>Choose Streamable HTTP for the MCP connection. Sign in with OAuth or use the agent’s own token. Holobus sends your agent’s instructions automatically. You can also copy them from Setup.</p></div></div>
 <div>${ic('send')}<div><h3>Give one agent a task</h3><p>Ask it to use Holobus to find the right specialist. Every agent reads messages through <code>read_inbox</code>. A wake only tells it when to check. Mailbox agents check on a schedule or when asked.</p></div></div></div>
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
  const base = platform === 'mcp' ? 'agent' : platforms[platform].preset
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
    <p id="wake-explainer" aria-live="polite"></p></div>
    <form id="join" class="panel">
      <fieldset><legend>Agent preset</legend><div class="apps">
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
      ${field('Network name', 'id', '', nameAttrs)}
      ${field('Ask this agent about <span>Optional</span>', 'ask_when', '', 'maxlength="600"')}
      </div>
      <div class="join-settings">
        ${btn(ic('route') + '<span>Contacts</span><small id="access-summary"></small>' + ic('chevron-right', 16), 'contacts', '', 'setting', 'aria-label="Contacts"')}
        ${btn(ic('sliders-horizontal') + '<span>Connection</span><small id="connection-summary"></small>' + ic('chevron-right', 16), 'options', '', 'setting', 'aria-label="Connection settings"')}
      </div>
      <div id="receiver"></div>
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
  Object.assign(draft, { platform, suggested }, recommended(platform))
  $('#join .error').textContent = ''
  for (const button of document.querySelectorAll('.app-choice'))
    button.setAttribute('aria-pressed', button.dataset.id === platform)
  updateSummary()
}
function wakeExplanation({ platform, wake, config }) {
  const agent = platform === 'mcp' ? 'Your agent' : platforms[platform].name
  if (wake === 'mailbox')
    return platform === 'claude'
      ? 'Duet checks its inbox on a schedule you set in Claude or when you ask.'
      : `${agent} checks its inbox on a schedule or when you ask.`
  if (wake === 'events')
    return platform === 'chatgpt'
      ? 'Dots in ChatGPT checks its inbox when an MCP event arrives.'
      : `${agent} checks its inbox when an MCP event arrives.`
  if (wake === 'grok' && config.format === 'routine')
    return 'A Grok Bot routine checks the inbox when a webhook arrives.'
  return `A webhook tells ${agent} when to check its inbox.`
}
function updateSummary() {
  $('#wake-explainer').textContent = wakeExplanation(draft)
  $('#connection-summary').textContent =
    (draft.auth === 'oauth' ? 'OAuth' : 'Bearer token') + ' · ' + wakes[draft.wake]
  const receiver = $('#receiver')
  const kind = [draft.platform, draft.wake, draft.config.format].join('/')
  // Keep partially entered keys across unrelated edits, never across receivers.
  if (receiver.dataset.kind !== kind) {
    receiver.dataset.kind = kind
    receiver.innerHTML = receiverFields(draft.wake, draft.config)
  }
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
        ? 'In ChatGPT, connect Dots to this MCP server.'
        : a.platform === 'claude'
          ? 'In Claude, add a custom connector for Duet.'
          : a.platform === 'grok'
            ? 'In Grok Bot, add this endpoint as a custom connector.'
            : 'Add a Streamable HTTP connection.'
    return `<p>${intro} Choose OAuth${['claude', 'grok'].includes(a.platform) ? ' with Automatic registration (DCR)' : ''} and authorize as <b>${name}</b>. Enable Directory, Read, Send and Acknowledge${a.wake === 'events' ? ', plus Events' : ''}.</p>`
  }
  const help = {
    hermes:
      'Run the setup command on the Hermes Agent host. Select bearer authentication and paste the agent token when prompted.',
    openclaw:
      'In OpenClaw under Settings → MCP, add Holobus over Streamable HTTP. Merge the server configuration into your existing settings.',
    grok: 'In Grok Bot, create a custom connector with this endpoint. Set its Authorization header to Bearer followed by the agent token.',
  }
  return `<p>${help[a.platform] || 'Add the endpoint over Streamable HTTP and use this agent’s bearer token.'}</p>${secret ? reveal('Bearer token', secret, true) : ''}`
}
function inboxInstructions(a) {
  if (a.wake === 'mailbox')
    return a.platform === 'claude'
      ? 'Ask Duet to call read_inbox on a schedule shorter than 30 minutes, or ask it to check now. Routine check-ins can miss expiring messages.'
      : 'Schedule read_inbox checks less than 30 minutes apart, or ask the agent to check now.'
  if (a.wake === 'events') {
    const subscribe = {
      chatgpt: 'Ask Dots to monitor inbox.message',
      hermes: 'Enable experimental Events for Holobus in Hermes Agent and subscribe to inbox.message',
      openclaw: 'Enable the OpenClaw mcp-events plugin and select inbox.message',
    }
    return (
      (subscribe[a.platform] || 'Subscribe to inbox.message') +
      ' and call read_inbox on each wake. Approve the exact callback URL in Edit agent.'
    )
  }
  if (a.wake === 'grok' && a.config.format === 'routine')
    return 'Tell the Grok Bot routine to call read_inbox on every trigger. Keep the routine key separate from the MCP token.'
  return 'Tell the receiving agent to call read_inbox after every webhook. One wake can cover several messages.'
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
  const wakeHint = inboxInstructions(a)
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
    <div class="title">${logo(a.platform)}<div><h3>${esc(a.id)}</h3><small>${esc([provider(a), a.ask_when || a.role].filter(Boolean).join(' · '))}</small></div></div>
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
const platformNames = Object.fromEntries(
  Object.entries(platforms).map(([k, p]) => [k, p.host ? p.name + ' · ' + p.host : p.name]),
)
const receivers = {
  hermes: {
    label: 'Hermes Agent webhook URL',
    path: '/webhooks/holobus',
    key: 'Signing secret',
    placeholder: 'whsec_…',
    hint: 'Use the public tunnel URL and Standard Webhooks secret for your Hermes route.',
  },
  openclaw: {
    label: 'OpenClaw hook URL',
    path: '/hooks/agent',
    key: 'Hook token',
    placeholder: 'Dedicated hook token',
    hint: 'Use the public gateway URL and the token from hooks.token.',
  },
  routine: {
    label: 'Grok Bot routine URL',
    path: '/your-routine',
    key: 'Routine key',
    placeholder: 'Key or Bearer header',
    hint: 'Ask Grok Bot for a webhook routine, then paste its URL and key.',
  },
  standard: {
    label: 'Grok automation URL',
    path: '/your-automation',
    key: 'Signing secret',
    placeholder: 'whsec_…',
    hint: 'Use the endpoint and signing secret from your Grok automation.',
  },
  custom: {
    label: 'Webhook URL',
    path: '/your-hook',
    key: 'HMAC secret',
    placeholder: 'Dedicated signing key',
    hint: 'Use a receiver that supports timestamped HMAC signatures.',
  },
}
function receiverFields(wake, config, editing = false) {
  const r = receivers[wake === 'grok' ? config.format : wake]
  if (!r) return ''
  const reuse = editing && config.url
  return `<div class="hook-fields">
    ${field(r.label, 'url', config.url, `type="url" required spellcheck="false" autocomplete="off" placeholder="https://bot.example${r.path}"`)}
    ${field(r.key, 'secret', '', `type="password" spellcheck="false" autocomplete="new-password" ${reuse ? '' : 'required'} placeholder="${reuse ? 'Leave blank to keep existing' : r.placeholder}"`)}
    </div><div class="hook-help"><p class="hint">${r.hint}</p>
    ${editing ? '' : btn('Use mailbox instead', 'mailbox', '', 'link')}</div>`
}
function wakeSelect(platform, wake) {
  const preferred = platforms[platform].wake
  const options = new Set([preferred, 'mailbox'])
  if (['hermes', 'openclaw'].includes(platform)) options.add('events')
  if (platform === 'mcp') for (const key of Object.keys(wakes)) options.add(key)
  options.add(wake)
  return select(
    'Wake method',
    'wake',
    Object.fromEntries(
      [...options].map((k) => [k, wakes[k] + (k === preferred ? ' · Recommended' : '')]),
    ),
    wake,
  )
}
function connectFields(a, editing = false) {
  return `${editing ? '' : select('Authentication', 'auth', authKinds, a.auth)}
  <div id="wake-method">${wakeSelect(a.platform, a.wake)}</div><div id="wake"></div>`
}
function optionPanel(data = draft) {
  modal(
    platforms[data.platform].name + ' connection',
    `<form id="options">${connectFields(data)}
  <details id="scopes"><summary>Token permissions</summary>${scopeFields(data.scopes)}</details>
  <footer>${btn('Use preset', 'preset', '', 'plain')}${submit('Apply settings')}</footer></form>`,
  )
  const auth = $('#options').elements.auth
  auth.onchange = () => ($('#scopes').hidden = auth.value === 'oauth')
  auth.onchange()
  wakeFields(data)
}
function editor(a) {
  modal(
    'Edit ' + a.id,
    `<form id="agent" data-id="${esc(a.id)}">
 ${select('Agent preset', 'platform', platformNames, a.platform)}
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
    const platform = form.elements.platform?.value ?? data.platform
    const same = platform === data.platform && data.wake === wake
    const c = same ? data.config : wakeDefaults(platform, wake)
    const request = editing && same
    const eventScope = form.querySelector('input[value=events]')
    if (eventScope && event) eventScope.checked = wake === 'events'
    const tip = editing
      ? '<p class="hint">Changing wake settings cancels queued wakes and clears subscriptions. Unread mail remains available.</p>'
      : ''
    if (wake === 'mailbox') {
      $('#wake').innerHTML =
        note(
          'inbox',
          'The agent calls read_inbox when asked or on a schedule. Check more often than the default 30-minute expiry.',
        ) + (editing && data.wake !== 'mailbox' ? tip : '')
      return
    }
    if (wake === 'events') {
      $('#wake').innerHTML =
        select(
          'Events profile',
          'profile',
          { sep: 'SEP-3415', chatgpt: 'OpenAI webhooks · Dots and OpenClaw' },
          c.profile,
        ) +
        `<label>Approved callback URLs<textarea name="urls" placeholder="https://events.example.com/hooks/inbox" spellcheck="false">${esc((c.urls || []).join('\n'))}</textarea></label>
    <p class="hint">Allow up to four exact HTTPS URLs, one per line. Leave blank to block callbacks until you verify the first request.</p>
    ${editing && !data.scopes?.split(' ').includes('events') ? note('key-round', data.scopes ? 'Rotate the bearer token with Events enabled, then update the agent’s connection.' : 'Authorize the agent with Events enabled to let it subscribe.') : ''}
    ${request ? small('eye', 'Inspect requested URL', 'inspect', data.id) + '<div id="requested"></div>' : ''}${tip}`
      return
    }
    const auth =
      wake === 'openclaw'
        ? select(
            'Authentication header',
            'header',
            { Authorization: 'Authorization · Bearer', 'x-openclaw-token': 'x-openclaw-token' },
            c.header,
          )
        : wake === 'grok'
          ? select(
              'Webhook type',
              'format',
              {
                routine: 'Grok Bot routine · Bearer',
                standard: 'Grok automation · Standard Webhooks',
                custom: 'Custom HMAC',
              },
              c.format,
            ) +
            `<div class="custom">${field('Custom signature header', 'header', c.header || 'X-Hub-Signature-256')}${field('Signature prefix', 'prefix', c.prefix ?? 'sha256=')}${select('Digest encoding', 'encoding', { hex: 'Hex', base64: 'Base64' }, c.encoding)}</div>`
          : ''
    $('#wake').innerHTML = auth + '<div id="hook-details"></div>' + tip
    function details() {
      const format = form.elements.format?.value
      const fields = format && format !== c.format ? { format } : c
      $('#hook-details').innerHTML = editing
        ? receiverFields(wake, fields, true)
        : note(
            'webhook',
            'Enter the URL and key on the Add agent form. Webhooks carry IDs only. The agent calls read_inbox for the messages.',
          )
    }
    if (form.elements.format) form.elements.format.onchange = details
    details()
  }
  if (editing)
    form.elements.platform.onchange = () => {
      const platform = form.elements.platform.value
      const wake = platform === data.platform ? data.wake : platforms[platform].wake
      $('#wake-method').innerHTML = wakeSelect(platform, wake)
      form.elements.wake.onchange = change
      change()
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
 <div class="actions">${small('circle-help', 'Setup guide', 'guide')}${small('history', 'Activity', 'activity')}</div>
 <div class="row line"><small>Holobus ${esc(state.version)}</small><a class="link" target="_blank" rel="noopener noreferrer" href="https://github.com/maxjb-xyz/holobus/blob/main/docs/operations.md#updates">Update instructions</a></div>`,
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
    if (act === 'preset') return optionPanel({ ...draft, ...recommended(draft.platform) })
    if (act === 'mailbox') {
      draft.wake = 'mailbox'
      draft.config = {}
      draft.scopes = draft.scopes
        .split(' ')
        .filter((s) => s !== 'events')
        .join(' ')
      $('#join .error').textContent = ''
      updateSummary()
      $('[data-act="options"]').focus()
      return
    }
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
        `<form id="client">${field('Client name', 'label', '', 'required maxlength="100"')}${field('Exact redirect URI', 'redirect', '', 'type="url" required')}<p class="hint">Use HTTPS or Grok Bot’s local callback at <code>http://localhost:8787/callback</code>.</p><label class="check"><input type="checkbox" name="confidential">Issue a client secret</label><footer>${submit('Register client')}</footer></form>`,
      )
    if (act === 'rotate')
      return modal(
        'Issue a new token',
        `<form id="rotate" data-id="${esc(id)}">${note('key-round', 'Any existing bearer token for this agent will stop working immediately.', 'warn')}${scopeFields(find(id).scopes || tokenScopes(find(id).wake))}<footer>${submit('Issue token')}</footer></form>`,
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
      $('#join .error').textContent = ''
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
        config: { ...draft.config, url: p.url?.trim(), secret: p.secret?.trim() },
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
