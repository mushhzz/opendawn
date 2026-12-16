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
const LOCAL = ['127.0.0.1', 'localhost', '[::1]']
const MAX_BYTES = 1024 * 1024

export function mcpOrigins(): string[] {
  const origins = new Set<string>()
  for (const value of (process.env.OPENDAWN_MCP_ORIGINS || '').split(',')) {
    const url = URL.parse(value.trim())
    if (
      url?.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash
    ) {
      origins.add(url.origin)
    }
  }
  return [...origins]
}

function endpoint(input: string): URL {
  const url = URL.parse(singleLine(input, 2048, 'server URL'))
  check(
    url && !url.username && !url.password && !url.hash && ['http:', 'https:'].includes(url.protocol),
    'Use an HTTP or HTTPS endpoint without embedded credentials or a fragment.',
  )
  check(
    LOCAL.includes(url.hostname) || mcpOrigins().includes(url.origin),
    'Use a loopback server or add its trusted HTTPS origin to OPENDAWN_MCP_ORIGINS.',
    'denied',
  )
  return url
}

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

class Session {
  readonly #endpoint: URL
  readonly #headers: Record<string, string>
  readonly #signal: AbortSignal
  #next = 1

  constructor(url: string, token?: string, signal?: AbortSignal) {
    this.#endpoint = endpoint(url)
    this.#headers = {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    }
    this.#signal = timeout(45_000, signal)
  }

  async #post(data: unknown) {
    return request(
      this.#endpoint,
      { method: 'POST', headers: this.#headers, signal: this.#signal, body: JSON.stringify(data) },
      'MCP server',
    )
  }

  async rpc(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = this.#next++
    const response = await this.#post({ jsonrpc: '2.0', id, method, params })
    if (method === 'initialize') {
      const session = response.headers.get('Mcp-Session-Id')
      if (session) {
        check(/^[\x21-\x7e]{1,1024}$/.test(session), 'The tool server returned an invalid session.', 'provider')
        this.#headers['Mcp-Session-Id'] = session
      }
    }
    const result = response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')
      ? await sse(response, id)
      : await readJson(response, MAX_BYTES)
    check(
      result.jsonrpc === '2.0' && result.id === id && record(result.result) && !result.error,
      'The tool server did not confirm ' + method + '.',
      'provider',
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
      'This server needs a compatible Streamable HTTP tools endpoint.',
      'provider',
    )
    this.#headers['MCP-Protocol-Version'] = protocol
    const notification = await this.#post({ jsonrpc: '2.0', method: 'notifications/initialized' })
    await notification.body?.cancel().catch(() => {})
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
    return [...tools.values()]
  }

  async close() {
    if (!this.#headers['Mcp-Session-Id']) return
    try {
      const response = await request(
        this.#endpoint,
        { method: 'DELETE', headers: this.#headers, signal: timeout(1500) },
        'MCP server',
      )
      await response.body?.cancel().catch(() => {})
    } catch {
      /* Stateful session teardown is optional on the server. Never repeat the tool call. */
    }
  }
}

export class Mcp {
  readonly #store: ConnectionStore
  readonly #connecting = new Map<string, { signal?: AbortSignal }>()
  constructor(store: ConnectionStore) {
    this.#store = store
  }

  async connect(input: McpInput, signal?: AbortSignal): Promise<Connector> {
    const name = singleLine(input?.name, 80, 'server name')
    const url = endpoint(input.url)
    const token = input.token ? singleLine(input.token, 8192, 'bearer token') : undefined
    check(!token || /^[a-zA-Z0-9._~+/=-]+$/.test(token), 'Enter the bearer token without a prefix.')
    const available = () => !this.#store.list().some((value) => value.kind === 'mcp' && value.name === name)
    const previous = this.#connecting.get(name)
    const duplicate = 'Use a unique server name, or disconnect the existing server first.'
    check((!previous || previous.signal?.aborted) && available(), duplicate)
    const session = new Session(url.href, token, signal)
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
          origin: url.origin,
          tools,
          createdAt: new Date().toISOString(),
        },
        { kind: 'mcp', url: url.href, token },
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
    const secret = this.#store.secret(connector, 'mcp')
    const session = new Session(secret.url, secret.token, signal)
    try {
      const original = connector.tools?.find((value) => value.name === action.tool)
      const current = (await session.tools()).find((value) => value.name === action.tool)
      check(
        original && current && isDeepStrictEqual(original, current),
        'The tool definition changed. Reconnect and review a new proposal.',
        'denied',
      )
      this.#store.get(connector.id)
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
