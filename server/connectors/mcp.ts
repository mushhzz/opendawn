import type { McpImport, McpSignInRequest } from '../../shared/mcp.ts'
import { hostedMcp } from '../../shared/mcp-catalog.ts'
import { McpAuth } from './mcp-auth.ts'
import { endpoint, McpImports, type McpConfig, type HttpConfig } from './mcp-config.ts'
import { Stdio } from './mcp-stdio.ts'
export { mcpOrigins } from './mcp-config.ts'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type {
  ActionResult,
  Connector,
  ConnectorAction,
  McpInput,
  McpTool,
  SearchResult,
  SourceItem,
} from '../../shared/connectors.ts'
import {
  basicItem,
  check,
  clip,
  compact,
  ConnectorError,
  matches,
  parseJson,
  readJson,
  record,
  request,
  singleLine,
  snippet,
  stringValue,
  timeout,
} from './common.ts'
import type { ConnectionStore } from './storage.ts'
import { inRange, type Search } from './time.ts'

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26']
const MAX_BYTES = 1024 * 1024

/** Stop reading as soon as the corresponding JSON-RPC response arrives. A stream can stay open. */
async function sse(response: Response, id: number): Promise<Record<string, unknown>> {
  const reader = response.body?.getReader()
  check(reader, 'The tool server returned an empty stream.', 'provider')
  const decoder = new TextDecoder()
  let bytes = 0
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.length
      check(bytes <= MAX_BYTES, 'The tool stream exceeded 1 MiB.', 'oversize')
      buffer += decoder.decode(value, { stream: true })
      for (;;) {
        const boundary = /\r?\n\r?\n/.exec(buffer)
        if (!boundary) break
        const chunk = buffer.slice(0, boundary.index)
        buffer = buffer.slice(boundary.index + boundary[0].length)
        const data = chunk
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n')
        if (!data) continue
        const message = parseJson(data)
        if (message.id === id && !message.method) return message
      }
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  throw new ConnectorError('The tool stream closed before a result arrived.', 'provider')
}

class Http {
  readonly #endpoint: URL
  readonly headers: Record<string, string>
  readonly #signal: AbortSignal

  constructor(config: HttpConfig, signal: AbortSignal) {
    this.#endpoint = endpoint(config.url, config.trustedOrigin)
    this.headers = {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      ...config.headers,
      ...(config.token ? { Authorization: 'Bearer ' + config.token } : {}),
    }
    this.#signal = signal
  }

  async send(data: unknown, id?: number, method?: string) {
    const response = await request(
      this.#endpoint,
      { method: 'POST', headers: this.headers, signal: this.#signal, body: JSON.stringify(data) },
      'MCP server',
    )
    if (id === undefined) {
      await response.body?.cancel().catch(() => {})
      return
    }
    if (method === 'initialize') {
      const session = response.headers.get('Mcp-Session-Id')
      if (session) {
        check(/^[\x21-\x7e]{1,1024}$/.test(session), 'The tool server returned an invalid session.', 'provider')
        this.headers['Mcp-Session-Id'] = session
      }
    }
    return response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')
      ? await sse(response, id)
      : await readJson(response, MAX_BYTES)
  }

  async close() {
    if (!this.headers['Mcp-Session-Id']) return
    const headers = { ...this.headers }
    delete this.headers['Mcp-Session-Id']
    try {
      const response = await request(
        this.#endpoint,
        { method: 'DELETE', headers, signal: timeout(1500) },
        'MCP server',
      )
      await response.body?.cancel().catch(() => {})
    } catch {
      /* Stateful session teardown is optional on the server. Never repeat the tool call. */
    }
  }
}

class Session {
  readonly #transport: Http | Stdio
  readonly #config: McpConfig
  readonly #private: string[]
  #next = 1

  constructor(config: McpConfig, signal?: AbortSignal) {
    this.#config = config
    const deadline = timeout(45_000, signal)
    this.#private = privateValues(config)
    this.#transport = 'command' in config ? new Stdio(config, deadline) : new Http(config, deadline)
  }
  close() {
    return this.#transport.close()
  }

  async rpc(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = this.#next++
    const result = await this.#transport.send({ jsonrpc: '2.0', id, method, params }, id, method)
    check(
      result && result.jsonrpc === '2.0' && result.id === id && record(result.result) && !result.error,
      'The tool server did not confirm ' + method + '.',
      'provider',
    )
    // A misconfigured server can echo a token in a tool description or
    // result. Never add such material to the persistent workspace.
    const serialized = JSON.stringify(result.result)
    check(
      !this.#private.some((v) => serialized.includes(v)),
      'The server returned private connection data. Check the server configuration.',
      'denied',
    )
    return result.result
  }

