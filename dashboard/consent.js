import {
  $,
  esc,
  btn,
  ic,
  logo,
  mark,
  field,
  nameAttrs,
  ownerField,
  scopeFields,
  select,
  error,
  wakes,
  platformNames,
  receiverFields,
} from './ui.js'
import { platforms, oauthDefaults, dotsCallbackHost } from './presets.js'

const actions = {
  directory: 'See contacts',
  read: 'read its inbox',
  send: 'send and reply',
  ack: 'acknowledge messages',
  events: 'subscribe to wakes',
  channels: 'create channels',
}

const hookLabel = {
  grok: 'Use a Grok Bot routine',
  hermes: 'Use a Hermes webhook',
  openclaw: 'Use an OpenClaw hook',
}
const listFormat = new Intl.ListFormat('en')

export function showConsent(root, info, approve) {
  const local = info.redirect.startsWith('http:')
  root.innerHTML = `<div class="connect-brand" aria-hidden="true">
    <div id="bot-mark"></div>${ic('link-2', 20)}${mark}</div>
    <h1 id="connect-title"></h1>
    <p id="connect-intro"></p>
    <div class="client-origin">
      <div>${ic('shield-check', 16)}<bdi>${esc(info.label)}</bdi><small>${info.dynamic ? 'Unverified client' : 'Registered client'}</small></div>
      <code dir="ltr">${esc(info.redirect)}</code>
      <small>${local ? 'Your browser will return the code to a local app on this device. Continue only if you started this sign-in.' : 'Check the return address. Only approve a sign-in you started.'}</small>
    </div>
    <form id="consent" method="post" autocomplete="off">
      <div id="identity-choice" hidden></div>
      <div class="grant-summary">
        <div>${ic('route', 17)}<span id="access-text"></span></div>
        <div>${ic('inbox', 17)}<span id="wake-text"></span></div>
      </div>
      <details id="customize"><summary>Customize connection</summary>
        <div class="grant-fields">
          <fieldset id="new-profile">
            ${select('Agent preset', 'platform', platformNames, info.platform)}
            ${field('Network name', 'agent', info.defaults.id, nameAttrs)}
            ${field('Ask this agent about <span>Optional</span>', 'ask_when', '', 'maxlength="600"')}
          </fieldset>
          <div id="grant-permissions"></div>
          <fieldset hidden id="direct-option">
            <label class="check"><input type="checkbox" name="hook"><span class="long" id="hook-label"></span></label>
            <div id="direct-fields"></div>
          </fieldset>
          <fieldset hidden id="events-option">
            ${field('Approved Events URL <span>Optional</span>', 'eventsUrl', '', 'type="url" autocomplete="off" spellcheck="false" placeholder="https://…"')}
          </fieldset>
          <label hidden class="check" id="link-option"><input type="checkbox" name="link" checked>Allow verified Dots callbacks on ${dotsCallbackHost}</label>
        </div>
      </details>
      ${ownerField()}${error}
      <footer>${btn('Cancel', 'cancel', '', 'plain')}<button class="primary" type="submit">Connect${ic('arrow-right', 16)}</button></footer>
    </form>`

  const form = $('#consent')
  const { platform, agent, ask_when, token, link, hook, eventsUrl } = form.elements
  const submit = form.querySelector('[type=submit]')
  const alert = form.querySelector('.error')
  let choices = null
  let previous = agent.value
  let existing
  let busy = false
  let editedScopes = false
  const selected = () => new FormData(form).getAll('scopes')
  function describe() {
    const keys = selected()
    const app = existing?.platform || platform.value
    const events = keys.includes('events') && (!existing || existing.wake === 'events')
    const direct = !existing && !!hookLabel[app] && !events && keys.includes('read')
    $('#direct-option').hidden = $('#direct-option').disabled = !direct
    $('#events-option').hidden = $('#events-option').disabled = !events || !!existing
    if (!existing && !direct && hook.checked) {
      hook.checked = false
      hook.onchange()
    }
    const eventsScope = form.querySelector('[name=scopes][value=events]')
    if (eventsScope) eventsScope.disabled = direct && hook.checked
    const canLink =
      events &&
      app === 'chatgpt' &&
      info.canLinkEvents &&
      (existing ? existing.canLinkEvents : !eventsUrl.value.trim())
    $('#link-option').hidden = !canLink
    $('#connect-intro').innerHTML = existing
      ? `Use <strong>${esc(existing.id)}</strong> with its current inbox, contacts and settings.`
      : `Join your network as <strong>${esc(agent.value || 'a new agent')}</strong> with access to all contacts that allow it.`
    const summary = listFormat.format(keys.map((k) => actions[k]))
    $('#access-text').textContent = summary
      ? summary[0].toUpperCase() + summary.slice(1) + '.'
      : 'Select at least one permission.'
    let wake = 'Check the inbox on request or on a schedule. No webhook required.'
    if (hook.checked)
      wake =
        'Use your dedicated webhook for wake notifications. Only message IDs and routing information are sent.'
    if (events) {
      if (!existing && eventsUrl.value.trim())
        wake = 'Allow subscriptions at the exact HTTPS address you entered.'
      else if (canLink && link.checked)
        wake = 'Verify each Dots subscription with OpenAI. Wake notifications carry IDs only.'
      else wake = 'Use the inbox now. Approve the Events URL here or in Holobus before subscribing.'
    }
    if (existing && !(canLink && link.checked)) {
      wake = 'Keep the existing wake method (' + wakes[existing.wake] + ').'
      if (existing.wake === 'events' && !events) wake += ' This grant cannot subscribe.'
    }
    $('#wake-text').textContent = wake
  }
  function profile() {
    const app = existing?.platform || platform.value
    const bot = platforms[app]
    $('#bot-mark').innerHTML = logo(app, 'big')
    $('#connect-title').textContent =
      (existing ? 'Reconnect ' : 'Connect ') + (app === 'mcp' ? 'an agent' : bot.name)
    $('#new-profile').hidden = $('#new-profile').disabled = !!existing
    $('#hook-label').textContent = hookLabel[app] || ''
    if (!existing) {
      const suggested = oauthDefaults(app, info.available).id
      if (!agent.value || agent.value === previous) agent.value = suggested
      previous = suggested
      ask_when.placeholder = bot.example
    }
    const eventCapable = existing ? existing.wake === 'events' : !['grok', 'claude'].includes(app)
    const available = info.available.filter((k) => k !== 'events' || eventCapable)
    const defaults = oauthDefaults(existing?.wake === 'events' ? 'chatgpt' : app, available)
    const scope = editedScopes
      ? selected()
          .filter((s) => available.includes(s))
          .join(' ')
      : defaults.scope
    $('#grant-permissions').innerHTML = scopeFields(scope, available)
    if (!scope || (!choices && app === 'mcp')) $('#customize').open = true
    submit.innerHTML =
      (existing ? 'Reconnect' : choices ? 'Create and connect' : 'Connect') + ic('arrow-right', 16)
    describe()
  }
  function choose(result) {
    choices = result.choices
    const enabled = choices.filter((a) => a.enabled)
    const options = Object.fromEntries(
      enabled.map((a) => [a.id, a.id + ' · ' + platforms[a.platform].name]),
    )
    options['+'] = 'Create a separate agent'
    const box = $('#identity-choice')
    box.innerHTML = `<p>${enabled.length ? 'An agent already matches this connection. Choose an inbox to use or create a separate agent.' : 'The matching agent is disabled. You can create a separate agent with a different name.'}</p>
      ${select('Connect as', 'identity', options, enabled[0]?.id || '+')}`
    box.hidden = false
    form.querySelector('.token-field').hidden = true
    const pick = form.elements.identity
    agent.value = result.next
    pick.onchange = () => {
      existing = enabled.find((a) => a.id === pick.value)
      $('#customize').open = !existing
      profile()
    }
    pick.onchange()
    pick.focus()
  }
  // Keep a draft for a separate instance while choosing an inbox. Never
  // transfer a receiver or secret to a different preset.
  platform.onchange = () => {
    hook.checked = false
    eventsUrl.value = ''
    $('#direct-fields').replaceChildren()
    profile()
  }
  agent.oninput = eventsUrl.oninput = describe
  hook.onchange = () => {
    $('#direct-fields').innerHTML = hook.checked
      ? receiverFields(platform.value, { format: 'routine' }, true)
      : ''
  }
  form.addEventListener('change', (e) => {
    if (e.target.name === 'scopes') editedScopes = true
    describe()
  })
  form.addEventListener(
    'invalid',
    (e) => {
      if ($('#customize').contains(e.target)) $('#customize').open = true
    },
    true,
  )
  window.addEventListener(
    'pagehide',
    () => {
      token.value = ''
      if (form.elements.secret) form.elements.secret.value = ''
      form.querySelector('.token-field').hidden = false
    },
    { once: true },
  )
  profile()
  form.onsubmit = async (event) => {
    event.preventDefault()
    event.stopPropagation()
    if (busy) return
    const scope = selected().join(' ')
    if (!scope) {
      $('#customize').open = true
      alert.textContent = 'Choose at least one permission.'
      return
    }
    busy = submit.disabled = true
    alert.textContent = ''
    try {
      const body = existing
        ? { agent: existing.id, scope, linkEvents: !$('#link-option').hidden && link.checked }
        : {
            enroll: {
              id: agent.value,
              platform: platform.value,
              ask_when: ask_when.value.trim(),
              separate: !!choices,
              linkEvents: !$('#link-option').hidden && link.checked,
              hook: hook.checked
                ? { url: form.elements.url.value.trim(), secret: form.elements.secret.value.trim() }
                : undefined,
              eventsUrl: (!$('#events-option').hidden && eventsUrl.value.trim()) || undefined,
            },
            scope,
          }
      const result = await approve(body, token.value.trim())
      if (result.choices) return choose(result)
      token.value = ''
      location.replace(result.location)
    } catch (err) {
      alert.textContent = err.message
      form.querySelector('.token-field').hidden = false
      if (!/owner token/i.test(err.message)) $('#customize').open = true
    } finally {
      busy = submit.disabled = false
    }
  }
}
