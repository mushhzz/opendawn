import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

interface Check {
  id: string
  status: string
  detail: string
}

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'opendawn-doctor-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = (relative: string) => join(dir, relative)
  function write(relative: string, body: string, mode = 0o600) {
    mkdirSync(dirname(path(relative)), { recursive: true })
    writeFileSync(path(relative), body, { mode })
  }
  for (const name of [
    'scripts/doctor.mjs',
    'shared/providers.ts',
    'server/voice.ts',
    'server/providers/local.ts',
    'server/providers/cli.ts',
    'server/providers/catalog-process.ts',
    'server/providers/claude-catalog.ts',
    'server/providers/codex-catalog.ts',
    'server/providers/wire.ts',
  ]) {
    mkdirSync(dirname(path(name)), { recursive: true })
    copyFileSync(name, path(name))
  }
  write(
    'package.json',
    JSON.stringify({
      type: 'module',
      engines: { node: '>=24.12.0' },
      dependencies: { fixture: '1.0.0' },
      devDependencies: {},
    }),
  )
  write('node_modules/fixture/package.json', '{"version":"1.0.0"}')
  write(
    'dist/client/index.html',
    '<script type="module" src="/assets/index.js"></script><link href="/assets/index.css" rel="stylesheet">',
  )
  write('dist/client/assets/index.js', 'export {}')
  write('dist/client/assets/index.css', 'html{}')
  const env: NodeJS.ProcessEnv = {
    HOME: dir,
    PATH: path('bin'),
    TMPDIR: dir,
    OLLAMA_MODELS: path('models'),
    OPENDAWN_VOICE_DIR: path('voice'),
    PLAYWRIGHT_BROWSERS_PATH: path('browsers'),
  }
  async function run(flags: string[] = [], exit = 0) {
    const output = await new Promise<string>((resolve, reject) => {
      execFile(
        process.execPath,
        [path('scripts/doctor.mjs'), '--json', ...flags],
        { cwd: dir, env, timeout: 8000 },
        (error, stdout, stderr) => {
          if ((error?.code ?? 0) !== exit) reject(new Error('Unexpected status. ' + stdout + ' ' + stderr))
          else resolve(stdout)
        },
      )
    })
    const data: { ok: boolean; checks: Check[] } = JSON.parse(output)
    assert.equal(data.ok, exit === 0)
    assert.doesNotMatch(output, /secret-data|person@example\.test|user-id/)
    return Object.fromEntries(data.checks.map((row) => [row.id, row])) as Record<string, Check>
  }
  return { dir, path, write, env, run }
}

test('doctor checks the offline client, direct dependencies and exact layer lengths without starting services', async (t) => {
  const { dir, path, write, run } = fixture(t)
  const parts = ['a', 'b'].map((c) => ({
    digest: 'sha256:' + c.repeat(64),
    mediaType: 'application/vnd.ollama.image.model',
    size: 3,
  }))
  write(
    'models/manifests/registry.ollama.ai/library/qwen3.5/4b',
    JSON.stringify({ config: parts[0], layers: [parts[1]] }),
  )
  const blob = (i: number) => 'models/blobs/' + parts[i].digest.replace(':', '-')
  write(blob(0), '123')
  write(blob(1), '456')
  const before = readdirSync(dir, { recursive: true }).sort()
  const result = await run()
  assert.equal(result['Default weights'].status, 'ok')
  assert.equal(result['Production client'].status, 'ok')
  assert.equal(result['Offline voice'].status, 'warn')
  assert.equal(result['Local catalogs'].status, 'skip')
  assert.equal(result['Online providers'].status, 'skip')
  assert.deepEqual(readdirSync(dir, { recursive: true }).sort(), before)
  write(blob(1), '4')
  rmSync(path('dist/client/assets/index.css'))
  const bad = await run([], 1)
  assert.equal(bad['Default weights'].status, 'warn')
  assert.equal(bad['Production client'].status, 'fail')
  assert.equal((await run(['--dev']))['Production client'].status, 'info')
  rmSync(path('node_modules/fixture/package.json'))
  assert.equal((await run(['--dev'], 1))['Runtime packages'].status, 'fail')
})

