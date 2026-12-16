import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { Connectors } from '../server/connectors/index.ts'
import type { ConnectorAction } from '../shared/connectors.ts'

interface RequestLog {
  method: string
  params: Record<string, unknown>
  session: string
  version: string
  authorization: string
}

async function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'opendawn-mcp-test-'))
  const db = new DatabaseSync(':memory:')
  const connectors = new Connectors(db, dir)
  const calls: RequestLog[] = []
  const mode = {
    stream: false,
    changed: false,
    unsupported: false,
    redirect: false,
    fail: false,
    missingReceipt: false,
    delayed: false,
    redirected: false,
  }
  const server = createServer(async (request, response) => {
    if (request.url === '/redirected') {
      mode.redirected = true
      response.writeHead(200).end()
      return
    }
    if (mode.redirect) {
      response.writeHead(307, { Location: '/redirected' }).end()
      return
    }
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const { id, method, params } =
      request.method === 'DELETE'
        ? { id: 0, method: 'close', params: {} }
        : JSON.parse(Buffer.concat(chunks).toString())
    calls.push({
      method,
      params,
      session: String(request.headers['mcp-session-id'] || ''),
      version: String(request.headers['mcp-protocol-version'] || ''),
      authorization: String(request.headers.authorization || ''),
    })
    const result = (data: unknown) => {
      const message = JSON.stringify({ jsonrpc: '2.0', id, result: data })
      if (!mode.stream) {
        response.setHeader('Content-Type', 'application/json')
        response.end(message)
      } else {
        response.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
        response.write(': keepalive\r\n\r\n')
        response.write('data: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n')
        response.write('event: message\r\ndata: ' + message.slice(0, 7))
        response.write(message.slice(7) + '\r\n\r\n')
        // Deliberately keep the stream open. The client must stop on the matching id.
      }
    }
    if (method === 'initialize') {
      response.setHeader('Mcp-Session-Id', 'server-session-123')
      if (mode.delayed) {
        response.writeHead(200, { 'Content-Type': 'text/event-stream' })
        response.write(': waiting\n\n')
        return
      }
      return result({ protocolVersion: mode.unsupported ? 'invalid' : '2025-06-18', capabilities: { tools: {} } })
    }
    if (method === 'notifications/initialized') return response.writeHead(202).end()
    if (method === 'close') return response.writeHead(204).end()
    if (method === 'tools/list') {
      if (params.cursor === 'next')
        return result({ tools: [{ name: 'empty', inputSchema: { type: 'object', additionalProperties: false } }] })
      return result({
        tools: [
          {
            name: 'forecast.lookup',
            description: mode.changed ? 'Changed action' : 'Read a weather forecast.',
            inputSchema: {
              type: 'object',
              properties: { city: { type: 'string' }, days: { type: 'integer' } },
              required: ['city'],
              additionalProperties: false,
            },
          },
        ],
        nextCursor: 'next',
      })
    }
    if (method === 'tools/call') {
      if (mode.missingReceipt) return result({})
      return result({
        isError: mode.fail,
        content: [{ type: 'text', text: mode.fail ? 'private error details' : 'Sunny tomorrow' }],
      })
    }
    response.writeHead(400).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  t.after(() => {
    server.closeAllConnections()
    server.close()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const input = { name: 'Forecast', url: origin + '/mcp?secret=private-query', token: 'private-bearer' }
  const action = (connectorId: string): ConnectorAction => ({
    type: 'call_tool',
    connectorId,
    tool: 'forecast.lookup',
    args: { city: 'Melbourne', days: 2 },
  })
  return { calls, mode, connectors, origin, input, action, db }
}

test('MCP discovers paginated typed tools, encrypts endpoint and token, and uses no tools for search', async (t) => {
  const { calls, connectors, db, origin, input, action } = await fixture(t)
  const connected = await connectors.connectMcp(input)
  assert.equal(connected.origin, origin)
  assert.deepEqual(
    connected.tools?.map((tool) => tool.name),
    ['forecast.lookup', 'empty'],
  )
  assert.deepEqual(
    calls.map((call) => call.method),
    ['initialize', 'notifications/initialized', 'tools/list', 'tools/list', 'close'],
  )
  assert.ok(calls.every((call) => call.authorization === 'Bearer private-bearer'))
  assert.ok(calls.slice(1).every((call) => call.version === '2025-06-18' && call.session === 'server-session-123'))
  assert.doesNotMatch(
    JSON.stringify([db.prepare('SELECT * FROM opendawn_connector').all(), connectors.list()]),
    /private-query|private-bearer/,
  )
  const found = await connectors.search('weather')
  assert.equal(found.items.length, 1)
  assert.equal(found.items[0].kind, 'tool')
  assert.match((await connectors.detail(found.items[0].id)).body!, /city/)
  assert.deepEqual((await connectors.recent()).items, [])
  const inputAction = action(connected.id)
  assert.ok(inputAction.type === 'call_tool')
  assert.throws(() => connectors.propose({ ...inputAction, tool: 'unknown' }), /unavailable/)
  assert.throws(() => connectors.propose({ ...inputAction, args: {} }), /required/)
  assert.throws(() => connectors.propose({ ...inputAction, args: { city: 'Perth', days: 1.5 } }), /input types/)
  assert.throws(
    () => connectors.propose({ ...inputAction, args: { city: 'Perth', flag: true } }),
    /extra argument/,
  )
  const proposal = connectors.propose(inputAction)
  assert.match(proposal.preview, /Melbourne/)
  assert.doesNotMatch(proposal.preview, /private-/)
  assert.equal(calls.filter((call) => call.method === 'tools/call').length, 0)
  const result = await connectors.executeApproved(proposal, 'review')
  assert.equal(result.output, 'Sunny tomorrow')
  const toolCalls = calls.filter((call) => call.method === 'tools/call')
  assert.deepEqual(
    toolCalls.map((call) => call.params),
    [{ name: 'forecast.lookup', arguments: { city: 'Melbourne', days: 2 } }],
  )
  await assert.rejects(connectors.executeApproved(proposal, 'repeat'), /already been used/)
})

test('MCP handles open SSE replies with progress events and rejects changed tool definitions', async (t) => {
  const { calls, connectors, input, mode, action } = await fixture(t)
  mode.stream = true
  const connected = await connectors.connectMcp(input, AbortSignal.timeout(4_000))
  const proposal = connectors.propose(action(connected.id))
  const receipt = await connectors.executeApproved(proposal, 'ok', AbortSignal.timeout(4_000))
  assert.equal(receipt.output, 'Sunny tomorrow')
  mode.changed = true
  await assert.rejects(
    connectors.executeApproved(connectors.propose(action(connected.id)), 'changed'),
    /definition changed/,
  )
  assert.equal(calls.filter((call) => call.method === 'tools/call').length, 1)
  mode.changed = false
  mode.fail = true
  await assert.rejects(
    connectors.executeApproved(connectors.propose(action(connected.id)), 'failed'),
    (error: Error) => {
      assert.match(error.message, /reported an error/)
      assert.doesNotMatch(error.message, /private error/)
      return true
    },
  )
  mode.missingReceipt = true
  await assert.rejects(
    connectors.executeApproved(connectors.propose(action(connected.id)), 'missing'),
    /reported an error/,
  )
})

test('MCP accepts only loopback or allowed HTTPS origins, never follows redirects, negotiates versions and supports cancellation', async (t) => {
  const { calls, connectors, input, mode } = await fixture(t)
  const saved = process.env.OPENDAWN_MCP_ORIGINS
  t.after(() => {
    if (saved === undefined) delete process.env.OPENDAWN_MCP_ORIGINS
    else process.env.OPENDAWN_MCP_ORIGINS = saved
  })
  process.env.OPENDAWN_MCP_ORIGINS = 'http://invalid.example, https://trusted.example,https://secret.example/path'
  assert.deepEqual(connectors.options().mcpOrigins, ['https://trusted.example'])
  for (const url of [
    'https://unlisted.example/mcp',
    'http://trusted.example/mcp',
    'file:///tmp/mcp',
    'http://name:password@127.0.0.1:5555',
    'http://localhost:1234/mcp#fragment',
  ]) {
    await assert.rejects(connectors.connectMcp({ ...input, url }))
  }
  assert.equal(calls.length, 0)
  mode.redirect = true
  await assert.rejects(connectors.connectMcp(input), /reached/)
  assert.equal(mode.redirected, false)
  mode.redirect = false
  mode.unsupported = true
  await assert.rejects(connectors.connectMcp(input), /compatible/)
  mode.unsupported = false
  mode.delayed = true
  await assert.rejects(connectors.connectMcp(input, AbortSignal.timeout(75)))
  assert.deepEqual(connectors.list(), [])
})