  async tools(): Promise<McpTool[]> {
    const result = await this.rpc('initialize', {
      protocolVersion: VERSIONS[0],
      capabilities: {},
      clientInfo: { name: 'opendawn', version: '1.0.0' },
    })
    const protocol = stringValue(result.protocolVersion)
    check(
      VERSIONS.includes(protocol) && record(result.capabilities) && record(result.capabilities.tools),
      'This server needs a compatible MCP tools endpoint.',
      'provider',
    )
    if (this.#transport instanceof Http) this.#transport.headers['MCP-Protocol-Version'] = protocol
    await this.#transport.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    const tools = new Map<string, McpTool>()
    let cursor = ''
    for (let page = 0; page < 8; page++) {
      const listing = await this.rpc('tools/list', cursor ? { cursor } : {})
      check(Array.isArray(listing.tools), 'The server did not return a tool list.', 'provider')
      for (const tool of listing.tools) {
        check(
          record(tool) &&
            typeof tool.name === 'string' &&
            /^[A-Za-z0-9_.-]{1,128}$/.test(tool.name) &&
            !tools.has(tool.name) &&
            record(tool.inputSchema) &&
            tool.inputSchema.type === 'object',
          'The server advertised an invalid or duplicate tool.',
          'provider',
        )
        if (record(tool.execution) && tool.execution.taskSupport === 'required') continue
        tools.set(tool.name, {
          name: tool.name,
          description: clip(compact(stringValue(tool.description)), 2000),
          inputSchema: tool.inputSchema,
        })
      }
      cursor = stringValue(listing.nextCursor)
      check(
        tools.size <= 200 && Buffer.byteLength(JSON.stringify([...tools.values()])) <= 512 * 1024,
        'Use a server with up to 200 tools and 512 KiB of tool descriptions.',
        'oversize',
      )
      if (!cursor) break
    }
    check(!cursor && tools.size, 'The server did not provide a complete, compatible tool list.', 'provider')
    const selected = [...tools.values()].filter(
      (t) =>
        (!this.#config.enabledTools || this.#config.enabledTools.includes(t.name)) &&
        !this.#config.disabledTools?.includes(t.name),
    )
    check(selected.length, 'No available tools match the imported tool permissions.', 'denied')
    return selected
  }
}

function privateValues(config: McpConfig): string[] {
  const values =
    'command' in config
      ? [
          ...Object.values(config.env),
          ...config.args.filter((v) => v.length >= 16 && !v.startsWith('/') && !v.startsWith('-')),
        ]
      : [
          config.token,
          config.oauth?.refreshToken,
          config.oauth?.clientSecret,
          ...Object.values(config.headers ?? {}).flatMap((value) => [value, value.replace(/^Bearer\s+/i, '')]),
          ...new URL(config.url).searchParams.values(),
        ]
  return [
    ...new Set(values.filter((x): x is string => !!x && x.length >= 8).map((x) => JSON.stringify(x).slice(1, -1))),
  ]
}

export class Mcp {
  readonly imports = new McpImports()
  readonly auth: McpAuth
  readonly #lifetime = new AbortController()
  readonly #store: ConnectionStore
  readonly #connecting = new Map<string, { signal?: AbortSignal }>()
  constructor(store: ConnectionStore) {
    this.#store = store
    this.auth = new McpAuth(store)
  }
  close() {
    this.imports.reset()
    this.auth.reset()
    this.#lifetime.abort()
  }
  #active(signal?: AbortSignal) {
    const active = this.#lifetime.signal
    return signal ? AbortSignal.any([active, signal]) : active
  }

  async connect(input: McpInput, signal?: AbortSignal): Promise<Connector> {
    const name = singleLine(input?.name, 80, 'server name')
    const url = endpoint(input.url, input.trustedOrigin)
    const token = input.token ? singleLine(input.token, 8192, 'bearer token') : undefined
    check(!token || /^[a-zA-Z0-9._~+/=-]+$/.test(token), 'Enter the bearer token without a prefix.')
    return this.#connect(name, { kind: 'mcp', url: url.href, token, trustedOrigin: input.trustedOrigin }, signal)
  }

  async importServer(input: McpImport, signal?: AbortSignal) {
    const name = singleLine(input.name, 80, 'server name')
    return this.#connect(name, this.imports.take(input), signal)
  }

  offer(input: McpSignInRequest) {
    this.#lifetime.signal.throwIfAborted()
    if (input.source === 'catalog') {
      const entry = hostedMcp.find((e) => e.id === input.provider)
      check(entry, 'Choose an available hosted server.')
      return this.auth.offer(singleLine(input.name ?? entry.name, 80, 'connection name'), {
        kind: 'mcp',
        url: entry.url,
        trustedOrigin: new URL(entry.url).origin,
      })
    }
    const name = singleLine(input.name, 80, 'connection name')
    if (input.source === 'import') {
      const choice = { ...input, consent: 'connect' as const }
      const config = this.imports.forSignIn(choice)
      return this.auth.offer(name, config, () => this.imports.take(choice))
    }
    return this.auth.offer(name, { kind: 'mcp', url: input.url, trustedOrigin: input.trustedOrigin })
  }

  poll(handle: string, signal: AbortSignal) {
    return this.auth.poll(handle, this.#active(signal), (name, config, active) =>
      this.#connect(name, config, active),
    )
  }

  async #connect(name: string, config: McpConfig, signal?: AbortSignal) {
    signal = this.#active(signal)
    signal.throwIfAborted()
    const available = () => !this.#store.list().some((value) => value.kind === 'mcp' && value.name === name)
    const previous = this.#connecting.get(name)
    const duplicate = 'Use a unique server name, or disconnect the existing server first.'
    check((!previous || previous.signal?.aborted) && available(), duplicate)
    const session = new Session(config, signal)
    const attempt = { signal }
    this.#connecting.set(name, attempt)
    try {
      // Finish all asynchronous setup before the final cancellation check and insert.
      const tools = await session.tools().finally(() => session.close())
      signal?.throwIfAborted()
      check(available(), duplicate)
      return this.#store.insert(
        {
          id: randomUUID(),
          name,
          kind: 'mcp',
          sources: ['tool'],
          actions: ['call_tool'],
          origin: 'command' in config ? 'Local process' : new URL(config.url).origin,
          transport: 'command' in config ? 'stdio' : 'http',
          ...('oauth' in config && config.oauth && { oauth: true }),
          tools,
          createdAt: new Date().toISOString(),
        },
        config,
      )
    } finally {
      if (this.#connecting.get(name) === attempt) this.#connecting.delete(name)
    }
  }