test('doctor recognizes Ollama tensor weights and checks every shard and config blob', async (t) => {
  const { write, run } = fixture(t)
  const manifest = 'models/manifests/registry.ollama.ai/library/qwen3.5/4b'
  const part = (key: string, type: string) => ({
    digest: 'sha256:' + key.repeat(64),
    mediaType: 'application/vnd.ollama.image.' + type,
    size: 3,
  })
  const config = part('a', 'json')
  const layers = [part('b', 'tensor'), part('c', 'tensor'), part('d', 'json')]
  const blob = (p: typeof config) => 'models/blobs/' + p.digest.replace(':', '-')
  write(manifest, JSON.stringify({ config, layers }))
  for (const p of [config, ...layers]) write(blob(p), 'abc')
  assert.equal((await run())['Default weights'].status, 'ok')
  for (const p of [config, ...layers]) {
    write(blob(p), 'a')
    assert.equal((await run())['Default weights'].status, 'warn')
    write(blob(p), 'abc')
  }
  write(manifest, JSON.stringify({ config, layers: [layers[2]] }))
  assert.equal((await run())['Default weights'].status, 'warn')
})

test('doctor only queries loopback catalogs when explicitly requested and never sends a prompt or follows redirects', async (t) => {
  const { env, run } = fixture(t)
  const requests: string[] = []
  const app = createServer((req, res) => {
    requests.push(req.method + ' ' + req.url)
    if (req.url === '/api/tags')
      res.end(
        JSON.stringify({
          models: [
            { model: 'fixture:4b' },
            { model: 'remote:cloud' },
            { model: 'linked', remote_host: 'secret-data' },
          ],
        }),
      )
    else if (req.url === '/v1/models') res.end(JSON.stringify({ data: [{ id: 'local-chat' }] }))
    else res.writeHead(302, { Location: '/secret-data' }).end()
  })
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    app.closeAllConnections()
    app.close()
  })
  const address = app.address()
  assert.ok(address && typeof address !== 'string')
  const url = 'http://127.0.0.1:' + address.port
  Object.assign(env, {
    OPENDAWN_OLLAMA_URL: url,
    OPENDAWN_OPENAI_BASE_URL: url + '/v1',
    OPENDAWN_OPENAI_API_KEY: 'secret-data',
    OPENDAWN_LOCAL_ONLY: '1',
  })
  await run()
  assert.deepEqual(requests, [])
  const result = await run(['--require-local', '--all'])
  assert.deepEqual(requests.sort(), ['GET /api/tags', 'GET /v1/models'])
  assert.equal(result.Ollama.detail, 'fixture:4b')
  assert.equal(result['OpenAI-compatible'].detail, 'local-chat')
  assert.equal(result['Online providers'].status, 'skip')
  env.OPENDAWN_OLLAMA_URL = url + '/redirect'
  env.OPENDAWN_OPENAI_BASE_URL = 'https://not-local.invalid/secret-data'
  const missing = await run(['--require-local'], 1)
  assert.equal(missing['Local inference'].status, 'fail')
  assert.deepEqual(requests.slice(2), ['GET /redirect/api/tags'])
})

test(
  'CLI health is opt-in, strips sign-in details and respects local-only mode',
  { skip: process.platform === 'win32' },
  async (t) => {
    const { dir, path, write, env, run } = fixture(t)
    write(
      'bin/codex',
      '#!/bin/sh\n[ "$*" = "login status" ] || exit 1\necho codex >> "$HOME/ran"\necho "Logged in using ChatGPT user-id secret-data"\n',
      0o700,
    )
    write(
      'bin/claude',
      '#!/bin/sh\ncase "$*" in *"auth status --json") ;; *) exit 1 ;; esac\necho claude >> "$HOME/ran"\necho \'{"loggedIn":true,"apiProvider":"firstParty","authMethod":"claude.ai","email":"person@example.test"}\'\n',
      0o700,
    )
    await run()
    assert.ok(!existsSync(path('ran')))
    env.OPENDAWN_LOCAL_ONLY = '1'
    await run(['--accounts'])
    assert.ok(!existsSync(path('ran')))
    delete env.OPENDAWN_LOCAL_ONLY
    const report = await run(['--accounts'])
    assert.equal(report['Claude Code'].status, 'ok')
    assert.equal(report.Codex.status, 'ok')
    assert.deepEqual(readFileSync(path('ran'), 'utf8').trim().split('\n').sort(), ['claude', 'codex'])
    assert.equal(readdirSync(dir).filter((id) => id.startsWith('opendawn-check-')).length, 0)
  },
)
