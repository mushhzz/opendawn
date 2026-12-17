#!/usr/bin/env node
// A private Linux user service. Only --prepare writes anything. Only --status
// queries the user manager and the loopback API. Never load the checkout .env,
// run an installer, start a service, change login settings or open a listener.
import { spawnSync } from 'node:child_process'
import { lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { request } from 'node:http'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { check, parse, root, SetupError, unit, writeUnit } from './unit.mjs'

const usage = `Usage: node scripts/linux/host.mjs [--check | --prepare | --status] [--port N] [--phone-port N] [--json]

  --check       Default. Inspect checkout, permissions, worker lock and Linux listeners.
  --prepare     After checks, exclusively create opendawn.service for this Linux user.
                Review the file before enabling it. Existing files are never replaced.
  --status      Check systemd, login lingering, scheduler and selected local Ollama catalog.
  --port N      Desktop loopback port (4419 by default).
  --phone-port N  Optional phone gateway port (4429 by default). Does not enable it.
  --json        Emit just the report. Never includes private paths, identifiers or account details.

Run from the target checkout. See docs/linux.md for activation, SSH and rollback.`

function options(args) {
  const modes = ['--check', '--prepare', '--status', '--preflight']
  let action
  const ports = []
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (arg === '--port' || arg === '--phone-port') {
      ports.push(arg, args[++index])
    } else if (modes.includes(arg) && !action) action = arg
    else if (arg !== '--json' || args.indexOf(arg) !== index)
      throw new SetupError('Choose one action and use each option only once. See --help.')
  }
  const mode = action || '--check'
  if (mode === '--preflight') {
    if (ports.length) throw new SetupError('The service preflight reads its ports from the unit.')
    ports.push(
      '--port',
      process.env.OPENDAWN_PORT || '',
      '--phone-port',
      process.env.OPENDAWN_COMPANION_PORT || '',
    )
  }
  return { ...parse(ports), mode }
}

function directory(value) {
  if (!value || !isAbsolute(value) || /[:\\\p{Cc}\p{Cf}]/u.test(value))
    throw new SetupError('Use absolute, local HOME and XDG directories without colons or control characters.')
  return resolve(value)
}
const stat = (path) => lstatSync(path, { throwIfNoEntry: false })
const owner = (info) => info.uid === process.getuid?.()
const privateFile = (info) =>
  info.isFile() && owner(info) && info.nlink === 1 && Boolean(info.mode & 0o400) && !(info.mode & 0o077)

function checkPaths(config, state) {
  for (const dir of [config, join(config, 'systemd'), join(config, 'systemd/user'), state]) {
    let base = dir
    while (!stat(base)) base = dirname(base)
    const info = stat(base)
    if (!info.isDirectory() || !owner(info) || info.mode & 0o022 || realpathSync(base) !== base)
      throw new SetupError('Use private, user-owned XDG directories without links or shared write access.')
  }
}

async function checkProfile(profile, status) {
  const { DatabaseSync } = await import('node:sqlite').catch(() => {
    throw new SetupError('Use a current Node release with built-in SQLite support.')
  })
  const info = stat(profile)
  if (!info) {
    if (status)
      throw new SetupError('The user service profile is missing. Check the manager’s XDG state directory.')
    return 'A separate profile will be created at service start.'
  }
  if (!info.isDirectory() || !owner(info) || (info.mode & 0o777) !== 0o700)
    throw new SetupError('Use a private user-owned state directory with mode 0700. Do not use a symlink.')
  const database = join(profile, 'opendawn.sqlite')
  const guard = join(profile, '.worker.sqlite')
  for (const file of [database, database + '-wal', database + '-shm', guard]) {
    const entry = stat(file)
    if (entry && !privateFile(entry))
      throw new SetupError(
        'Check workspace file ownership, permissions and links. Keep files private to this user.',
      )
  }
  let held = false
  if (stat(guard)) {
    // Probe only the empty guard. Never open the workspace database, create
    // the lock, take an exclusive lock or remove a possibly active lock file.
    let db
    try {
      db = new DatabaseSync(guard, { readOnly: true })
      db.prepare('SELECT count(*) FROM sqlite_schema').get()
    } catch (error) {
      if (error?.errcode !== 5)
        throw new SetupError('Could not verify the worker guard. Check the private profile before starting.')
      held = true
    } finally {
      db?.close()
    }
  }
  if (held && !status)
    throw new SetupError('A writer holds this profile. Use --status or stop that writer before proceeding.')
  if (status) {
    if (!held || !stat(database))
      throw new SetupError('No active writer found for this profile. Check the service and XDG state directory.')
    return 'A writer holds the private workspace guard.'
  }
  if (stat(database)) return 'Existing private workspace. Keep one writer and one set of schedules.'
  return 'A new workspace will start in the private profile.'
}

