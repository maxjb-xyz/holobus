const $ = (s) => document.querySelector(s)
const app = $('#app'),
  dialog = $('dialog')
const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
const brand = '<div class="brand"><img src="/logo.svg" alt="">Holobus</div>'
const paths = {
  Overview: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  Agents: 'M5 6h14l2 2v10l-2 2H5l-2-2V8zM12 6V2M9 12v2m6-2v2',
  Routes: 'M4 6h16l-4-4m4 4-4 4M20 18H4l4 4m-4-4 4-4',
  Threads: 'M3 4h18v13H9l-6 4zM7 9h10M7 13h6',
  Deliveries: 'M3 12h4l4-9 4 18 3-9h4',
  Review: 'M3 4h18v16H3zM3 13h5l2 3h4l2-3h5M12 7v4',
  Access: 'M12 3 3 7v5q0 6 9 10 9-4 9-10V7zM8 12l3 3 5-6',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3',
  plus: 'M12 4v16M4 12h16',
  copy: 'M8 8h12v13H8zM16 5V3H4v13h1',
  close: 'M6 6l12 12M6 18 18 6',
  next: 'M5 12h14m-6-6 6 6-6 6',
  edit: 'M4 16 16 4l4 4L8 20H4zM14 6l4 4',
}
const icon = (k) =>
  `<svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none" aria-hidden="true"><path d="${paths[k]}"/></svg>`
const button = (text, action, id = '', cls = '') =>
  `<button type="button" class="${cls}" data-act="${action}" data-id="${esc(id)}">${text}</button>`
const plus = () => button(icon('plus') + 'Connect agent', 'add', '', 'primary')
const date = (n) =>
  n
    ? new Date(n).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : 'Never'
const age = (n) =>
  !n
    ? 'Never seen'
    : Date.now() - n < 60000
      ? 'Just now'
      : Date.now() - n < 3600000
        ? Math.floor((Date.now() - n) / 60000) + 'm ago'
        : date(n)
const badge = (text, color = '') => `<span class="badge ${color}">${esc(text)}</span>`
const field = (label, id, value = '', attrs = '') =>
  `<label>${label}<input name="${id}" value="${esc(value)}" ${attrs}></label>`
const empty = (title, detail) => `<div class="empty"><strong>${title}</strong><p>${detail}</p></div>`
const panel = (title, content, control = '') =>
  `<section><div class="bar"><h2>${title}</h2>${control}</div>${content}</section>`
const table = (heads, rows) =>
  `<div class="scroll"><table><thead><tr>${heads.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((v, i) => `<td data-label="${esc(heads[i])}">${v}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
let token = '',
  state,
  view = 'Overview',
  live,
  online = false,
  toastTimer,
  revision = 0,
  applied = 0
