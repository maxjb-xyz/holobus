import { chromium } from 'playwright-core'
import { existsSync, mkdirSync } from 'node:fs'
import { boot, admin } from './runtime.mjs'
import assert from 'node:assert/strict'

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
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } })
  page.on('pageerror', (err) => errors.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  page.setDefaultTimeout(5000)
  mkdirSync('dist', { recursive: true })
  const shot = (name) => page.screenshot({ path: 'dist/' + name + '.png', fullPage: true })
  const click = (name, root = page) => root.getByRole('button', { name, exact: true }).first().click()
  const box = page.locator('dialog')
  const fill = (name, value) => page.locator('[name="' + name + '"]').fill(value)
  const origin = (await bus.mf.ready).origin
  await page.goto(origin)
  await page.locator('#login').waitFor()
  await shot('login')
  await fill('token', admin)
  await click('Unlock console')
  await page.getByText('Live updates').waitFor()
  await shot('new')
  await click('Connect agent')
  await fill('id', 'writer')
  await fill('role', 'Technical writer')
  await fill('ask_when', 'A draft needs polishing.')
  await click('Create connection')
  await box.getByText('Bearer token', { exact: true }).waitFor()
  const writer = await box.locator('pre').first().textContent()
  assert.match(writer, /^hb_/)
  await click('Close', box)
  await click('Connect agent')
  await fill('id', 'analyst')
  await fill('role', 'Research analyst')
  await fill('ask_when', 'A claim needs a source.')
  await page.selectOption('[name=auth]', 'oauth')
  await click('Create connection')
  await box.getByText('Agent brief').waitFor()
  await click('Close', box)
  await click('Routes')
  await page.getByRole('button', { name: 'Edit routes' }).first().click()
  await box.locator('input[name=to]').check()
  await fill('handoff-analyst', 'A claim needs a source and a quote.')
  await box.locator('[name=review-analyst]').check()
  await click('Save routes', box)
  await box.waitFor({ state: 'hidden' })
  await click('Agents')
  await click('Setup')
  assert.match(await box.innerText(), /A claim needs a source and a quote/)
  await click('Close', box)
  await click('Overview')
  const peer = (await bus.tool(writer, 'list_agents')).agents.find((a) => a.id === 'analyst')
  assert.equal(peer.handoff, 'A claim needs a source and a quote.')
  assert.equal(peer.review, 1)
  const message = await bus.tool(writer, 'send_message', {
    to: 'analyst',
    body: '<img src=x onerror=alert(1)>',
  })
  assert.equal(message.needs_human, true)
  await page.getByText('1 thread waiting for your decision').waitFor()
  await shot('overview')
  await page.setViewportSize({ width: 390, height: 844 })
  await shot('mobile')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
  await click('Review', page.locator('.banner'))
  await click('Open')
  await box.getByText('<img src=x onerror=alert(1)>').waitFor()
  assert.equal(await box.locator('img').count(), 0)
  page.on('dialog', (d) => d.accept())
  await click('Resume & wake', box)
  await page.getByText('All caught up').waitFor()
  assert.equal((await bus.api('state')).threads.find((t) => t.id === message.thread_id).needs_human, 0)
  await click('Lock console')
  await page.locator('#login').waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'Browser passed: onboarding, credential, brief, ACL, live review, narrow viewport, safe content, resume and lock',
  )
} catch (e) {
  console.error(errors)
  const page = browser?.contexts()[0]?.pages()[0]
  if (page)
    console.error(
      (await page.locator('body').innerText())
        .replaceAll(admin, '[redacted]')
        .replace(/hb_[\w-]+/g, '[token]')
        .slice(-1200),
    )
  throw e
} finally {
  await browser?.close()
  await bus.close()
}