// Reading the kernel's socket tables never reserves a port. The app still
// binds 127.0.0.1 itself and refuses a collision at startup.
function listeners() {
  const rows = []
  for (const file of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let data
    try {
      data = readFileSync(file, 'utf8')
    } catch (error) {
      if (file.endsWith('6') && error.code === 'ENOENT') continue
      return
    }
    for (const line of data.split('\n')) {
      const match = /^\s*\d+:\s+([0-9A-F]+):([0-9A-F]{4})\s+\S+\s+0A\s/i.exec(line)
      if (!match) continue
      rows.push({
        port: parseInt(match[2], 16),
        loopback: /^(?:0100007F|00000000000000000000000001000000|0000000000000000FFFF00000100007F)$/i.test(
          match[1],
        ),
      })
    }
  }
  return rows
}

function manager(executable, args) {
  // Do not honor alternate buses, remote hosts, pagers, shell aliases or
  // PATH overrides. Never read systemctl status, logs or Environment fields.
  const { status, stdout } = spawnSync('/usr/bin/' + executable, args, {
    env: {
      PATH: '/usr/bin:/bin',
      LC_ALL: 'C',
      HOME: process.env.HOME,
      XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
    },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 4000,
    maxBuffer: 8192,
  })
  if (status !== 0) return {}
  return Object.fromEntries(
    stdout
      .trim()
      .split('\n')
      .map((line) => line.split('=', 2)),
  )
}

function get(port, workspace) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        port,
        method: workspace ? 'GET' : 'HEAD',
        path: '/api/host' + (workspace ? '?model=1' : ''),
        headers: { 'X-OpenDawn': '1', ...(workspace && { 'X-OpenDawn-Workspace': workspace }) },
        agent: false,
        signal: AbortSignal.timeout(5000),
        maxHeaderSize: 8192,
      },
      (res) => {
        const id = res.headers['x-opendawn-workspace']
        if (
          res.statusCode !== (workspace ? 200 : 204) ||
          typeof id !== 'string' ||
          !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id) ||
          (workspace &&
            (workspace !== id || !/^application\/json(?:;|$)/i.test(res.headers['content-type'] || '')))
        ) {
          res.destroy()
          return reject(new Error())
        }
        let body = ''
        res.on('data', (chunk) => {
          body += chunk
          if (body.length > 4096) res.destroy(new Error())
        })
        res.on('error', reject)
        res.on('end', () => resolve(workspace ? body : id))
      },
    )
    req.on('error', reject)
    req.end()
  })
}

async function status(report, opts, canProbe) {
  const service = manager('systemctl', [
    '--user',
    'show',
    '--property=ActiveState,UnitFileState,NeedDaemonReload',
    'opendawn.service',
  ])
  const login = manager('loginctl', ['show-user', String(process.getuid()), '--property=Linger'])
  const active = service.ActiveState === 'active'
  report(
    'Service',
    active ? 'ok' : 'fail',
    active ? 'The user service is active.' : 'Check systemctl --user status opendawn.service.',
  )
  const enabled = service.UnitFileState === 'enabled' && service.NeedDaemonReload === 'no'
  report(
    'Startup',
    enabled ? 'ok' : 'fail',
    enabled ? 'Enabled for this user.' : 'Review the unit, reload the user manager and check enablement.',
  )
  const linger = login.Linger === 'yes'
  report(
    'Logout',
    linger ? 'ok' : 'fail',
    linger ? 'User lingering is enabled.' : 'Check loginctl lingering before relying on boot or logout startup.',
  )
  if (!active) return
  if (!canProbe) {
    report('Desktop', 'warn', 'Resolve the profile, port or unit mismatch before probing the desktop.')
    return
  }
  try {
    const workspace = await get(opts.port)
    const host = JSON.parse(await get(opts.port, workspace))
    if (
      host?.app !== 'opendawn' ||
      host.service !== true ||
      host.localOnly !== true ||
      host.phonePort !== opts.phone ||
      !Number.isSafeInteger(host.uptimeSeconds) ||
      host.uptimeSeconds < 0
    )
      throw new Error()
    report('Desktop', 'ok', 'The private service responded on loopback.')
    const live = host.scheduler === 'running'
    report(
      'Scheduler',
      live ? 'ok' : 'fail',
      live ? 'The worker completed a recent check.' : 'No recent scheduler tick. Inspect the user service.',
    )
    const background = host.background === true
    report(
      'Schedules',
      background ? 'ok' : 'fail',
      background ? 'Background work is enabled.' : 'Review Work in the background in Settings → Notifications.',
    )
    if (host.model === 'listed') report('Model', 'ok', 'Ollama lists the selected model. Test a reply in Models.')
    else if (host.model === 'manual')
      report('Model', 'warn', 'Test the local API in Models. This check skips API credentials.')
    else report('Model', 'fail', 'Check Ollama on the host and select an installed local model in Models.')
  } catch {
    report(
      'Desktop',
      'fail',
      'Could not confirm this private Linux service. Check the port, unit version and worker.',
    )
  }
}

