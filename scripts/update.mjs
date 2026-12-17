import { execFileSync } from 'node:child_process'

// Deploy to Cloudflare creates an independent repository. Apply the upstream
// version delta to its index so no shared history or configured remote is needed.
const upstream = 'https://github.com/maxjb-xyz/holobus.git'
const managed = [
  'worker',
  'dashboard',
  'cli',
  'scripts',
  'tests',
  'docs',
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'README.md',
  'LICENSE',
]

export function stageUpdate({ cwd = process.cwd(), source = upstream, check = false } = {}) {
  const git = (args, input) =>
    execFileSync('git', args, {
      cwd,
      input,
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 32 * 1024 * 1024,
    })
  const read = (...args) => git(args).toString().trim()
  const manifest = (ref) => JSON.parse(read('show', ref + ':package.json'))

  if (
    read('rev-parse', '--show-prefix') ||
    !read('ls-files', 'worker/index.ts') ||
    !read('ls-files', 'dashboard/app.js')
  )
    throw Error('Run this in the root of your Cloudflare-created Holobus repository.')
  if (read('status', '--porcelain'))
    throw Error('Commit or stash local changes, including untracked files, before updating.')

  const current = manifest('HEAD').version
  git(['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', source, 'main'])
  const target = read('rev-parse', 'FETCH_HEAD^{commit}')
  const latest = manifest(target)
  if (latest.name !== 'holobus' || !/^\d+\.\d+\.\d+$/.test(latest.version))
    throw Error('Unrecognized upstream release.')
  if (current === latest.version) return `Already on Holobus ${current}.`

  // Find the release in upstream history, never in the owner's unrelated history.
  const history = read('log', '--first-parent', '--format=%H', target, '--', 'package.json')
  const base = history.split('\n').find((ref) => manifest(ref).version === current)
  if (!base) throw Error(`Could not identify Holobus ${current}. Review the update manually.`)
  const delta = [base, target, '--']
  if (
    read('diff', '--name-only', ...delta, 'wrangler.*', '.dev.vars.example', '.env.example') ||
    read('diff', '--name-only', '--no-renames', '--diff-filter=a', ...delta, 'worker/migrations')
  )
    throw Error('This update changes deployment settings or existing migrations. Review it manually.')

  const patch = git([
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    '--binary',
    '--full-index',
    ...delta,
    ...managed,
  ])
  const summary =
    `Holobus ${current} → ${latest.version} (${target.slice(0, 12)})\n` +
    read('diff', '--stat', ...delta, ...managed)
  const apply = ['apply', '--index', '--whitespace=nowarn']
  try {
    git([...apply, '--check'], patch)
  } catch (error) {
    throw Error(
      `The update conflicts with this copy. No changes staged.\n${error.stderr.toString().trim()}`,
    )
  }
  if (check) return summary + '\nReady to apply with npm run update:holobus.'
  git(apply, patch)
  return (
    summary +
    '\nStaged locally. Review with git diff --cached, then commit and push to your Cloudflare production branch.'
  )
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2)
    if (args.some((arg) => arg !== '--check')) throw Error('Use npm run update:holobus [-- --check]')
    console.log(stageUpdate({ check: args.includes('--check') }))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
