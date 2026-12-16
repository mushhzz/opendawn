import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { listen } from '../server/app.ts'
import { McpImports, endpoint } from '../server/connectors/mcp-config.ts'
import type { McpPreview } from '../shared/mcp.ts'
import { appFixture, folder } from './harness.ts'

function env(t: TestContext, key: string, value: string) {
  const before = process.env[key]
  process.env[key] = value
  t.after(() => {
    if (before === undefined) delete process.env[key]
    else process.env[key] = before
  })
}
const executable = join(import.meta.dirname, 'fixtures', 'mcp-stdio.mjs')
const local = (cwd: string, mode = 'normal') => ({
  command: process.execPath,
  args: [executable, '$(touch bad-file)', 'private-argument'],
  cwd,
  env: { CHECK: 'private-env', MODE: mode },
})
const choose = (preview: McpPreview, index = 0) => {
  const item = preview.candidates[index]
  assert.ok(item.id, item.problem)
  return {
    batch: preview.batch,
    id: item.id,
    name: item.name,
    consent: item.transport === 'stdio' ? ('launch' as const) : ('connect' as const),
  }
}
function custom(definition: object, name = 'Sample') {
  return { source: 'custom' as const, config: JSON.stringify({ mcpServers: { [name]: definition } }) }
}

test('Claude user and project scope imports are inert, one-use and pinned to the reviewed config', async (t) => {
  const {
    worker: { kit },
    store,
  } = await appFixture(t)
  const dir = folder(t)
  env(t, 'CLAUDE_CONFIG_DIR', dir)
  env(t, 'UNRELATED_PRIVATE', 'do-not-forward')
  env(t, 'OPENDAWN_TEST_SECRET', 'never')
  const file = join(dir, '.claude.json')
  const raw = {
    account: { session: 'private-session' },
    mcpServers: { Library: local(dir) },
    projects: {
      [join(dir, 'workspace')]: {
        mcpServers: {
          Library: {
            type: 'http',
            url: 'https://host.test/private-path?auth=private-token',
            headers: { Authorization: 'Bearer private-bearer' },
          },
        },
      },
    },
  }
  writeFileSync(file, JSON.stringify(raw))
  const preview = kit.previewMcp({ source: 'claude' })
  assert.deepEqual(
    preview.candidates.map((c) => [c.name, c.scope, c.transport]),
    [
      ['Library', 'Claude Code · User', 'stdio'],
      ['Library', 'Claude Code · Project workspace', 'http'],
    ],
  )
  assert.equal(preview.candidates[1].destination, 'https://host.test')
  assert.doesNotMatch(JSON.stringify(preview), /private-|mcp-stdio|bad-file|\.claude\.json/)
  const input = choose(preview)
  await assert.rejects(kit.importMcp({ ...input, consent: 'connect' }), /Review/)
  assert.equal(existsSync(join(dir, 'calls')), false)
  writeFileSync(file, '{}')
  const server = await kit.importMcp(input)
  assert.equal(readFileSync(file, 'utf8'), '{}')
  await assert.rejects(kit.importMcp(input), /expired/)
  assert.equal(server.transport, 'stdio')
  assert.equal(existsSync(join(dir, 'bad-file')), false)
  const history = () => readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n')
  const setup = ['launched', 'initialize', 'notifications/initialized', 'tools/list']
  assert.deepEqual(history(), setup)
  await kit.recent()
  await kit.search('sample')
  const propose = () => kit.propose({ connectorId: server.id, type: 'call_tool', tool: 'sample', args: {} })
  const review = propose()
  assert.deepEqual(history(), setup)
  assert.doesNotMatch(
    JSON.stringify([review, kit.list(), store.db.prepare('SELECT * FROM opendawn_connector').all()]),
    /private-|bad-file|mcp-stdio|redacted-/,
  )
  const result = await kit.executeApproved(review, 'a')
  assert.equal(result.output, 'Approved result')
  assert.deepEqual(history(), [...setup, ...setup, 'tools/call'])
  writeFileSync(join(dir, 'changed'), '')
  await assert.rejects(kit.executeApproved(propose(), 'b'), /definition changed/)
  assert.deepEqual(history(), [...setup, ...setup, 'tools/call', ...setup])
})

test('Codex TOML uses configured headers and a tool allowlist minus denied tools', async (t) => {
  const {
    worker: { kit },
    store,
  } = await appFixture(t)
  const dir = folder(t)
  env(t, 'CODEX_HOME', dir)
  env(t, 'EXAMPLE_BEARER', 'private-bearer')
  env(t, 'EXAMPLE_HEADER', 'private-client')
  const logs: unknown[] = []
  const server = createServer(async (req, res) => {
    const data = []
    for await (const chunk of req) data.push(chunk)
    const { method, id } = JSON.parse(Buffer.concat(data).toString())
    logs.push([method, req.headers.authorization, req.headers['x-client'], req.headers['x-extra']])
    if (!id) return res.writeHead(202).end()
    const result =
      method === 'initialize'
        ? { protocolVersion: '2025-06-18', capabilities: { tools: {} } }
        : { tools: ['sample', 'hidden', 'unlisted'].map((name) => ({ name, inputSchema: { type: 'object' } })) }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ id, result, jsonrpc: '2.0' }))
  })
  const url = await listen(server)
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  writeFileSync(
    join(dir, 'config.toml'),
    `
model = "other"
[mcp_servers."tools.test"]
url = "${url}/private-path?q=private-query"
bearer_token_env_var = "EXAMPLE_BEARER"
enabled_tools = ["sample","hidden"]
disabled_tools = ["hidden"]
http_headers = { "X-Extra" = "private-extra" }
env_http_headers = { "X-Client" = "EXAMPLE_HEADER" }
[mcp_servers.local]
command = "node"
args = ["private-argument"]
env_vars = [{name = "EXAMPLE_HEADER", source = "local"}]
[mcp_servers.off]
command = "not-run"
enabled = false
`,
  )
  const preview = kit.previewMcp({ source: 'codex' })
  assert.equal(logs.length, 0)
  assert.equal(preview.candidates[0].name, 'tools.test')
  assert.equal(preview.candidates[1].transport, 'stdio')
  assert.match(preview.candidates[2].problem!, /Disabled/)
  assert.doesNotMatch(JSON.stringify(preview), /private-|not-run/)
  const serverInfo = await kit.importMcp(choose(preview))
  assert.deepEqual(
    serverInfo.tools?.map((x) => x.name),
    ['sample'],
  )
  assert.throws(
    () => kit.propose({ type: 'call_tool', connectorId: serverInfo.id, tool: 'hidden', args: {} }),
    /unavailable/,
  )
  assert.deepEqual(
    logs,
    ['initialize', 'notifications/initialized', 'tools/list'].map((m) => [
      m,
      'Bearer private-bearer',
      'private-client',
      'private-extra',
    ]),
  )
  assert.doesNotMatch(JSON.stringify(store.db.prepare('SELECT * FROM opendawn_connector').all()), /private-/)
})

