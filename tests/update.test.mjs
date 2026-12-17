import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { resolve, join, dirname } from 'node:path'
import { stageUpdate } from '../scripts/update.mjs'

function fixture() {
  mkdirSync('dist', { recursive: true })
  const root = mkdtempSync(resolve('dist', 'updates-'))
  const source = join(root, 'source')
  const cwd = join(root, 'copy')
  const git = (dir, ...args) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim()
  const put = (dir, name, text) => {
    const path = join(dir, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
  const read = (name) => readFileSync(join(cwd, name), 'utf8')
  const commit = (dir, message) => {
    git(dir, 'add', '-A')
    git(
      dir,
      '-c',
      'user.name=Holobus Tests',
      '-c',
      'user.email=tests@example.org',
      '-c',
      'commit.gpgSign=false',
      'commit',
      '-qm',
      message,
    )
  }
  const release = (dir, version) =>
    put(dir, 'package.json', JSON.stringify({ name: 'holobus', version }) + '\n')
  for (const dir of [source, cwd]) {
    mkdirSync(dir)
    git(dir, 'init', '-q', '-b', 'main')
    release(dir, '0.3.0')
    put(dir, '.gitignore', '.dev.vars\n.holobus/\n')
    put(dir, 'worker/index.ts', 'first release\n')
    put(dir, 'dashboard/app.js', 'export const app=true\n')
    put(dir, 'worker/migrations/0001.sql', 'original schema\n')
    put(
      dir,
      'wrangler.toml',
      dir === source ? 'name = "holobus"\n' : 'name = "personal"\ndatabase_id = "my-database"\n',
    )
    commit(dir, dir === source ? 'release' : 'independent Cloudflare copy')
  }
  put(cwd, '.dev.vars', 'ADMIN_TOKEN=private\n')
  put(cwd, '.holobus/secrets.json', 'private')
  put(cwd, 'personal.txt', 'owner notes')
  commit(cwd, 'customization')
  release(source, '0.4.0')
  put(source, 'worker/index.ts', 'second release\n')
  put(source, 'worker/migrations/0002.sql', 'new migration\n')
  put(source, 'dashboard/app.js', 'export const app=false\n')
  put(source, 'docs/dashboard.png', Buffer.from([0, 255, 16]))
  commit(source, 'next release')
  return {
    source,
    cwd,
    git,
    put,
    commit,
    read,
    release,
    update: (check) => stageUpdate({ cwd, source, check }),
  }
}

test('update previews then stages a version delta in an independent copy, preserving owner data', () => {
  const { cwd, update, read, git, commit } = fixture()
  const prior = git(cwd, 'rev-parse', 'HEAD')
  assert.match(update(true), /0\.3\.0 → 0\.4\.0/)
  assert.equal(git(cwd, 'status', '--porcelain'), '')
  assert.match(update(false), /Staged locally/)
  assert.equal(git(cwd, 'rev-parse', 'HEAD'), prior)
  assert.equal(git(cwd, 'remote'), '')
  assert.equal(git(cwd, 'diff', '--name-only'), '')
  assert.deepEqual(git(cwd, 'diff', '--cached', '--name-only').split('\n'), [
    'dashboard/app.js',
    'docs/dashboard.png',
    'package.json',
    'worker/index.ts',
    'worker/migrations/0002.sql',
  ])
  assert.equal(read('wrangler.toml'), 'name = "personal"\ndatabase_id = "my-database"\n')
  assert.equal(read('.dev.vars'), 'ADMIN_TOKEN=private\n')
  assert.equal(read('.holobus/secrets.json'), 'private')
  assert.equal(read('personal.txt'), 'owner notes')
  assert.deepEqual(readFileSync(join(cwd, 'docs/dashboard.png')), Buffer.from([0, 255, 16]))
  commit(cwd, 'accept update')
  assert.equal(update(false), 'Already on Holobus 0.4.0.')
})

test('updater refuses uncommitted changes, conflicts, and changes to deployment settings', () => {
  const { cwd, source, git, update, put, read, commit } = fixture()
  put(cwd, 'worker/index.ts', 'local edits\n')
  assert.throws(() => update(false), /Commit or stash/)
  commit(cwd, 'owner edits')
  assert.throws(() => update(false), /conflicts/)
  assert.equal(git(cwd, 'status', '--porcelain'), '')
  assert.equal(read('worker/index.ts'), 'local edits\n')
  put(source, 'wrangler.toml', 'new binding\n')
  commit(source, 'require extra resource')
  assert.throws(() => update(false), /deployment settings/)
  assert.equal(git(cwd, 'status', '--porcelain'), '')
})

test('updater refuses rewritten migrations and unidentified versions', () => {
  const { cwd, source, git, release, update, put, commit } = fixture()
  put(source, 'worker/migrations/0001.sql', 'rewritten schema\n')
  commit(source, 'unsafe schema')
  assert.throws(() => update(false), /existing migrations/)
  release(cwd, '0.1.5')
  commit(cwd, 'unknown version')
  assert.throws(() => update(false), /Could not identify/)
  assert.equal(git(cwd, 'status', '--porcelain'), '')
})
