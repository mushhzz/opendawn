#!/usr/bin/env node
// Keep the default diagnostic read-only. It must run even before npm ci.
import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const usage = `Usage: npm run doctor -- [options]

The default checks only local files. No inference, downloads or repairs run.
  --models         Query the two configured loopback model catalogs.
  --require-local  Also fail if neither catalog has a local chat model.
  --accounts       Ask Claude Code and Codex for sign-in status using temporary working folders.
  --all            Include --models and --accounts.
  --dev            Check development tools instead of requiring a production build.
  --json           Emit a machine-readable report.
  --help           Show this text.

Use npm run --silent doctor -- --json for a clean JSON stream.`
const flags = new Set(process.argv.slice(2))
const allowed = new Set(['--models', '--accounts', '--all', '--dev', '--json', '--require-local', '--help', '-h'])
if (flags.has('--help') || flags.has('-h')) {
  console.log(usage)
  process.exit(0)
}
if ([...flags].some((option) => !allowed.has(option))) {
  console.error('Unknown option.\n' + usage)
  process.exit(2)
}
const includeModels = flags.has('--models') || flags.has('--all') || flags.has('--require-local')
const includeAccounts = flags.has('--accounts') || flags.has('--all')
const development = flags.has('--dev')
const require = createRequire(import.meta.url)
const root = fileURLToPath(new URL('..', import.meta.url))
process.chdir(root)

const rows = []
const report = (id, status, detail) => rows.push({ id, status, detail })
function metadata(path) {
  try {
    if (statSync(path).size > 2_000_000) return
    return JSON.parse(readFileSync(path, 'utf-8'))
  } catch {
    return
  }
}
function size(path) {
  try {
    const info = statSync(path)
    return info.isFile() ? info.size : 0
  } catch {
    return 0
  }
}
function executable(path) {
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}
function onPath(name) {
  const file = process.platform === 'win32' ? name + '.exe' : name
  return (process.env.PATH || '').split(delimiter).some((folder) => folder && executable(join(folder, file)))
}
function atLeast(current, minimum) {
  const digits = current.split('.').map(Number)
  for (const [i, m] of minimum.split('.').map(Number).entries()) {
    if (digits[i] !== m) return digits[i] > m
  }
  return true
}
const pkg = metadata('package.json')
const lock = metadata('package-lock.json')
const minimum = pkg?.engines?.node?.match(/^>=(\d+\.\d+\.\d+)/)?.[1] || '24.12.0'
const supported = atLeast(process.versions.node, minimum)
report(
  'Node',
  supported ? 'ok' : 'fail',
  process.version +
    ' on ' +
    process.platform +
    '/' +
    process.arch +
    (supported ? '' : '. Install Node ' + minimum + ' or newer.'),
)
if (supported) {
  if (existsSync('.env')) {
    try {
      process.loadEnvFile('.env')
    } catch {
      report('Configuration', 'warn', 'The local .env file could not be loaded. Check its permissions.')
    }
  }
  try {
    const { DatabaseSync } = await import('node:sqlite')
    if (!DatabaseSync) throw new Error()
    report('SQLite', 'ok', 'Built-in SQLite is available.')
  } catch {
    report('SQLite', 'fail', 'Use a Node build with node:sqlite support.')
  }
}

function dependencies(name, versions, required) {
  if (!versions) {
    report(name, 'fail', 'Cannot read package.json. Restore the project manifest.')
    return
  }
  const missing = [],
    different = []
  for (const id of Object.keys(versions)) {
    const installed = metadata(join('node_modules', id, 'package.json'))?.version
    const expected = lock?.packages?.['node_modules/' + id]?.version
    if (!installed) missing.push(id)
    else if (expected && installed !== expected) different.push(id)
  }
  const reasons = []
  if (missing.length) reasons.push('Missing ' + missing.join(', ') + '.')
  if (different.length) reasons.push('Versions differ from the lockfile for ' + different.join(', ') + '.')
  if (reasons.length)
    report(
      name,
      missing.length && required ? 'fail' : 'warn',
      reasons.join(' ') + ' Run npm ci to restore locked packages.',
    )
  else report(name, 'ok', Object.keys(versions).length + ' direct packages installed.')
}
dependencies('Runtime packages', pkg?.dependencies, true)
dependencies('Build tools', pkg?.devDependencies, development)

