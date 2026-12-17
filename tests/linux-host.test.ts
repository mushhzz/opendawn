import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Store } from '../server/store.ts'

// Isolate the target Linux user and command responses even on Linux CI.
// No real system manager, login database, ports table or model is consulted.
const sandbox = String.raw`
import child from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import { syncBuiltinESMExports } from 'node:module'
Object.defineProperty(process, 'platform', { value: process.env.FIXTURE_PLATFORM || 'linux' })
const uid = process.getuid()
process.getuid = () => process.env.FIXTURE_ROOT ? 0 : (uid || 1000)
const lstat = fs.lstatSync
fs.lstatSync = (...args) => {
  if (['/run/systemd/system','/usr/bin/systemctl','/usr/bin/loginctl'].includes(args[0]))
    return process.env.FIXTURE_NO_MANAGER ? undefined : { isDirectory: () => true }
  const info = lstat(...args)
  if (info?.uid === uid) info.uid = process.getuid()
  return info
}
const read = fs.readFileSync
fs.readFileSync = (path, ...args) => {
  if (path === '/proc/net/tcp') return process.env.FIXTURE_SOCKETS || ''
  if (path === '/proc/net/tcp6') return process.env.FIXTURE_IPV6 || ''
  if (/\/(?:\.env|opendawn\.sqlite|connector\.key)$/.test(path)) process.exit(85)
  return read(path, ...args)
}
child.spawnSync = (file, args, options) => {
  if (!process.argv.includes('--status') || options.shell || JSON.stringify(options.env).includes('fixture-secret'))
    process.exit(86)
  if (file === '/usr/bin/systemctl' && args.join(' ') === '--user show --property=ActiveState,UnitFileState,NeedDaemonReload opendawn.service')
    return { status: 0, stdout: process.env.FIXTURE_UNIT || 'ActiveState=active\nUnitFileState=enabled\nNeedDaemonReload=no\n' }
  if (file === '/usr/bin/loginctl' && args.join(' ') === 'show-user ' + process.getuid() + ' --property=Linger')
    return { status: 0, stdout: process.env.FIXTURE_LOGIN || 'Linger=yes\n' }
  process.exit(87)
}
const request = http.request
http.request = (opts, callback) => {
  if (opts.hostname !== '127.0.0.1' || String(opts.port) !== process.env.FIXTURE_PORT ||
      !process.argv.includes('--status') || opts.agent !== false) process.exit(88)
  return request(opts, callback)
}
syncBuiltinESMExports()
`

function fixture(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'opendawn-private-host-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, 'fixture-secret-checkout')
  const settings = join(dir, 'config')
  const state = join(dir, 'state')
  const profile = join(state, 'opendawn')
  const unit = join(settings, 'systemd/user/opendawn.service')
  for (const folder of ['scripts/linux', 'node_modules/express', 'server/host', 'dist/client/assets'])
    mkdirSync(join(root, folder), { recursive: true, mode: 0o700 })
  for (const script of ['host.mjs', 'unit.mjs'])
    copyFileSync(new URL('../scripts/linux/' + script, import.meta.url), join(root, 'scripts/linux', script))
  const shim = join(dir, 'sandbox.mjs')
  writeFileSync(shim, sandbox)
  writeFileSync(join(root, 'package.json'), '{"name":"opendawn","type":"module"}')
  writeFileSync(join(root, 'node_modules/express/package.json'), '{}')
  writeFileSync(join(root, '.env'), 'OPENDAWN_CONNECTORS_KEY=fixture-secret-file', { mode: 0o600 })
  for (const file of ['server/main.ts', 'server/app.ts', 'server/host/index.ts'])
    writeFileSync(join(root, file), 'throw Error("Opening an application is forbidden in this test")')
  writeFileSync(join(root, 'dist/client/index.html'), '<script src="/assets/app.js"></script>')
  writeFileSync(join(root, 'dist/client/assets/app.js'), 'void 0')
  async function run(args: string[] = [], env: Record<string, string> = {}) {
    const child = spawn(
      process.execPath,
      ['--import', shim, join(root, 'scripts/linux/host.mjs'), ...args, '--json'],
      {
        cwd: dir,
        timeout: 8000,
        env: {
          HOME: dir,
          PATH: dir,
          XDG_CONFIG_HOME: settings,
          XDG_STATE_HOME: state,
          OPENDAWN_CONNECTORS_KEY: 'fixture-secret-manager',
          DBUS_SESSION_BUS_ADDRESS: 'fixture-secret-bus',
          OPENDAWN_OLLAMA_URL: 'https://fixture-secret.invalid',
          ...env,
        },
      },
    )
    let stdout = '',
      stderr = ''
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    const [code] = await once(child, 'close')
    assert.ok(code === 0 || code === 1, 'Unexpected invocation or exit ' + code + ' ' + stderr)
    assert.doesNotMatch(stdout + stderr, /fixture-secret|external\.invalid|private-host-|USER_TOKEN/)
    const result = JSON.parse(stdout)
    assert.equal(result.ok, code === 0, stdout)
    return { ok: result.ok as boolean, text: stdout }
  }
  return { dir, root, settings, state, profile, unit, run }
}