test('invalid configs, disabled auth, stale handles and executable headers fail closed without details', (t) => {
  const imp = new McpImports()
  t.after(() => imp.reset())
  env(t, 'OPENDAWN_MCP_ORIGINS', '')
  assert.throws(
    () => imp.scan({ source: 'custom', config: '{ private-parser-detail' }),
    (e) => !String(e).includes('private-parser-detail'),
  )
  assert.throws(
    () => imp.scan({ source: 'custom', config: '[private-parser-detail' }),
    (e) => !String(e).includes('private-parser-detail'),
  )
  for (const d of [
    { type: 'ws', url: 'https://server.test' },
    { url: 'http://remote.test' },
    { url: 'https://server.test', headersHelper: 'private-command' },
    { url: 'https://server.test', headers: { Host: 'localhost' } },
    { url: 'https://server.test', headers: { 'x-a': 'value\nsecret' } },
    { command: 'example', env_vars: ['OPENDAWN_CONNECTORS_KEY'] },
    { url: 'https://server.test', bearer_token_env_var: 'SOME_ENV' },
    { command: 'node', args: [1] },
    { command: 'node', environment_id: 'cloud' },
    { command: 'node -e bad' },
    { url: 'https://server.test', command: 'program' },
  ]) {
    const entry = imp.scan(custom(d)).candidates[0]
    assert.ok(entry.problem)
    assert.equal(entry.id, undefined)
    assert.doesNotMatch(JSON.stringify(entry), /private-/)
  }
  const good = imp.scan(custom({ type: 'streamable-http', url: 'https://mcp.example/path' }))
  assert.equal(good.candidates[0].destination, 'https://mcp.example')
  const approved = choose(good)
  imp.cancel(good.batch)
  assert.throws(() => imp.take(approved), /expired/)
  assert.throws(() => endpoint('https://a.example/', 'https://b.example'))
  assert.equal(endpoint('https://a.example/path', 'https://a.example').hostname, 'a.example')
  env(t, 'OPENDAWN_MCP_ORIGINS', 'https://b.example')
  assert.throws(() => endpoint('https://a.example/', 'https://a.example'))
})

test('malformed, oversized, missing, or secret-echoing processes never create connections', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  for (const mode of ['fail', 'oversize', 'echo', 'missing']) {
    const config = local(folder(t), mode)
    if (mode === 'missing') config.command = join(config.cwd, 'not-installed')
    const input = choose(kit.previewMcp(custom(config)))
    await assert.rejects(kit.importMcp(input), (err) => !/redacted-|private-|not-installed/.test(String(err)))
  }
  assert.equal(kit.list().filter((c) => c.kind === 'mcp').length, 0)
})

test('workspace reset cancels a running stdio handshake and drops other previews', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const dir = folder(t)
  const pending = choose(kit.previewMcp(custom(local(dir, 'hang'))))
  const stale = choose(kit.previewMcp(custom(local(dir))))
  const waiting = kit.importMcp(pending)
  const path = join(dir, 'pid')
  for (let i = 0; i < 100 && !existsSync(path); i++) await delay(10)
  assert.ok(existsSync(path))
  kit.finishReset()
  await assert.rejects(waiting)
  await assert.rejects(kit.importMcp(stale), /expired/)
  assert.throws(() => process.kill(Number(readFileSync(path, 'utf8')), 0), /ESRCH/)
  assert.equal(
    kit.list().some((c) => c.kind === 'mcp'),
    false,
  )
})

test('import API accepts explicit same-origin POSTs and never accepts a raw command in the approval', async (t) => {
  const app = await appFixture(t)
  const url = await listen(app.server)
  const dir = folder(t)
  const call = (path: string, body: unknown, origin = url) =>
    fetch(url + '/api/connectors/mcp/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-OpenDawn': '1', Origin: origin },
      body: JSON.stringify(body),
    })
  const config = custom(local(dir))
  assert.equal((await call('preview', config, 'https://evil.example')).status, 403)
  const response = await call('preview', config)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const preview = (await response.json()) as McpPreview
  const item = choose(preview)
  assert.equal((await call('import', { ...item, command: 'not-allowed' })).status, 400)
  assert.equal(existsSync(join(dir, 'calls')), false)
  assert.equal((await call('import', item)).status, 200)
  assert.equal((await call('import', item)).status, 400)
  const state = await fetch(url + '/api/state')
  assert.doesNotMatch(await state.text(), /private-env|bad-file|private-argument|mcp-stdio/)
})