function buildReady() {
  const folder = join(root, 'dist', 'client')
  try {
    const html = readFileSync(join(folder, 'index.html'), 'utf8')
    const assets = [...html.matchAll(/(?:src|href)=["']\/?(assets\/[\w.-]+)["']/g)].map((m) => m[1])
    return assets.some((name) => name.endsWith('.js')) && assets.every((name) => size(join(folder, name)) > 0)
  } catch {
    return false
  }
}
if (buildReady()) report('Production client', 'ok', 'The HTML entry and its bundled assets are present.')
else
  report(
    'Production client',
    development ? 'info' : 'fail',
    'Production assets are missing or incomplete. Run npm run build before npm start.',
  )

function browserReady() {
  try {
    const core = dirname(require.resolve('playwright-core/package.json'))
    const shell = metadata(join(core, 'browsers.json')).browsers.find((b) => b.name === 'chromium-headless-shell')
    if (!shell || !/^\d+$/.test(shell.revision)) return false
    const override = process.env.PLAYWRIGHT_BROWSERS_PATH
    const system =
      process.platform === 'darwin'
        ? join(homedir(), 'Library', 'Caches')
        : process.platform === 'win32'
          ? process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
          : process.env.XDG_CACHE_HOME || join(homedir(), '.cache')
    const cache =
      override === '0'
        ? join(core, '.local-browsers')
        : override
          ? resolve(override)
          : join(system, 'ms-playwright')
    const folder = join(cache, 'chromium_headless_shell-' + shell.revision)
    const directories = [
      folder,
      ...readdirSync(folder, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => join(folder, d.name)),
    ]
    return directories.some((dir) =>
      ['chrome-headless-shell', 'headless_shell'].some((exe) =>
        executable(join(dir, exe + (process.platform === 'win32' ? '.exe' : ''))),
      ),
    )
  } catch {
    return false
  }
}
if (process.getuid?.() === 0)
  report('Local browser', 'warn', 'Chromium needs a non-root account with sandbox support.')
else if (browserReady())
  report('Local browser', 'ok', 'The matching Playwright Chromium headless shell is installed.')
else
  report(
    'Local browser',
    'warn',
    'Install the matching browser with npx playwright install --only-shell chromium.',
  )

// Only inspect the default manifest and its declared layer sizes. Never read
// the weight contents, hash gigabytes or traverse other models on this machine.
function cachedWeights(model) {
  const match = /^([\w.-]+):([\w.-]+)$/.exec(model)
  if (!match) return
  const cache = process.env.OLLAMA_MODELS || join(homedir(), '.ollama', 'models')
  const manifest = metadata(join(cache, 'manifests', 'registry.ollama.ai', 'library', match[1], match[2]))
  if (!manifest) return
  // Ollama stores GGUF weights in a model layer and safetensors weights in
  // individual tensor layers. Check the size of every referenced blob in both.
  if (
    !Array.isArray(manifest.layers) ||
    !manifest.layers.some(
      (l) =>
        l?.mediaType === 'application/vnd.ollama.image.model' ||
        l?.mediaType === 'application/vnd.ollama.image.tensor',
    )
  )
    return 0
  let bytes = 0
  for (const part of [manifest.config, ...manifest.layers]) {
    if (!/^sha256:[0-9a-f]{64}$/.test(part?.digest) || !Number.isSafeInteger(part?.size) || part.size < 1) return 0
    if (size(join(cache, 'blobs', part.digest.replace(':', '-'))) !== part.size) return 0
    bytes += part.size
  }
  return bytes
}

let preferred
if (supported) {
  try {
    const { DEFAULT_MODEL } = await import('../shared/providers.ts')
    preferred = DEFAULT_MODEL.model
    const bytes = cachedWeights(preferred)
    if (bytes)
      report(
        'Default weights',
        'ok',
        preferred + ' · ' + (bytes / 1e9).toFixed(2) + ' GB. All local layer sizes match the manifest.',
      )
    else
      report(
        'Default weights',
        'warn',
        preferred +
          (bytes === 0 ? ' has missing or incomplete layers.' : ' was not found in the default Ollama cache.') +
          ' Check the running server with --models or run ollama pull ' +
          preferred +
          '.',
      )
  } catch {
    report(
      'Model configuration',
      'fail',
      'Could not load shared/providers.ts. Check the Node version and TypeScript support.',
    )
  }
  try {
    const { voiceReady } = await import('../server/voice.ts')
    if (voiceReady()) report('Offline voice', 'ok', 'Whisper base.en files are present.')
    else
      report(
        'Offline voice',
        'warn',
        'Whisper files are incomplete. Use npm run voice:setup to download the speech model.',
      )
  } catch {
    report('Offline voice', 'warn', 'Could not check the offline voice cache.')
  }
}
if (!onPath('ollama'))
  report('Ollama CLI', 'info', 'No Ollama executable on PATH. A running loopback service may still be available.')
else report('Ollama CLI', 'ok', 'Installed on PATH.')

if (includeModels && supported) {
  try {
    const { localStatus } = await import('../server/providers/local.ts')
    const statuses = await Promise.all([localStatus('ollama'), localStatus('openai')])
    for (const provider of statuses) {
      report(
        provider.name,
        provider.available ? 'ok' : 'info',
        provider.available ? provider.models.join(', ') : provider.detail,
      )
    }
    if (!statuses.some((p) => p.available)) {
      report(
        'Local inference',
        flags.has('--require-local') ? 'fail' : 'warn',
        'Start Ollama and install a local model, or load a model in an OpenAI-compatible server.',
      )
    } else if (!statuses[0].models.includes(preferred)) {
      report(
        'Default model',
        'warn',
        'The default Ollama model is missing from the catalog. Choose an installed model in Settings → Models.',
      )
    }
  } catch {
    report('Local inference', 'fail', 'Could not check the local catalogs. Check provider configuration.')
  }
} else if (!includeModels) report('Local catalogs', 'skip', 'Use --models to check the loopback model lists.')

if (process.env.OPENDAWN_LOCAL_ONLY === '1')
  report('Online providers', 'skip', 'Disabled by OPENDAWN_LOCAL_ONLY. No account checks ran.')
else if (includeAccounts && supported) {
  try {
    const { cliStatus } = await import('../server/providers/cli.ts')
    for (const provider of await Promise.all([cliStatus('claude', false), cliStatus('codex', false)])) {
      report(provider.name, provider.available ? 'ok' : 'info', provider.detail)
    }
  } catch {
    report('Online providers', 'warn', 'Could not check CLI sign-in status.')
  }
} else if (!includeAccounts)
  report('Online providers', 'skip', 'Use --accounts to check optional CLI sign-in status.')

const ok = !rows.some((row) => row.status === 'fail')
if (flags.has('--json')) console.log(JSON.stringify({ ok, checks: rows }, null, 2))
else {
  console.log('OpenDawn · ' + (development ? 'development' : 'production') + ' checks\n')
  for (const check of rows)
    console.log(('[' + check.status.toUpperCase() + ']').padEnd(7), check.id.padEnd(20), check.detail)
  console.log(
    '\n' +
      (ok ? 'Required checks passed.' : 'Resolve the failed checks before starting OpenDawn.') +
      ' No inference ran.',
  )
}
if (!ok) process.exitCode = 1