test('default readiness and invalid setup actions cannot create files, run commands or dial a service', async (t) => {
  const { dir, run, unit } = fixture(t)
  const before = readdirSync(dir, { recursive: true })
  assert.equal((await run()).ok, true)
  assert.match((await run([], { FIXTURE_NO_MANAGER: '1' })).text, /Confirm the systemd user manager/)
  for (const args of [
    ['--check', '--prepare'],
    ['--prepare', '--prepare'],
    ['--write', 'user.service'],
    ['--prepare', '--port', '4429'],
    ['--prepare', '--host', '0.0.0.0'],
    ['--prepare', '--port', '11434'],
    ['--port', '--prepare', '5500'],
    ['--prepare', '--phone-port', '55\nUSER_TOKEN'],
    ['--prepare', '--json'],
  ])
    assert.equal((await run(args)).ok, false, args.join(' '))
  assert.equal((await run(['--prepare'], { FIXTURE_PLATFORM: 'darwin' })).ok, false)
  assert.equal((await run(['--prepare'], { FIXTURE_ROOT: '1' })).ok, false)
  assert.equal((await run(['--prepare'], { XDG_CONFIG_HOME: 'relative' })).ok, false)
  assert.equal(existsSync(unit), false)
  assert.deepEqual(readdirSync(dir, { recursive: true }), before)
})

test('an incomplete runtime or malformed package fails without leaking the manifest', async (t) => {
  const { root, unit, run } = fixture(t)
  const packageFile = join(root, 'package.json')
  for (const manifest of [
    'invalid fixture-secret',
    '{"name":"opendawn","type":"module","dependencies":{"@fixture-secret/missing":"1"}}',
    '{"name":"opendawn","type":"module","dependencies":{"../../fixture-secret":"1"}}',
  ]) {
    writeFileSync(packageFile, manifest)
    const result = await run(['--prepare'])
    assert.equal(result.ok, false)
    assert.match(result.text, /manifest|runtime dependency/)
    assert.equal(existsSync(unit), false)
  }
})

test('explicit preparation writes only a private reviewable unit and never replaces an existing file', async (t) => {
  const { root, profile, unit, run } = fixture(t)
  const args = ['--port', '5419', '--phone-port', '5429']
  const result = await run(['--prepare', ...args])
  assert.equal(result.ok, true, result.text)
  assert.equal(existsSync(profile), false)
  assert.equal(statSync(unit).mode & 0o777, 0o600)
  const content = readFileSync(unit, 'utf8')
  assert.ok(content.includes('WorkingDirectory=' + root))
  assert.match(content, /Environment=OPENDAWN_HOST_MODE=linux-service/)
  assert.match(content, /Environment=OPENDAWN_LOCAL_ONLY=1/)
  assert.match(content, /Environment=OPENDAWN_PORT=5419\nEnvironment=OPENDAWN_COMPANION_PORT=5429/)
  assert.match(content, /ExecStartPre=.* scripts\/linux\/host\.mjs --preflight/)
  assert.doesNotMatch(content, /USER_TOKEN|fixture-secret-(?:file|manager)|tailscale|sudo|0\.0\.0\.0|systemctl/)
  assert.equal((await run(['--prepare', ...args])).ok, false)
  assert.equal(readFileSync(unit, 'utf8'), content)
  assert.equal((await run(['--check', ...args])).ok, true)
  assert.equal((await run(['--check'])).ok, false)
  writeFileSync(unit, 'USER_TOKEN')
  assert.equal((await run(['--prepare'])).ok, false)
  assert.equal(readFileSync(unit, 'utf8'), 'USER_TOKEN')
})

test('unsafe links, credentials, incomplete assets and unexpected listeners block preparation', async (t) => {
  const { root, dir, settings, unit, run } = fixture(t)
  const env = join(root, '.env')
  chmodSync(env, 0o644)
  assert.match((await run(['--prepare'])).text, /0600/)
  chmodSync(env, 0o600)
  const entry = join(root, 'dist/client/assets/app.js')
  writeFileSync(entry, '')
  assert.match((await run(['--prepare'])).text, /incomplete/)
  writeFileSync(entry, 'void 0')
  for (const [name, line] of [
    ['FIXTURE_SOCKETS', '  5: 0100007F:1143 00000000:0000 0A 0:0'],
    ['FIXTURE_SOCKETS', '  4: 00000000:2CAA 00000000:0000 0A 0:0'],
    ['FIXTURE_IPV6', '  7: 00000000000000000000000000000000:114D 0:0 0A 0:0'],
  ]) {
    const busy = await run(['--prepare'], { [name]: line })
    assert.equal(busy.ok, false, busy.text)
    assert.match(busy.text, /occupied|non-loopback/)
  }
  symlinkSync(join(dir, 'elsewhere'), settings)
  assert.equal((await run(['--prepare'])).ok, false)
  assert.equal(existsSync(join(dir, 'elsewhere')), false)
  rmSync(settings)
  mkdirSync(join(settings, 'systemd/user'), { recursive: true, mode: 0o700 })
  symlinkSync(join(dir, 'elsewhere'), unit)
  assert.equal((await run(['--prepare'])).ok, false)
  assert.equal(existsSync(join(dir, 'elsewhere')), false)
})

