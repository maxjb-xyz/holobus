// Dots assigns a new destination on this host for each task.
export const dotsCallbackHost = 'connectors.api.openai.com'

// Shared by the setup form and the owner API, including CLI registrations.
// Persist the connector key separately from the agent name people recognize.
export const platforms = {
  chatgpt: {
    name: 'Dots',
    host: 'ChatGPT',
    preset: 'dots',
    logo: 'openai',
    auth: 'oauth',
    wake: 'events',
    example: 'Data analysis',
  },
  claude: {
    name: 'Duet',
    host: 'Claude',
    preset: 'duet',
    logo: 'claude',
    auth: 'oauth',
    wake: 'mailbox',
    example: 'Editing drafts',
  },
  grok: {
    name: 'Grok Bot',
    preset: 'grok-bot',
    logo: 'grokbot',
    auth: 'static',
    wake: 'grok',
    example: 'Latest news',
  },
  hermes: {
    name: 'Hermes Agent',
    preset: 'hermes',
    logo: 'hermesagent',
    auth: 'static',
    wake: 'hermes',
    example: 'Checking sources',
  },
  openclaw: {
    name: 'OpenClaw',
    preset: 'openclaw',
    logo: 'openclaw',
    auth: 'static',
    wake: 'openclaw',
    example: 'Local projects',
  },
  mcp: {
    name: 'Other MCP client',
    short: 'Other MCP',
    preset: 'mcp',
    logo: 'mcp',
    auth: 'static',
    wake: 'mailbox',
    example: 'Reviewing code',
  },
}

export function connectorFor(value) {
  return Object.keys(platforms).find((key) => key === value || platforms[key].preset === value)
}

export function tokenScopes(wake) {
  return 'directory read send ack' + (wake === 'events' ? ' events' : '')
}

export function wakeDefaults(platform, wake) {
  if (wake === 'events')
    return { profile: ['chatgpt', 'openclaw'].includes(platform) ? 'chatgpt' : 'sep' }
  if (wake === 'grok') return { format: 'routine' }
  if (wake === 'openclaw') return { header: 'Authorization' }
  return {}
}

export function recommended(platform) {
  const { auth, wake } = platforms[platform]
  return { auth, wake, scopes: tokenScopes(wake), config: wakeDefaults(platform, wake) }
}

// OAuth is initiated by the connector. It can join without a second setup
// form, a static credential or a public URL for a webhook.
export function oauthDefaults(platform, available) {
  const id = platform === 'mcp' ? 'agent' : platforms[platform].preset
  const wake = platform === 'chatgpt' && available.includes('events') ? 'events' : 'mailbox'
  const selected = tokenScopes(wake)
    .split(' ')
    .filter((key) => available.includes(key))
  return { id, wake, scope: selected.join(' ') }
}
