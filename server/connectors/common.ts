import type { Connector, SourceItem } from '../../shared/connectors.ts'

export type ConnectorErrorCode =
  | 'invalid'
  | 'missing'
  | 'denied'
  | 'unauthorized'
  | 'offline'
  | 'oversize'
  | 'duplicate'
  | 'provider'
  | 'cancelled'

/** Public error text is written here, never copied from credentials, file contents or HTTP error bodies. */
export class ConnectorError extends Error {
  readonly code: ConnectorErrorCode
  constructor(message: string, code: ConnectorErrorCode = 'invalid') {
    super(message)
    this.name = 'ConnectorError'
    this.code = code
  }
}

export function check(
  condition: unknown,
  message: string,
  code: ConnectorErrorCode = 'invalid',
): asserts condition {
  if (!condition) throw new ConnectorError(message, code)
}

export function describe(error: unknown): string {
  return error instanceof ConnectorError
    ? error.message
    : 'Unable to read this connection. Check access and try again.'
}

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function singleLine(value: unknown, limit: number, label: string): string {
  check(
    typeof value === 'string' &&
      value.trim() &&
      value.length <= limit &&
      !/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(value),
    'Enter a valid ' + label + ' on one line (up to ' + limit + ' characters).',
  )
  return value.trim()
}

export function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function clip(value: string, limit = 240): string {
  if (value.length <= limit) return value
  return (
    value
      .slice(0, limit - 1)
      .replace(/[\uD800-\uDBFF]$/, '')
      .trimEnd() + '…'
  )
}

export function compact(value: string): string {
  return value.replace(/[\p{Cc}\p{Bidi_Control}\s]+/gu, ' ').trim()
}

export function snippet(value: string): string {
  return clip(compact(value), 320)
}

/** Plain text for model context and search. The desktop mail reader has a separate, restricted view. */
export function plain(value: string): string {
  return value
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<(?:br|\/p|\/div|\/li)\b[^>]*>/gi, '\n')
    .replace(/<[^>]{0,4096}>/g, '')
    .replace(/&(?:nbsp|#160);/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#(?:39|x27);/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/[\t ]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function matches(query: string, item: SourceItem): boolean {
  if (!query) return true
  const normalize = (value: string) =>
    value
      .toLowerCase()
      .normalize('NFKD')
      .replace(/\p{Mark}/gu, '')
  const text = normalize(
    [
      item.title,
      item.path,
      item.body || item.snippet,
      item.from,
      item.to?.join(' '),
      item.location,
      item.attendees?.join(' '),
      item.source,
    ].join(' '),
  )
  return normalize(query)
    .split(/\s+/)
    .every((token) => text.includes(token))
}

export function basicItem(
  connector: Connector,
  kind: SourceItem['kind'],
  key: string,
): Pick<SourceItem, 'connectorId' | 'kind' | 'source' | 'id'> {
  // The engine signs this provider key before returning it to the client.
  return { connectorId: connector.id, kind, id: key, source: connector.name }
}

export function timeout(ms: number, signal?: AbortSignal): AbortSignal {
  const deadline = AbortSignal.timeout(ms)
  return signal ? AbortSignal.any([signal, deadline]) : deadline
}

export async function request(url: string | URL, init: RequestInit, service: string): Promise<Response> {
  init.signal?.throwIfAborted()
  let response: Response
  try {
    response = await fetch(url, { ...init, redirect: 'error' })
  } catch {
    if (init.signal?.aborted && init.signal.reason?.name !== 'TimeoutError') init.signal.throwIfAborted()
    throw new ConnectorError(service + ' could not be reached. Check your connection.', 'offline')
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    if (response.status === 401 || response.status === 403) {
      throw new ConnectorError(
        service + ' denied access. Check permissions or reconnect.',
        response.status === 401 ? 'unauthorized' : 'denied',
      )
    }
    if (response.status === 404)
      throw new ConnectorError(service + ' could not find the requested item.', 'missing')
    if (response.status === 429)
      throw new ConnectorError(service + ' reached its request limit. Try again later.', 'provider')
    throw new ConnectorError(service + ' request failed (HTTP ' + response.status + ').', 'provider')
  }
  return response
}

export async function readBytes(response: Response, maxBytes: number): Promise<Buffer> {
  const reader = response.body?.getReader()
  check(reader, 'The service returned an empty response.', 'provider')
  const chunks: Buffer[] = []
  let bytes = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.length
      check(bytes <= maxBytes, 'This response is too large to load.', 'oversize')
      chunks.push(Buffer.from(value))
    }
    return Buffer.concat(chunks, bytes)
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export async function readBody(response: Response, maxBytes = 1024 * 1024): Promise<string> {
  return (await readBytes(response, maxBytes)).toString('utf8')
}

export function parseJson(body: string): Record<string, unknown> {
  let result: unknown
  try {
    result = JSON.parse(body)
  } catch {
    /* handled below */
  }
  check(record(result), 'The service returned an invalid response.', 'provider')
  return result
}

export async function readJson(response: Response, maxBytes?: number): Promise<Record<string, unknown>> {
  return parseJson(await readBody(response, maxBytes))
}

export async function pool<T>(values: T[], concurrency: number, work: (value: T) => Promise<void>): Promise<void> {
  let next = 0
  async function consume() {
    while (next < values.length) {
      const item = values[next++]!
      await work(item)
    }
  }
  await Promise.all(Array.from({ length: Math.min(values.length, concurrency) }, consume))
}