test('the preflight respects the real SQLite worker guard, permissions and separate state directory', async (t) => {
  const { profile, unit, run } = fixture(t)
  mkdirSync(profile, { recursive: true, mode: 0o700 })
  const env = {
    OPENDAWN_HOST_MODE: 'linux-service',
    OPENDAWN_PORT: '4419',
    OPENDAWN_COMPANION_PORT: '4429',
    OPENDAWN_LOCAL_ONLY: '1',
    OPENDAWN_DATA_DIR: profile,
    STATE_DIRECTORY: profile,
    OPENDAWN_OLLAMA_URL: 'http://127.0.0.1:11434',
  }
  const preflight = ['--preflight']
  const store = new Store(profile)
  try {
    const result = await run(preflight, env)
    assert.equal(result.ok, false)
    assert.match(result.text, /writer holds/)
    assert.equal((await run(['--prepare'])).ok, false)
    assert.equal(existsSync(unit), false)
    assert.throws(() => new Store(profile), /already running/)
  } finally {
    store.close()
  }
  const before = readdirSync(profile)
  const success = await run(preflight, env)
  assert.equal(success.ok, true, success.text)
  assert.deepEqual(readdirSync(profile), before)
  assert.equal((await run(preflight, { ...env, OPENDAWN_LOCAL_ONLY: '0' })).ok, false)
  assert.equal((await run(preflight, { ...env, STATE_DIRECTORY: '/other' })).ok, false)
  const busyPhone = await run(preflight, { ...env, FIXTURE_SOCKETS: '  1: 0100007F:114D 0:0 0A 0:0' })
  assert.equal(busyPhone.ok, true)
  assert.match(busyPhone.text, /phone port is busy/)
  chmodSync(profile, 0o755)
  assert.equal((await run(preflight, env)).ok, false)
})

test('live diagnostics pin loopback and reject redirects, changed profiles, malformed data and stale workers', async (t) => {
  const { profile, run } = fixture(t)
  const id = randomUUID()
  let mode = 'ok'
  let calls = 0
  const server = createServer((req, res) => {
    calls++
    assert.equal(req.headers['x-opendawn'], '1')
    assert.equal(req.headers.authorization, undefined)
    assert.equal(req.headers.cookie, undefined)
    res.setHeader('X-OpenDawn-Workspace', id)
    if (req.method === 'HEAD') {
      assert.equal(req.url, '/api/host')
      assert.equal(req.headers['x-opendawn-workspace'], undefined)
      return res.writeHead(204).end()
    }
    assert.equal(req.url, '/api/host?model=1')
    assert.equal(req.headers['x-opendawn-workspace'], id)
    if (mode === 'redirect') return res.writeHead(307, { Location: '/private' }).end()
    if (mode === 'changed') res.setHeader('X-OpenDawn-Workspace', randomUUID())
    res.setHeader('Content-Type', 'application/json')
    if (mode === 'broken') return res.end('fixture-secret')
    if (mode === 'huge') return res.end('fixture-secret'.repeat(1000))
    res.end(
      JSON.stringify({
        app: 'opendawn',
        service: mode !== 'session',
        localOnly: true,
        phonePort: mode === 'wrong-port' ? 1234 : phone,
        uptimeSeconds: 155,
        background: mode !== 'paused',
        scheduler: mode === 'stale' ? 'stale' : 'running',
        model: mode === 'missing' ? 'missing' : 'listed',
        unexpected: 'fixture-secret',
      }),
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  const phone = addr.port === 5529 ? 5530 : 5529
  const args = ['--port', String(addr.port), '--phone-port', String(phone)]
  const port = { FIXTURE_PORT: String(addr.port) }
  const ready = await run(['--prepare', ...args])
  assert.equal(ready.ok, true, ready.text)
  mkdirSync(profile, { recursive: true, mode: 0o700 })
  const action = ['--status', ...args]
  const writer = new Store(profile)
  t.after(() => writer.close())
  const result = await run(action, port)
  assert.equal(result.ok, true, result.text)
  assert.equal(calls, 2)
  for (const state of [
    'redirect',
    'changed',
    'broken',
    'huge',
    'session',
    'stale',
    'paused',
    'missing',
    'wrong-port',
  ]) {
    mode = state
    const reply = await run(action, port)
    assert.equal(reply.ok, false, state + reply.text)
    assert.ok(!reply.text.includes(id))
  }
  mode = 'ok'
  assert.equal((await run(action, { ...port, FIXTURE_LOGIN: 'Linger=no' })).ok, false)
  const before = calls
  assert.equal((await run(action, { ...port, FIXTURE_UNIT: 'ActiveState=fixture-secret' })).ok, false)
  assert.equal(calls, before)
  writer.close()
  const stopped = await run(action, port)
  assert.equal(stopped.ok, false)
  assert.match(stopped.text, /No active writer/)
  assert.equal(calls, before)
})
