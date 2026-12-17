import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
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
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'

function fixture(t: TestContext, name = 'private %S $HOME checkout') {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'opendawn-unit-')))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const root = join(temp, name)
  for (const dir of ['scripts/linux', 'server/host', 'node_modules/express', 'dist/client/assets'])
    mkdirSync(join(root, dir), { recursive: true })
  const script = join(root, 'scripts/linux/unit.mjs')
  copyFileSync(new URL('../scripts/linux/unit.mjs', import.meta.url), script)
  copyFileSync(new URL('../scripts/linux/host.mjs', import.meta.url), join(root, 'scripts/linux/host.mjs'))
  writeFileSync(join(root, 'package.json'), '{"name":"opendawn","type":"module"}')
  writeFileSync(join(root, '.env'), 'OPENDAWN_GOOGLE_CLIENT_SECRET=fixture-private-secret\n')
  writeFileSync(join(root, 'node_modules/express/package.json'), '{}')
  for (const entry of ['server/main.ts', 'server/app.ts', 'server/host/index.ts'])
    writeFileSync(join(root, entry), 'throw new Error("service was executed")')
  const client = join(root, 'dist/client')
  writeFileSync(
    join(client, 'index.html'),
    '<script type="module" src="/assets/UI-1.js"></script><link rel="stylesheet" href="/assets/UI.css">',
  )
  writeFileSync(join(client, 'assets/UI-1.js'), 'void 0')
  writeFileSync(join(client, 'assets/UI.css'), 'body {}')
  const output = join(temp, 'opendawn.service')
  function run(...args: string[]) {
    const result = spawnSync(process.execPath, [script, ...args], {
      cwd: temp,
      encoding: 'utf8',
      timeout: 5000,
      env: {
        HOME: temp,
        PATH: temp,
        OPENDAWN_LOCAL_ONLY: '0',
        OPENDAWN_OLLAMA_URL: 'https://external.invalid',
        OPENDAWN_PORT: '4417',
        OPENDAWN_CONNECTORS_KEY: 'fixture-connector-secret',
      },
    })
    assert.ifError(result.error)
    assert.doesNotMatch(
      result.stdout + result.stderr,
      /fixture-private-secret|fixture-connector-secret|external\.invalid/,
    )
    return result
  }
  return { temp, root, client, output, run }
}

test('the Linux user service preview and readiness check are read-only and use separate loopback ports', (t) => {
  const { root, temp, run } = fixture(t)
  const before = readdirSync(temp, { recursive: true })
  const { status, stdout: unit, stderr } = run()
  assert.equal(status, 0, stderr)
  assert.ok(unit.includes('WorkingDirectory=' + root.replaceAll('%', '%%') + '\n'))
  assert.ok(
    unit.includes(
      'ExecStart=' +
        JSON.stringify(':' + realpathSync(process.execPath).replaceAll('%', '%%')) +
        ' server/main.ts\n',
    ),
  )
  for (const line of [
    'Type=exec',
    'UMask=0077',
    'NoNewPrivileges=yes',
    'StateDirectory=opendawn',
    'StateDirectoryMode=0700',
    'Environment=OPENDAWN_DATA_DIR=%S/opendawn',
    'Environment=OPENDAWN_LOCAL_ONLY=1',
    'Environment=OPENDAWN_PORT=4419',
    'Environment=OPENDAWN_COMPANION_PORT=4429',
    'Environment=OPENDAWN_OLLAMA_URL=http://127.0.0.1:11434',
    'Restart=on-failure',
    'WantedBy=default.target',
  ])
    assert.ok(unit.split('\n').includes(line), line)
  assert.doesNotMatch(unit, /0\.0\.0\.0|systemctl|tailscale|sudo|\.env|\.data|:4417|:4418|:4427/)
  const check = run('--check')
  assert.equal(check.status, 0, check.stderr)
  assert.match(check.stdout, /127\.0\.0\.1:4419.+127\.0\.0\.1:4429/)
  assert.deepEqual(readdirSync(temp, { recursive: true }), before)
})

test('writing a service is explicit, private and cannot replace a file or follow a destination symlink', (t) => {
  const { output, temp, run } = fixture(t)
  const args = ['--port', '5117', '--phone-port', '5127']
  const preview = run(...args)
  assert.equal(preview.status, 0, preview.stderr)
  assert.match(preview.stdout, /OPENDAWN_PORT=5117\nEnvironment=OPENDAWN_COMPANION_PORT=5127/)
  const write = run(...args, '--write', output)
  assert.equal(write.status, 0, write.stderr)
  assert.equal(statSync(output).mode & 0o777, 0o600)
  assert.equal(readFileSync(output, 'utf8'), preview.stdout)
  assert.equal(run('--write', output).status, 1)
  assert.equal(readFileSync(output, 'utf8'), preview.stdout)
  const link = join(temp, 'alias.service')
  const target = join(temp, 'untouched')
  symlinkSync(target, link)
  assert.equal(run('--write', link).status, 1)
  assert.equal(existsSync(target), false)
})

test('incomplete checkouts and ambiguous service arguments fail before any write', (t) => {
  const { client, output, temp, run } = fixture(t)
  for (const options of [
    ['--port', '1023'],
    ['--port', '65536'],
    ['--phone-port', '11434'],
    ['--phone-port', '4419'],
    ['--port', '4500\nEnvironment=FOO=1'],
    ['--port', '4545', '--port', '4546'],
    ['--host', '0.0.0.0'],
    ['--check'],
  ]) {
    const bad = run(...options, '--write', output)
    assert.equal(bad.status, 1, options.join(' '))
    assert.ok(bad.stderr)
    assert.equal(existsSync(output), false)
  }
  assert.equal(run('--write', join(temp, 'file.txt')).status, 1)
  rmSync(join(client, 'assets/UI.css'))
  assert.match(run('--check').stderr, /incomplete/)
  assert.equal(run('--write', output).status, 1)
  assert.equal(existsSync(output), false)
  rmSync(join(client, 'index.html'))
  assert.match(run('--check').stderr, /Missing dist\/client\/index\.html/)
})

test('a generated service cannot be written without its startup preflight and status API', (t) => {
  const { output, root, run } = fixture(t)
  rmSync(join(root, 'scripts/linux/host.mjs'))
  assert.match(run('--write', output).stderr, /Missing scripts\/linux\/host.mjs/)
  assert.equal(existsSync(output), false)
  rmSync(join(root, 'server/host/index.ts'))
  assert.match(run('--check').stderr, /Missing server\/host\/index.ts/)
})

test('line breaks in checkout paths cannot inject directives into a generated unit', (t) => {
  const { output, run } = fixture(t, 'checkout\nExecStart=bad')
  const bad = run('--write', output)
  assert.equal(bad.status, 1)
  assert.match(bad.stderr, /installation path/)
  assert.equal(existsSync(output), false)
})
