import { icons, logos } from './icons.js'

export const $ = (s) => document.querySelector(s)
export const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
export const platforms = {
  chatgpt: { name: 'ChatGPT', logo: 'openai', auth: 'oauth', example: 'Data analysis' },
  claude: { name: 'Claude', logo: 'claude', auth: 'oauth', example: 'Editing drafts' },
  hermes: {
    name: 'Hermes Agent',
    short: 'Hermes',
    logo: 'hermesagent',
    auth: 'static',
    example: 'Checking sources',
  },
  openclaw: { name: 'OpenClaw', logo: 'openclaw', auth: 'static', example: 'Local projects' },
  grok: { name: 'Grok Bot', short: 'Grok', logo: 'grokbot', auth: 'static', example: 'Latest news' },
  mcp: {
    name: 'Other MCP client',
    short: 'Other MCP',
    logo: 'mcp',
    auth: 'static',
    example: 'Reviewing code',
  },
}
export const wakes = {
  mailbox: 'Mailbox',
  events: 'MCP Events',
  hermes: 'Hermes webhook',
  openclaw: 'OpenClaw hook',
  grok: 'Grok webhook',
}
export const endpoint = location.origin + '/mcp'
export const mark = '<img src="/logo.svg" width="36" height="36" alt="">'
export const ic = (key, size = 18) =>
  `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icons[key]}</svg>`
export const logo = (key, cls = '') =>
  `<span class="app-icon ${key} ${cls}"><svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd">${logos[platforms[key].logo]}</svg></span>`
export const btn = (text, action, id = '', cls = '', attr = '') =>
  `<button type="button" class="${cls}" data-act="${action}" data-id="${esc(id)}" ${attr}>${text}</button>`
export const tool = (title, key, action, id = '', cls = '') =>
  btn(ic(key), action, id, 'icon ' + cls, `title="${esc(title)}" aria-label="${esc(title)}"`)
export const small = (key, label, action, id = '', cls = '') =>
  btn(ic(key, 16) + label, action, id, 'small ' + cls)
export const submit = (label, key = '') =>
  `<button class="primary" type="submit">${label}${key ? ic(key) : ''}</button>`
export const date = (n) =>
  n
    ? new Date(n).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : 'Never'
export const age = (n) =>
  !n
    ? 'Never used'
    : Date.now() - n < 60000
      ? 'Just now'
      : Date.now() - n < 3600000
        ? Math.floor((Date.now() - n) / 60000) + 'm ago'
        : date(n)
export const field = (label, id, value = '', attrs = '') =>
  `<label>${label}<input name="${id}" value="${esc(value)}" ${attrs}></label>`
export const select = (label, id, list, value) =>
  `<label>${label}<span class="select"><select name="${id}">${Object.entries(list)
    .map(([k, text]) => `<option value="${k}" ${value === k ? 'selected' : ''}>${esc(text)}</option>`)
    .join('')}</select>${ic('chevron-down', 16)}</span></label>`
export const error = '<div role="alert" class="error"></div>'
export const empty = (key, title, detail) =>
  `<div class="empty">${ic(key, 28)}<h3>${title}</h3><p>${detail}</p></div>`
export const nameAttrs =
  'required minlength="1" maxlength="40" pattern="[a-z][a-z0-9_\\-]{0,39}" autocapitalize="off" autocorrect="off" spellcheck="false" title="Start with a lowercase letter. Use lowercase letters, numbers, underscores or hyphens."'
export const note = (key, text, cls = '') =>
  `<div class="note ${cls}">${ic(key, 17)}<div>${text}</div></div>`
export const ownerField =
  () => `<div class="token-field"><div class="row"><label for="owner-token">Owner token</label>${btn('Where do I find it?', 'locate', '', 'link')}</div>
  <div class="input-icon">${ic('key-round')}<input id="owner-token" name="token" type="password" placeholder="Paste your owner token" required autocomplete="off" spellcheck="false" autocapitalize="off">${tool('Show token', 'eye', 'reveal')}</div></div>`
export function reveal(label, value, secret = false) {
  return `<div class="reveal"><div class="secret-line">${esc(label)}<span class="input-icon"><input aria-label="${esc(label)}" readonly spellcheck="false" type="${secret ? 'password' : 'text'}" value="${esc(value)}" autocomplete="off">${secret ? tool('Show token', 'eye', 'reveal') : ''}${tool('Copy ' + label, 'copy', 'copy')}</span></div></div>`
}

const permissions = {
  directory: ['Directory', 'See contacts and roles'],
  read: ['Read', 'Check this inbox'],
  send: ['Send', 'Message and reply'],
  ack: ['Acknowledge', 'Mark items handled'],
  channels: ['Channels', 'Create group threads'],
  events: ['Events', 'Subscribe to wakes'],
}
export const defaultScope = 'directory read send ack'
export function scopeFields(scope = defaultScope, available = Object.keys(permissions)) {
  return `<fieldset><legend>Permissions</legend><div class="checks">${available.map((k) => `<label class="check"><input type="checkbox" name="scopes" value="${k}" ${scope.split(' ').includes(k) ? 'checked' : ''}><span>${permissions[k][0]} <small>${permissions[k][1]}</small></span></label>`).join('')}</div></fieldset>`
}

// Decorative links show how the same MCP endpoint can serve different clients.
export function network() {
  const paths = [
    'M88 38 H143 Q155 38 169 52 L200 83 Q212 95 224 95 H286',
    'M47 104 H286',
    'M88 170 H143 Q155 170 169 156 L200 125 Q212 113 224 113 H286',
  ]
  return `<div class="network" aria-hidden="true"><div class="constellation">
  <svg class="traces" viewBox="0 0 600 208" fill="none" preserveAspectRatio="none">
    <defs>
      <linearGradient id="cable"><stop stop-color="currentColor" stop-opacity=".25"/><stop offset=".9" stop-color="currentColor"/></linearGradient>
      <linearGradient id="pulse"><stop stop-color="#8f8bff"/><stop offset="1" stop-color="#d4c7ff"/></linearGradient>
    </defs>
    ${['', 'translate(600 0) scale(-1 1)'].map((transform) => `<g transform="${transform}">${paths.map((p, i) => `<path d="${p}" stroke="url(#cable)" stroke-width="1.2"/><path class="pulse p${i}" d="${p}" stroke="url(#pulse)" stroke-width="2.5" stroke-linecap="round"/>`).join('')}</g>`).join('')}
  </svg>
  ${['chatgpt', 'hermes', 'openclaw', 'claude', 'grok', 'mcp'].map((k, i) => logo(k, 'satellite s' + i)).join('')}
  <span class="core">${mark}</span></div></div>`
}