async function main(args, report) {
  const opts = options(args)
  const preparing = opts.mode === '--prepare'
  const preflight = opts.mode === '--preflight'
  const running = opts.mode === '--status'
  const linux = process.platform === 'linux'
  if (!linux && opts.mode !== '--check') throw new SetupError('Run this action on the target Linux host.')
  if (process.getuid?.() === 0)
    throw new SetupError('Run OpenDawn as the private, non-root user who owns the workspace.')
  if (!linux) report('Platform', 'warn', 'Preview only. Check again on the target Linux host.')
  else if (
    !preflight &&
    !running &&
    (!stat('/run/systemd/system')?.isDirectory() || !stat('/usr/bin/systemctl') || !stat('/usr/bin/loginctl'))
  )
    report('Platform', 'warn', 'Confirm the systemd user manager and login tools are available before activation.')
  const home = directory(process.env.HOME)
  const config = directory(process.env.XDG_CONFIG_HOME || join(home, '.config'))
  const state = directory(process.env.XDG_STATE_HOME || join(home, '.local/state'))
  const profile = join(state, 'opendawn')
  const target = join(config, 'systemd/user/opendawn.service')
  const data = unit(opts)
  const inspect = async (name, test) => {
    try {
      const detail = await test()
      report(name, 'ok', detail)
      return true
    } catch (error) {
      report(name, 'fail', error instanceof SetupError ? error.message : 'Check local files and permissions.')
      return false
    }
  }
  const checkout = await inspect('Checkout', () => {
    check()
    if (stat(root).mode & 0o022)
      throw new SetupError('Remove shared write access to the checkout before deployment.')
    const env = stat(join(root, '.env'))
    if (env && !privateFile(env))
      throw new SetupError('Keep .env private to this user with mode 0600 and no links.')
    return 'Found Node, server, dependencies and production entry assets.'
  })
  const paths = await inspect('Directories', () => {
    checkPaths(config, state)
    if (
      preflight &&
      (process.env.STATE_DIRECTORY !== profile ||
        process.env.OPENDAWN_DATA_DIR !== profile ||
        process.env.OPENDAWN_LOCAL_ONLY !== '1' ||
        process.env.OPENDAWN_HOST_MODE !== 'linux-service' ||
        process.env.OPENDAWN_OLLAMA_URL !== 'http://127.0.0.1:11434' ||
        !stat(profile))
    )
      throw new SetupError('Check the service environment and the manager’s private state directory.')
    return 'The service uses a separate systemd user profile.'
  })
  const profileReady = paths && (await inspect('Profile', () => checkProfile(profile, running)))
  let portsReady = true
  if (linux) {
    const current = listeners()
    const ports = [opts.port, opts.phone, 11434]
    if (!current) report('Ports', 'warn', 'Check listeners manually. The kernel socket tables are unavailable.')
    else if (current.some((entry) => ports.includes(entry.port) && !entry.loopback)) {
      portsReady = false
      report(
        'Ports',
        'fail',
        'A requested port has a non-loopback listener. Keep desktop, phone and Ollama private.',
      )
    } else if (
      !running &&
      current.some((entry) => entry.port === opts.port || (!preflight && entry.port === opts.phone))
    ) {
      portsReady = false
      report(
        'Ports',
        'fail',
        'A desktop or phone port is already occupied. Choose separate unused ports or use --status.',
      )
    } else if (preflight && current.some((entry) => entry.port === opts.phone))
      report('Ports', 'warn', 'The optional phone port is busy. Desktop work can continue.')
    else report('Ports', 'ok', 'Checked desktop, phone and Ollama ports for conflicting listeners.')
  }
  if (preflight) return
  let matches = false
  if (paths) {
    const existing = stat(target)
    if (existing) {
      matches =
        privateFile(existing) && existing.size === Buffer.byteLength(data) && readFileSync(target, 'utf8') === data
      if (preparing)
        throw new SetupError('The user unit already exists. Compare it with the preview. Nothing was replaced.')
      report(
        'Unit',
        matches ? 'ok' : 'fail',
        matches
          ? 'The installed unit matches the preview.'
          : 'Review the existing unit, paths, ports and private permissions. Nothing was changed.',
      )
    } else if (running) report('Unit', 'fail', 'The expected user service file was not found.')
    else if (preparing && checkout && profileReady && portsReady) {
      mkdirSync(join(config, 'systemd/user'), { recursive: true, mode: 0o700 })
      checkPaths(config, state)
      writeUnit(target, data)
      report(
        'Unit',
        'ok',
        'Created a private opendawn.service. Review and verify it before activation. No service was started.',
      )
    } else if (!preparing)
      report('Unit', 'ok', 'No unit installed. Preview with node scripts/linux/unit.mjs before --prepare.')
  }
  if (running) await status(report, opts, matches && profileReady && portsReady)
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) console.log(usage)
  else {
    const checks = []
    const report = (name, state, detail) => checks.push({ name, state, detail })
    try {
      await main(args, report)
    } catch (error) {
      report(
        'Setup',
        'fail',
        error instanceof SetupError ? error.message : 'Check the private files and permissions on the Linux host.',
      )
    }
    const ok = !checks.some(({ state }) => state === 'fail')
    if (args.includes('--json')) console.log(JSON.stringify({ ok, checks }))
    else for (const { name, state, detail } of checks) console.log('[' + state + '] ' + name + ' — ' + detail)
    if (!ok) process.exitCode = 1
  }
}
