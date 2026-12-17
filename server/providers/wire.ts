/** Only public error messages should leave a provider adapter. */
export class ModelError extends Error {
  override name = 'ModelError'
}

/** The backend completed a response, but it was not a JSON object. */
export class InvalidModelJson extends ModelError {}

/** A model tried to use a function outside the one-call contract. No call was published. */
export class InvalidToolCall extends ModelError {
  constructor() {
    super('Unexpected tool call. Nothing was changed.')
  }
}

/** The provider stopped at the token budget. Partial tool arguments are unusable. */
export class ModelOutputLimit extends ModelError {}

/** Only an output-format failure is eligible for a new selection. Connection,
 * provider and access errors cannot be resolved by changing the format. */
export const malformedChoice = (error: unknown) =>
  error instanceof InvalidToolCall || error instanceof InvalidModelJson || error instanceof ModelOutputLimit

export function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

export function packet(line: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(line)
    if (value && typeof value === 'object' && !Array.isArray(value)) return object(value)
  } catch {
    // Never echo a payload. Some CLIs include account or conversation data in errors.
  }
  throw new ModelError('The model returned an unreadable response. Check the selected provider.')
}

/** Line buffering with an incremental UTF-8 decoder for split tokens and CRLF. */
export async function* lines(input: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let buffer = ''
  for await (const bytes of input) {
    buffer += decoder.decode(bytes, { stream: true })
    if (buffer.length > 4 * 1024 * 1024) throw new ModelError('A model response was too large to read.')
    let start = 0
    let end = buffer.indexOf('\n')
    while (end >= 0) {
      yield buffer.slice(start, end).replace(/\r$/, '')
      start = end + 1
      end = buffer.indexOf('\n', start)
    }
    buffer = buffer.slice(start)
  }
  buffer += decoder.decode()
  if (buffer.length) yield buffer
}

/** OpenAI-compatible servers use SSE, including optional event fields and keepalives. */
export async function* events(input: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  let payload = ''
  for await (const line of lines(input)) {
    if (!line) {
      if (payload) yield payload
      payload = ''
    } else if (line.startsWith('data:')) {
      payload += (payload ? '\n' : '') + line.slice(5).trimStart()
      if (payload.length > 4 * 1024 * 1024) throw new ModelError('A model response was too large to read.')
    }
  }
  if (payload) yield payload
}

export function validName(model: unknown): model is string {
  // Allow namespaces, quantization tags, and local filenames. Never allow CLI flags.
  return (
    typeof model === 'string' &&
    /^[a-z0-9][a-z0-9._:/@+-]{0,199}$/i.test(model) &&
    !model.includes('..') &&
    !model.includes('://')
  )
}

/** Claude exposes a literal [1m] suffix for extended context models. */
export function validModelName(model: unknown, provider: string): model is string {
  return (
    validName(model) ||
    (provider === 'claude' &&
      typeof model === 'string' &&
      model.length <= 200 &&
      model.endsWith('[1m]') &&
      validName(model.slice(0, -4)))
  )
}

export function parseImage(dataUrl: string) {
  const comma = dataUrl.indexOf(',')
  const header = dataUrl.slice(0, comma)
  const data = dataUrl.slice(comma + 1)
  const type = /^data:(image\/(?:jpeg|png|webp));base64$/i.exec(header)?.[1]?.toLowerCase()
  if (!type || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
    throw new ModelError('Attach a PNG, JPEG or WebP image.')
  }
  return { type, data }
}