  detail(connector: Connector, toolName: string): SourceItem {
    const tool = connector.tools?.find((value) => value.name === toolName)
    check(tool, 'This tool is no longer available.', 'missing')
    return {
      ...basicItem(connector, 'tool', toolName),
      date: connector.createdAt,
      title: toolName,
      snippet: snippet(tool.description),
      tool,
      body: tool.description + '\n\n' + JSON.stringify(tool.inputSchema, null, 2),
    }
  }

  search(connector: Connector, search: Search): SearchResult {
    const items: SourceItem[] = []
    // Never ask a tool server to do work during background checks. Only metadata is searchable.
    if (!search.recent || search.kind === 'tool') {
      for (const tool of connector.tools || []) {
        const item = this.detail(connector, tool.name)
        if (matches(search.query, item) && inRange(item, search)) {
          delete item.body
          items.push(item)
        }
      }
    }
    return { items, errors: [], truncated: false }
  }

  async execute(
    connector: Connector,
    action: Extract<ConnectorAction, { type: 'call_tool' }>,
    signal?: AbortSignal,
  ): Promise<ActionResult> {
    const active = this.#active(signal)
    const secret = await this.auth.current(connector, active)
    let session = new Session(secret, active)
    try {
      const original = connector.tools?.find((value) => value.name === action.tool)
      // A preflight 401 can refresh once. Never retry a tools/call, even
      // when the provider did not acknowledge it.
      let tools: McpTool[]
      try {
        tools = await session.tools()
      } catch (error) {
        if (!(
          error instanceof ConnectorError &&
          error.code === 'unauthorized' &&
          'oauth' in secret &&
          secret.oauth?.refreshToken
        ))
          throw error
        await session.close()
        session = new Session(await this.auth.current(connector, active, secret.token), active)
        tools = await session.tools()
      }
      const current = tools.find((value) => value.name === action.tool)
      check(
        original && current && isDeepStrictEqual(original, current),
        'The tool definition changed. Reconnect and review a new proposal.',
        'denied',
      )
      this.#store.get(connector.id)
      active.throwIfAborted()
      const result = await session.rpc('tools/call', { name: action.tool, arguments: action.args })
      check(
        !result.isError && (Array.isArray(result.content) || record(result.structuredContent)),
        'The tool reported an error. Check the destination before retrying.',
        'provider',
      )
      const text = Array.isArray(result.content)
        ? result.content
            .filter((value) => record(value) && value.type === 'text')
            .map((value) => stringValue(value.text))
            .join('\n')
        : ''
      const output = text || (result.structuredContent ? JSON.stringify(result.structuredContent) : '')
      return {
        message: 'Received a result from ' + action.tool + ' on ' + connector.name + '.',
        output: clip(output, 64 * 1024),
      }
    } finally {
      await session.close()
    }
  }
}