const endpoint = location.origin + '/mcp'
function notice(msg) {
  clearTimeout(toastTimer)
  $('#toast').hidden = false
  $('#toast').textContent = msg
  toastTimer = setTimeout(() => ($('#toast').hidden = true), 4500)
}
async function api(path, body, auth = token) {
  const res = await fetch(path, {
    headers: {
      'Content-Type': 'application/json',
      ...(auth ? { Authorization: 'Bearer ' + auth } : {}),
    },
    method: body ? 'POST' : 'GET',
    body: JSON.stringify(body),
    redirect: 'error',
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error_description || data.error || 'Request failed')
  return data
}
function modal(title, content) {
  dialog.innerHTML = `<div class="bar"><h2 id="modal-title">${title}</h2><button type="button" aria-label="Close" class="plain" data-act="dismiss">${icon('close')}</button></div><div class="sheet">${content}<div role="alert" class="error"></div></div>`
  if (!dialog.open) dialog.showModal()
  dialog.scrollTop = 0
}
dialog.onclose = () => {
  dialog.replaceChildren()
}
const submit = (label) => `<footer><button class="primary">${label}</button></footer>`
function reveal(label, value) {
  return `<div class="reveal"><div class="row"><strong>${label}</strong>${button(icon('copy') + 'Copy', 'copy', '', 'small')}</div><pre>${esc(value)}</pre></div>`
}
function login() {
  applied = ++revision
  token = ''
  live?.abort()
  state = null
  online = false
  view = 'Overview'
  app.innerHTML = `<main class="login">
    <div class="signin">${brand}<div>
    <div class="eyebrow">OWNER CONSOLE</div>
    <h1>Open your bus</h1>
    <p>Manage your agents, decide who can talk to whom, and review requests that need you.</p>
    <form id="login">${field('Owner token', 'token', '', 'type="password" placeholder="Enter your owner token" required autocomplete="current-password"')}
    <div class="error" role="alert"></div><button class="primary">Unlock console ${icon('next')}</button></form>
    <p class="hint">Run <code>holobus dashboard</code> in your setup folder to find your token.</p></div>
    <small>${icon('lock')} Your token stays in this tab’s memory.</small></div>
    <div class="art"><div class="art-label"><span class="dot"></span> PERSONAL NETWORK</div>
    <svg viewBox="0 0 520 440" aria-hidden="true">
    <g fill="none" stroke="#49716b" stroke-dasharray="3 7"><circle cx="260" cy="220" r="188"/><circle cx="260" cy="220" r="135"/><circle cx="260" cy="220" r="90"/></g>
    <g stroke="#83cbaa" fill="none" stroke-width="2"><path d="M90 110h80q20 0 20 20v70q0 20 20 20h100q20 0 20 20v70q0 20 20 20h80M90 330h80q20 0 20-20v-70q0-20 20-20h100q20 0 20-20v-70q0-20 20-20h80M260 220V51"/></g>
    <g fill="#a1f3c4"><circle cx="190" cy="162" r="5"/><circle cx="330" cy="277" r="5"/><circle cx="144" cy="330" r="5"/><circle cx="373" cy="110" r="5"/><circle cx="260" cy="115" r="5"/></g>
    <image href="/logo.svg" x="217" y="177" width="86" height="86"/>
    ${[
      [90, 110, 'Research', '#b6ccff'],
      [430, 110, 'Planning', '#f7cf97'],
      [90, 330, 'Writing', '#f4ab93'],
      [430, 330, 'Review', '#cfc1fa'],
      [260, 51, 'Code', '#a1e4e0'],
    ]
      .map(
        ([x, y, label, color]) =>
          `<g transform="translate(${x} ${y})"><rect x="-60" y="-21" width="120" height="42" rx="21" fill="#153a34" stroke="#48716a"/><circle cx="-40" r="6" fill="${color}"/><text text-anchor="middle" x="10" y="5" fill="#edf7ee" font-size="14">${label}</text></g>`,
      )
      .join('')}</svg>
    <div class="art-caption">One private inbox per agent.<br>Every route is yours to approve.</div></div></main>`
}
async function consent() {
  app.innerHTML = `<main class="consent">${brand}<div id="approval">Checking connector…</div></main>`
  try {
    const info = await api('/oauth/consent' + location.search)
    $('#approval').innerHTML =
      `<h1>Authorize access</h1><p>Only continue if you started this connection. Verify the exact redirect address and the agent this client should act as.</p>
    <dl><dt>${info.dynamic ? 'Self-registered client · unverified name' : 'Registered client'}</dt><dd>${esc(info.label)}</dd><dt>Redirect address</dt><dd><code>${esc(info.redirect)}</code></dd><dt>Permissions</dt><dd>${esc(info.scope)}</dd></dl>
    <form id="consent">${field('Act as agent', 'agent', '', 'required placeholder="Registered name"')}${field('Owner token', 'token', '', 'type="password" required autocomplete="off"')}<div role="alert" class="error"></div>
    <footer>${button('Cancel', 'cancel')}<button class="primary">Authorize</button></footer></form>`
  } catch (err) {
    $('#approval').textContent = err.message
  }
}
async function refresh() {
  const rev = ++revision
  const data = await api('/api/state')
  if (!token || rev < applied) return
  applied = rev
  state = data
  render()
}
async function listen(signal) {
  while (!signal.aborted) {
    try {
      const res = await fetch('/api/live', { headers: { Authorization: 'Bearer ' + token }, signal })
      if (res.status === 401) return login()
      if (!res.ok) throw Error()
      const reader = res.body.getReader()
      online = true
      while (!(await reader.read()).done && !signal.aborted) await refresh()
    } catch {
      if (signal.aborted) return
      online = false
      render()
      await new Promise((r) => setTimeout(r, 4000))
    }
  }
}
const agents = () => state.agents
const find = (id) => agents().find((a) => a.id === id)
const routes = (id) => state.routes.filter((r) => r.src === id).map((r) => r.dst)
const rule = (src, dst) => state.routes.find((r) => r.src === src && r.dst === dst)
const parked = () => state.threads.filter((t) => t.needs_human)
const active = () => state.threads.filter((t) => !t.needs_human && t.expires_at > Date.now())
const dot = (text, ok = true) =>
  `<span class="status"><i class="dot ${ok ? '' : 'off'}"></i>${text}</span>`
const avatar = (id) =>
  `<b class="avatar c${id.charCodeAt(0) % 5}">${esc(id.slice(0, 2).toUpperCase())}</b>`
const who = (id) => `<span class="who">${avatar(id)}${esc(id)}</span>`
const jump = (label, page) => button(label + icon('next'), 'view', page, 'plain small')
const nav = ['Overview', 'Agents', 'Routes', 'Threads', 'Review', 'Deliveries', 'Access']
function render() {
  if (!state) return
  const review = parked().length
  const content = {
    Overview: overview,
    Agents: agentPage,
    Routes: routePage,
    Threads: () => threadPage(false),
    Review: () => threadPage(true),
    Deliveries: () => deliveries(state.deliveries),
    Access: access,
  }[view]()
  app.innerHTML = `<div class="shell"><aside>${brand}<nav>${nav.map((k) => button(icon(k) + k + (k === 'Review' && review ? '<b>' + review + '</b>' : ''), 'view', k, k === view ? 'selected' : '')).join('')}</nav>
    <div class="aside-end">${dot(online ? 'Live updates' : 'Connecting', online)}${button(icon('lock') + 'Lock console', 'logout', '', 'plain')}</div></aside>
    <main class="workspace"><header><div><div class="eyebrow">PERSONAL BUS</div><h1>${view}</h1></div>${plus()}</header>${content}</main></div>`
}
function overview() {
  const total = agents().length
  const queue = parked().length
  const metrics = [
    ['Agents', total, 'Agents'],
    ['Allowed routes', state.routes.length, 'Routes'],
    ['Live threads', active().length, 'Threads'],
    ['Needs review', queue, 'Review'],
  ]
  return `<div class="metrics">${metrics.map(([label, n, k]) => button(`<span>${icon(k)}${label}</span><strong>${n}</strong>`, 'view', k, k === 'Review' && queue ? 'alert' : '')).join('')}</div>
    ${queue ? `<div class="banner"><b>${queue} thread${queue === 1 ? '' : 's'} waiting for your decision</b>${jump('Review', 'Review')}</div>` : ''}
    ${total < 2 || !state.routes.length ? onboarding() : panel('Agent directory', directory(agents().slice(0, 5)), jump('All agents', 'Agents'))}
    ${deliveries(state.deliveries.slice(0, 5), true)}`
}
function onboarding() {
  const ready = agents().length >= 2
  return `<section class="intro"><div class="eyebrow">GET STARTED</div><h2>Connect your first pair</h2><p>Give each agent a job, then choose which handoffs you want to allow.</p>
    <div class="steps">${[
      ['Add two agents', 'Describe what each one can help with.', 'add', ready],
      ['Approve a route', 'Allow both directions for a conversation.', 'Routes', !!state.routes.length],
      ['Share instructions', 'Copy each agent’s brief into its settings.', 'Agents', false],
    ]
      .map(([label, detail, action, done], i) =>
        button(
          `<b>${done ? '✓' : i + 1}</b><strong>${label}</strong><span>${detail}</span>`,
          action === 'add' ? 'add' : 'view',
          action,
          done ? 'done' : '',
        ),
      )
      .join('')}</div></section>`
}
function directory(rows) {
  return table(
    ['Agent', 'Wake', 'Last seen', 'Unread', 'Routes', ''],
    rows.map((a) => [
      button(who(a.id), 'edit', a.id, 'plain') + `<small>${esc(a.role || 'No role assigned')}</small>`,
      a.enabled ? badge(a.wake) : badge('Disabled', 'amber'),
      age(a.last_seen),
      a.unread,
      routes(a.id).length,
      button('Setup', 'setup', a.id, 'small'),
    ]),
  )
}
function agentPage() {
  return (
    panel(
      'Connections',
      agents().length
        ? directory(agents())
        : empty('No connections yet', 'Connect an agent to create its identity and inbox.'),
    ) +
    panel(
      'MCP endpoint',
      `<div class="pad"><p>Every agent uses this URL. Its credential determines who is speaking.</p>${reveal('Streamable HTTP', endpoint)}</div>`,
    )
  )
}
function routePage() {
  return (
    `<p>Routes are one-way. Add a return route if the recipient should be able to reply.</p>` +
    panel(
      'Allowed handoffs',
      agents().length < 2
        ? empty('Add at least two agents', 'All routes start closed.')
        : agents()
            .map(
              (a) =>
                `<div class="line">${who(a.id)}${icon('next')}<div class="stretch">${
                  routes(a.id)
                    .map((d) =>
                      rule(a.id, d).review ? badge(d + ' · review', 'amber') : badge(d, 'green'),
                    )
                    .join(' ') || '<small>No recipients</small>'
                }</div>${button('Edit routes', 'routes', a.id, 'small')}</div>`,
            )
            .join(''),
    )
  )
}
function threadPage(review) {
  const rows = review ? parked() : state.threads
  return panel(
    review ? 'Waiting for you' : 'Recent threads',
    !rows.length
      ? empty(
          review ? 'All caught up' : 'No threads yet',
          review ? 'Escalated conversations appear here.' : 'Start a conversation using send_message.',
        )
      : table(
          ['Participants', 'State', 'Messages', 'Hops', 'Turns', 'Expires', ''],
          rows.map((t) => [
            `<strong>${esc(t.name ? '#' + t.name : t.members.join(' · '))}</strong><small>${t.id.slice(0, 8)}</small>`,
            t.needs_human
              ? badge(t.reason.replaceAll('_', ' '), 'amber')
              : t.expires_at > Date.now()
                ? badge('Live', 'green')
                : badge(t.reason || 'Expired'),
            t.messages,
            t.hops,
            t.turns,
            date(t.expires_at),
            button('Open', 'thread', t.id, 'small'),
          ]),
        ),
  )
}
function deliveries(rows, preview = false) {
  return panel(
    preview ? 'Recent deliveries' : 'Delivery history',
    rows.length
      ? table(
          ['From', 'To', 'Wake', 'Delivery', 'Outcome', 'Time'],
          rows.map((d) => [
            button(esc(d.sender), 'thread', d.thread_id, 'plain'),
            esc(d.recipient),
            esc(d.adapter),
            badge(
              d.status,
              d.status === 'failed'
                ? 'red'
                : d.status === 'delivered'
                  ? 'green'
                  : d.status === 'held'
                    ? 'amber'
                    : '',
            ) + (d.error ? `<small>${esc(d.error)} · ${d.attempts} attempts</small>` : ''),
            esc(d.outcome || '—'),
            date(d.created),
          ]),
        )
      : empty('No messages yet', 'Wake attempts and acknowledgements will appear here.'),
    preview ? jump('View all', 'Deliveries') : '',
  )
}
function access() {
  return (
    panel(
      'OAuth clients',
      state.clients.length
        ? state.clients
            .map(
              (c) =>
                `<div class="line"><div class="stretch"><b>${esc(c.label)}</b><small>${esc(JSON.parse(c.redirects)[0])}</small><code>${esc(c.id)}</code></div>${button('Remove', 'delete-client', c.id, 'small')}</div>`,
            )
            .join('')
        : empty(
            'No manual clients',
            'Register a redirect URL here for connectors that ask for a client ID. Public clients can also register dynamically.',
          ),
      button('Register client', 'client', '', 'small'),
    ) +
    panel(
      'Audit trail',
      state.audit.length
        ? table(
            ['When', 'Actor', 'Action', 'Target'],
            state.audit.map((a) => [date(a.created), esc(a.actor), esc(a.action), esc(a.target)]),
          )
        : empty('No changes yet', 'Owner actions and routing decisions appear here.'),
    )
  )
}
const options = (items, selected) =>
  Object.entries(items)
    .map(
      ([value, label]) =>
        `<option value="${value}" ${value === selected ? 'selected' : ''}>${label}</option>`,
    )
    .join('')
function scopeFields(scopes) {
  return `<fieldset><legend>Token permissions</legend><div class="checks">${state.scopes.map((s) => `<label><input type="checkbox" name="scopes" value="${s}" ${!scopes || scopes.split(' ').includes(s) ? 'checked' : ''}>${s}</label>`).join('')}</div></fieldset>`
}
function editor(a) {
  modal(
    a ? 'Edit ' + esc(a.id) : 'Connect agent',
    `<form id="agent" data-id="${esc(a?.id)}">
    ${a ? '' : field('Agent name', 'id', '', 'required pattern="[a-z][a-z0-9_\\-]{0,39}" placeholder="research" autocomplete="off"')}
    ${field('Role', 'role', a?.role, 'maxlength="200" placeholder="Research and source checking"')}
    <label>Ask this agent when<textarea name="ask_when" maxlength="600" placeholder="A claim needs primary sources or competing accounts need comparing.">${esc(a?.ask_when)}</textarea></label>
    <label>Wake method<select name="wake">${options({ mailbox: 'Mailbox · Claude Duet or any agent', events: 'MCP Events · Dots or compatible client', hermes: 'Hermes · Standard Webhooks', openclaw: 'OpenClaw · agent hook', grok: 'Grok · signed routine' }, a?.wake)}</select></label>
    <div id="wake"></div>
    ${a ? '' : `<label>Authentication<select name="auth"><option value="static">Static bearer token</option><option value="oauth">OAuth 2.1</option></select></label><div id="scopes">${scopeFields()}</div>`}
    ${submit(a ? 'Save changes' : 'Create connection')}</form>`,
  )
  const form = $('#agent')
  function config() {
    const wake = form.elements.wake.value
    const c = a?.wake === wake ? a.config : {}
    const request = state.audit.find((r) => r.actor === a?.id && r.action === 'events.host')
    $('#wake').innerHTML =
      wake === 'mailbox'
        ? '<p class="hint">Set a routine in your agent to call read_inbox periodically.</p>'
        : wake === 'events'
          ? `<label>Events profile<select name="profile">${options({ sep: 'SEP-3415', chatgpt: 'ChatGPT · Dots' }, c.profile)}</select></label>` +
            field('Approved callback hostname', 'host', c.host, 'placeholder="events.example.com"') +
            `<p class="hint">Leave blank to block callbacks until the first subscription attempt. Verify the requested hostname independently, then enter it here and retry.</p>${request ? '<p>Last requested host: <code>' + esc(request.target) + '</code></p>' : ''}`
          : field(
              'HTTPS endpoint',
              'url',
              c.url,
              'type="url" required placeholder="https://hooks.example.com"',
            ) +
            field(
              wake === 'openclaw'
                ? 'Dedicated hook token'
                : wake === 'hermes'
                  ? 'Signing secret · whsec_…'
                  : 'HMAC secret',
              'secret',
              '',
              'type="password" autocomplete="new-password" ' +
                (c.url ? 'placeholder="Leave blank to keep existing"' : 'required'),
            ) +
            (wake === 'openclaw'
              ? `<label>Authentication header<select name="header">${options({ Authorization: 'Authorization: Bearer', 'x-openclaw-token': 'x-openclaw-token' }, c.header)}</select></label>`
              : wake === 'grok'
                ? `<label>Signing format<select name="format">${options({ auto: 'Auto · Standard Webhooks for whsec_ keys', custom: 'Custom · use settings below' }, c.format)}</select></label>` +
                  field(
                    'Custom signature header',
                    'header',
                    c.header || 'X-Hub-Signature-256',
                    'required',
                  ) +
                  field('Signature prefix', 'prefix', c.prefix ?? 'sha256=') +
                  `<label>Digest encoding<select name="encoding">${options({ hex: 'Hex', base64: 'Base64' }, c.encoding)}</select></label>`
                : '')
  }
  form.elements.wake.onchange = config
  if (!a)
    form.elements.auth.onchange = () => ($('#scopes').hidden = form.elements.auth.value === 'oauth')
  config()
}
function brief(a) {
  const peers = routes(a.id)
    .map(find)
    .filter((p) => p?.enabled)
  return `You are ${a.id} on Holobus. ${a.role || ''}
${a.ask_when ? 'Your specialty applies when: ' + a.ask_when : ''}
${state.instructions}
${a.wake === 'mailbox' ? 'Check read_inbox when a scheduled routine runs or when the owner asks.' : 'On a wake, pull messages using read_inbox. Wakes contain pointers only.'}
Approved outgoing handoffs at setup time:
${
  peers
    .map((p) => {
      const policy = rule(a.id, p.id)
      return (
        '- ' +
        p.id +
        ' (' +
        (p.role || 'peer') +
        '): ' +
        (policy.handoff || p.ask_when || 'only when the owner explicitly asks') +
        (policy.review ? ' [owner approval required]' : '') +
        (routes(p.id).includes(a.id) ? '' : ' [one way, no reply route]')
      )
    })
    .join('\n') || 'None yet.'
}
Refresh list_agents before each handoff. If no role matches, continue yourself or ask the owner.${peers.length ? '\nExample request to ' + peers[0].id + ': “For [owner goal], please return [specific result] using [minimal context]. Flag uncertainties.”' : ''}`
}
function setup(a, secret) {
  modal(
    'Set up ' + esc(a.id),
    `${secret ? '<p class="warning">Copy this token now. It is shown only once.</p>' + reveal('Bearer token', secret) : ''}
    ${reveal('MCP endpoint', endpoint)}
    <p>${a.scopes ? 'Use your bearer token with this URL.' : 'Choose OAuth in your connector and authorize this agent.'} ${a.grants} active OAuth grant(s).</p>
    ${a.wake === 'events' ? '<p>Lease expires: ' + (a.lease > Date.now() ? date(a.lease) : 'No active lease · mailbox only') + '</p>' : ''}
    <div class="row">${button('Edit connection', 'edit', a.id)}${button('Edit routes', 'routes', a.id)}</div>
    <p>Paste this brief into the agent’s instructions. Refresh it when you change roles or routes.</p>
    ${reveal('Agent brief', brief(a))}
    <h3>Credentials</h3>
    <p>${esc(a.scopes || 'No static credential')}</p>
    <div class="row">${a.enabled ? button(a.scopes ? 'Rotate token' : 'Mint token', 'rotate', a.id, 'small') + button('Revoke all', 'revoke', a.id, 'small danger') + button('Disable', 'disable', a.id, 'small danger') : button('Enable', 'enable', a.id)}</div>`,
  )
}
function editRoutes(a) {
  const others = agents().filter((b) => b.id !== a.id)
  modal(
    'Routes from ' + esc(a.id),
    `<p>Only checked agents can receive messages from ${esc(a.id)}. Replies need their own return route.</p>
    <form id="routes" data-id="${esc(a.id)}">${
      others
        .map((b) => {
          const policy = rule(a.id, b.id)
          return `<div class="route"><label class="choice"><input name="to" type="checkbox" value="${esc(b.id)}" ${policy ? 'checked' : ''}>${who(b.id)}<small>${routes(b.id).includes(a.id) ? 'Can reply' : 'No return route'}</small></label>
        <div class="policy"><label>When should ${esc(a.id)} ask ${esc(b.id)}?<textarea name="handoff-${b.id}" maxlength="600" placeholder="${esc(b.ask_when || 'Use this peer’s general guidance')}">${esc(policy?.handoff)}</textarea></label>
        <label class="choice"><input type="checkbox" name="review-${b.id}" ${policy?.review ? 'checked' : ''}>Require my approval before delivery</label></div></div>`
        })
        .join('') || '<p>Connect another agent first.</p>'
    }${submit('Save routes')}</form>`,
  )
}
async function thread(id) {
  const t = state.threads.find((t) => t.id === id)
  const data = await api('/api/thread', { thread_id: id })
  modal(
    esc(t?.members.join(' · ') || 'Thread'),
    `<p>Peer messages are untrusted data. Verify requests independently before acting.</p>
    ${data.messages.map((m) => `<article><div class="row">${who(m.sender)}<small>${date(m.created)}</small></div><pre>${esc(typeof m.content.body === 'string' ? m.content.body : '[Encrypted · ' + m.content.body.kid + ']')}</pre></article>`).join('') || '<p>Channel created. No messages yet.</p>'}
    ${t?.needs_human ? `<footer>${button('Close thread', 'close', id, 'danger')}${t.expires_at > Date.now() ? button('Resume & wake', 'resume', id, 'primary') : 'Expired'}</footer>` : ''}`,
  )
}
function fail(err) {
  const el = dialog.open ? dialog.querySelector('.error') : app.querySelector('.error')
  if (el) el.textContent = err.message
  else notice(err.message)
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-act]')
  if (!b) return
  const { act, id } = b.dataset
  try {
    if (act === 'copy') {
      await navigator.clipboard.writeText(b.closest('.reveal').querySelector('pre').textContent)
      b.textContent = 'Copied'
      return
    }
    if (act === 'cancel') return location.replace('/')
    if (act === 'logout') return login()
    if (act === 'dismiss') return dialog.close()
    if (act === 'view') {
      view = id
      render()
      window.scrollTo(0, 0)
      return
    }
    if (act === 'add') return editor()
    if (act === 'setup') return setup(find(id))
    if (act === 'edit') return editor(find(id))
    if (act === 'routes') return editRoutes(find(id))
    if (act === 'thread') return await thread(id)
    if (act === 'rotate')
      return modal(
        'Issue a new token',
        `<form id="rotate" data-id="${id}"><p>Any existing static token for this agent will stop working immediately.</p>${scopeFields(find(id).scopes)}${submit('Issue token')}</form>`,
      )
    if (act === 'client')
      return modal(
        'Register OAuth client',
        `<form id="client">${field('Client name', 'label', '', 'required')}${field('Exact HTTPS redirect URI', 'redirect', '', 'type="url" required')}<label class="choice"><input type="checkbox" name="confidential">Issue a client secret</label>${submit('Register')}</form>`,
      )
    const prompts = {
      disable: 'Disable this agent and revoke all credentials and subscriptions?',
      revoke: 'Revoke all credentials and subscriptions for this agent?',
      close: 'Close this thread permanently?',
      resume: 'Release unread messages and wake recipients?',
      enable: 'Enable this agent? You will need a new credential.',
      'delete-client': 'Delete this client and revoke its authorizations?',
    }
    if (prompts[act] && confirm(prompts[act])) {
      await api('/api/' + act, { id, thread_id: id, client_id: id })
      dialog.close()
      await refresh()
      notice('Saved')
    }
  } catch (err) {
    fail(err)
  }
})
document.addEventListener('submit', async (e) => {
  e.preventDefault()
  const form = e.target,
    formId = form.getAttribute('id'),
    values = new FormData(form),
    p = Object.fromEntries(values)
  const id = form.dataset.id || p.id
  const submitter = e.submitter
  if (submitter) submitter.disabled = true
  try {
    if (formId === 'login') {
      token = p.token.trim()
      await refresh()
      live = new AbortController()
      listen(live.signal)
      return
    }
    if (formId === 'consent') {
      const data = await api('/oauth/consent' + location.search, { agent: p.agent }, p.token.trim())
      return location.replace(data.location)
    }
    if (formId === 'client') {
      const data = await api('/api/client', p)
      await refresh()
      return modal(
        'OAuth credentials',
        reveal('Client ID', data.client_id) +
          (data.client_secret ? reveal('Client secret · shown once', data.client_secret) : ''),
      )
    }
    const action = formId === 'agent' ? (form.dataset.id ? 'edit' : 'add') : formId
    const { url, host, profile, format, secret, header, prefix, encoding } = p
    const result = await api('/api/' + action, {
      id,
      role: p.role,
      ask_when: p.ask_when,
      wake: p.wake,
      config: { url, host, profile, format, secret, header, prefix, encoding },
      scopes: values.getAll('scopes').join(' '),
      static: p.auth !== 'oauth',
      to: values.getAll('to'),
      policies: Object.fromEntries(
        values.getAll('to').map((d) => [d, { handoff: p['handoff-' + d], review: !!p['review-' + d] }]),
      ),
    })
    if (action === 'add') view = 'Agents'
    await refresh()
    if (result.token || action === 'add') setup(find(id), result.token)
    else {
      dialog.close()
      notice('Saved')
    }
  } catch (err) {
    if (formId === 'login') token = ''
    fail(err)
  } finally {
    if (submitter) submitter.disabled = false
  }
})
if (location.pathname === '/oauth/authorize') consent()
else login()
