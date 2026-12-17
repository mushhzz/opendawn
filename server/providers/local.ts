import { createHash } from 'node:crypto'
import { DEFAULT_MODEL, type ModelInfo, type ModelRequest, type ProviderStatus } from '../../shared/providers.ts'
import {
  events,
  InvalidToolCall,
  lines,
  ModelError,
  ModelOutputLimit,
  object,
  packet,
  parseImage,
  validName,
} from './wire.ts'

type LocalId = 'ollama' | 'openai'
type Pin = ModelRequest['localEndpoint']
const offline = {
  ollama: 'Ollama is unavailable. Start Ollama, then refresh the model list.',
  openai: 'Start an OpenAI-compatible server on this computer, then refresh the model list.',
}

function endpoint(provider: LocalId) {
  const value =
    provider === 'ollama'
      ? process.env.OPENDAWN_OLLAMA_URL || 'http://127.0.0.1:11434'
      : process.env.OPENDAWN_OPENAI_BASE_URL || 'http://127.0.0.1:1234/v1'
  const url = URL.parse(value)
  if (
    !url ||
    !['http:', 'https:'].includes(url.protocol) ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new ModelError('Use a loopback URL for the local model server.')
  }
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1'
  return url.href.replace(/\/+$/, '')
}

function fingerprint(provider: LocalId, base: string, model: string) {
  return createHash('sha256')
    .update(JSON.stringify([provider, base, model]))
    .digest('hex')
}

/** Reuse the adapter's exact loopback validation and canonicalization. Never
 * expose the base path. Local proxies sometimes put credentials in it. */
export function localEndpoint(provider: LocalId, model: string) {
  const base = endpoint(provider)
  if (
    !localName(model) ||
    /(?:^|[.:/@_+-])(?:cloud|hosted|remote)(?:$|[.:/@_+-])/i.test(model) ||
    /[?#]/.test(base)
  )
    throw new ModelError('Choose a named model on a local server for work memory.')
  return { origin: new URL(base).origin, fingerprint: fingerprint(provider, base, model) }
}

function assertEndpoint(provider: LocalId, base: string, model: unknown, pin: Pin) {
  if (pin === undefined) return
  if (
    !localName(model) ||
    pin.fingerprint !== fingerprint(provider, base, model) ||
    (pin.allowed && !pin.allowed())
  )
    throw new ModelError('The trusted local endpoint or model changed. Review work memory access again.')
}

async function request(
  provider: LocalId,
  path: string,
  signal: AbortSignal,
  body?: unknown,
  pin?: Pin,
): Promise<ReadableStream<Uint8Array>> {
  const base = endpoint(provider)
  if (pin !== undefined) assertEndpoint(provider, base, object(body).model, pin)
  const url = base + path
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (provider === 'openai' && process.env.OPENDAWN_OPENAI_API_KEY) {
    headers.Authorization = 'Bearer ' + process.env.OPENDAWN_OPENAI_API_KEY
  }
  let response: Response
  try {
    response = await fetch(url, {
      signal,
      redirect: 'error',
      headers,
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    })
  } catch {
    signal.throwIfAborted()
    throw new ModelError(offline[provider])
  }
  if (!response.ok || !response.body) {
    // Local OpenAI-compatible servers vary in support for constrained JSON
    // and Qwen's template. Only remove an explicitly rejected option before
    // generation. Never replay a stream, a tool result, or an unrelated error.
    if (
      provider === 'openai' &&
      path === '/chat/completions' &&
      response.body &&
      [400, 422].includes(response.status)
    ) {
      const options = object(body)
      const template = !!options.chat_template_kwargs
      const schema = object(options.response_format).type === 'json_schema'
      if (schema || template) {
        let reason = ''
        for await (const chunk of response.body) {
          reason += Buffer.from(chunk).toString('utf8')
          if (reason.length > 8192) break
        }
        signal.throwIfAborted()
        if (template && /chat_template_kwargs|enable_thinking/i.test(reason)) {
          const { chat_template_kwargs, ...plain } = options
          return request(provider, path, signal, plain, pin)
        }
        if (schema && /json[_ -]schema|response_format/i.test(reason))
          return request(provider, path, signal, { ...options, response_format: { type: 'json_object' } }, pin)
      } else await response.body.cancel()
      throw new ModelError('The model rejected this request. Check its context size, image and JSON support.')
    }
    // Some local Ollama backends reject format before generation. Only retry
    // that specific refusal on the same loopback server. streamModel still
    // requires valid JSON and the caller still validates its schema.
    if (
      provider === 'ollama' &&
      path === '/api/chat' &&
      response.status === 501 &&
      response.body &&
      object(body).format
    ) {
      for await (const line of lines(response.body)) {
        if (packet(line).error === 'structured output is unavailable') {
          signal.throwIfAborted()
          const { format, ...plain } = object(body)
          return request(provider, path, signal, plain, pin)
        }
        break
      }
    } else await response.body?.cancel()
    if ([401, 403].includes(response.status))
      throw new ModelError('The local model server denied access. Check its authentication settings.')
    if (response.status === 404)
      throw new ModelError('The selected model or endpoint is unavailable. Refresh the model list.')
    if (response.status === 400 || response.status === 422)
      throw new ModelError('The model rejected this request. Check its context size, image and JSON support.')
    throw new ModelError(
      'Local inference failed (HTTP ' + response.status + '). Check the model server and available memory.',
    )
  }
  return response.body
}

async function metadata(provider: LocalId, path: string, signal: AbortSignal, body?: unknown, pin?: Pin) {
  const stream = await request(provider, path, signal, body, pin)
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of stream) {
    total += chunk.byteLength
    if (total > 8 * 1024 * 1024) throw new ModelError('The local server returned too much model metadata.')
    chunks.push(chunk)
  }
  return packet(Buffer.concat(chunks).toString('utf8'))
}

// Ollama can proxy requests to a cloud model, even through a local alias.
// Check both tags and /api/show before sending any conversation content.
function remote(info: Record<string, unknown>) {
  return Boolean(
    info.remote_host ||
    info.remote_model ||
    info.cloud ||
    info.remote ||
    object(info.details).remote_host ||
    object(info.details).remote_model,
  )
}

function localName(value: unknown): value is string {
  return validName(value) && !/(^|[:/-])cloud($|[:/-])/i.test(value)
}

async function catalog(id: LocalId, signal: AbortSignal) {
  const data = await metadata(id, id === 'ollama' ? '/api/tags' : '/models', signal)
  const entries = id === 'ollama' ? data.models : data.data
  if (!Array.isArray(entries))
    throw new ModelError('The local server did not return a model list. Check its base URL.')
  const models: string[] = []
  const modelInfo: ModelInfo[] = []
  for (const item of entries) {
    const entry = object(item)
    const name = id === 'ollama' ? entry.model || entry.name : entry.id
    const caps = entry.capabilities
    if (
      localName(name) &&
      !remote(entry) &&
      !models.includes(name) &&
      (!Array.isArray(caps) || !caps.length || caps.includes('completion') || id === 'openai')
    ) {
      models.push(name)
      const info: ModelInfo = { id: name, name }
      // Some local servers return capabilities in the listing. Never load
      // each model or guess a context window from its family name.
      if (Array.isArray(caps) && caps.length)
        info.supportsImages = caps.includes('vision') || caps.includes('image')
      const context = entry.context_length ?? entry.max_context_length ?? entry.context_window
      if (typeof context === 'number' && Number.isSafeInteger(context) && context >= 1000 && context <= 20_000_000)
        info.contextWindow = context
      if (id === 'ollama') {
        const options = thinkingOptions(entry)
        if (options.length > 1) info.thinkingOptions = options
        const details = object(entry.details)
        const description = [details.parameter_size, details.quantization_level]
          .filter((s) => typeof s === 'string' && /^[a-z0-9._+-]{1,20}$/i.test(s))
          .join(' · ')
        if (description) info.description = description
      }
      modelInfo.push(info)
    }
  }
  return { models, modelInfo }
}

function preferred(id: LocalId, models: string[]) {
  if (id === 'ollama' && models.includes(DEFAULT_MODEL.model)) return DEFAULT_MODEL.model
  return models[0] || ''
}

const requestedContext = 32768
function contextLimit(raw: Record<string, unknown>) {
  const info = object(raw.model_info)
  const family = info['general.architecture']
  const max =
    typeof family === 'string'
      ? info[family + '.context_length']
      : Object.entries(info).find(([key]) => key.endsWith('.context_length'))?.[1]
  if (typeof max === 'number' && Number.isSafeInteger(max) && max >= 1000 && max <= 20_000_000) return max
}
function thinkingOptions(raw: Record<string, unknown>): (string | boolean)[] {
  const values = object(raw.thinking).values
  if (Array.isArray(values)) {
    return Array.from(
      new Set(
        values.filter(
          (v): v is string | boolean =>
            typeof v === 'boolean' || (typeof v === 'string' && /^[a-z][a-z0-9_+-]{0,31}$/i.test(v)),
        ),
      ),
    ).slice(0, 16)
  }
  // Older Ollama versions only expose the boolean capability.
  return Array.isArray(raw.capabilities) && raw.capabilities.includes('thinking') ? [false, true] : []
}

/** Tags often omit modalities and thinking controls. Ask for local model
 * metadata only, with bounded parallelism and a shared time budget. */
async function installedInfo(items: ModelInfo[]) {
  const signal = AbortSignal.timeout(1500)
  const skip = new Set<ModelInfo>()
  let next = 0
  async function inspect() {
    while (next < items.length && !signal.aborted) {
      const item = items[next++]
      if (item.supportsImages !== undefined && !item.thinkingOptions) continue
      try {
        const raw = await metadata('ollama', '/api/show', signal, { model: item.id })
        const caps = raw.capabilities
        if (
          remote(raw) ||
          (Array.isArray(caps) &&
            !caps.includes('completion') &&
            (caps.includes('embedding') || caps.includes('rerank')))
        ) {
          skip.add(item)
          continue
        }
        if (Array.isArray(caps) && caps.length) item.supportsImages = caps.includes('vision')
        const limit = contextLimit(raw)
        if (limit) item.contextWindow = limit
        item.requestedContext = Math.min(limit ?? requestedContext, requestedContext)
        const options = thinkingOptions(raw)
        if (options.length > 1) item.thinkingOptions = options
      } catch {
        // A partial listing is still usable. Generation rechecks /show.
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, items.length) }, inspect))
  return items.filter((m) => !skip.has(m))
}

export async function localStatus(id: LocalId, includeDetails = false): Promise<ProviderStatus> {
  const base: ProviderStatus = {
    id,
    name: id === 'ollama' ? 'Ollama' : 'OpenAI-compatible',
    available: false,
    models: [],
    defaultModel: '',
    local: true,
    supportsImages: true,
    detail: offline[id],
  }
  try {
    const result = await catalog(id, AbortSignal.timeout(2500))
    const modelInfo = id === 'ollama' && includeDetails ? await installedInfo(result.modelInfo) : result.modelInfo
    const models = modelInfo.map((m) => m.id)
    const available = models.length > 0
    return {
      ...base,
      available,
      models,
      modelInfo,
      catalogSource: 'endpoint',
      defaultModel: preferred(id, models),
      detail: available
        ? 'Runs on this computer'
        : id === 'ollama'
          ? 'Install a local model with ollama pull ' + DEFAULT_MODEL.model
          : 'Load a chat model on the local server, then refresh.',
    }
  } catch (error) {
    return error instanceof ModelError ? { ...base, detail: error.message } : base
  }
}

function answerLimit(reason: unknown) {
  if (reason === 'length' || reason === 'max_tokens') {
    throw new ModelOutputLimit('The model reached its output limit. Try requesting a shorter response.')
  }
}

async function* ollama(requestData: ModelRequest, model: string, signal: AbortSignal) {
  const { messages, system, responseFormat, maxTokens } = requestData
  const info = await metadata('ollama', '/api/show', signal, { model }, requestData.localEndpoint)
  if (remote(info)) throw new ModelError('Choose an installed, offline Ollama model.')
  const caps = info.capabilities
  const choices = thinkingOptions(info)
  const override = requestData.config.ollamaThinking
  if (override !== undefined && !choices.includes(override))
    throw new ModelError('The model’s thinking options changed. Refresh Models and choose again.')
  if (
    Array.isArray(caps) &&
    !caps.includes('completion') &&
    (caps.includes('embedding') || caps.includes('rerank'))
  )
    throw new ModelError('Choose a chat model in Settings.')
  if (Array.isArray(caps) && caps.length && !caps.includes('vision') && messages.some((m) => m.images?.length)) {
    throw new ModelError('Choose a vision model to read images.')
  }
  const tools = Array.isArray(caps) && caps.includes('tools') ? requestData.tools : undefined
  let selected: NonNullable<ModelRequest['tools']>[number] | undefined
  let call: unknown
  const body = {
    ...(tools && { tools: tools.map((t) => ({ type: 'function', function: t.definition })) }),
    model,
    stream: true,
    ...(choices.length ? { think: override ?? requestData.thinking ?? false } : {}),
    ...(responseFormat === 'json' ? { format: requestData.jsonSchema ?? 'json' } : {}),
    options: {
      num_ctx: Math.min(requestedContext, contextLimit(info) ?? requestedContext),
      num_predict: maxTokens ?? 4096,
      temperature: responseFormat === 'json' ? 0.1 : 0.5,
    },
    messages: [
      { role: 'system', content: system },
      ...messages.map(({ role, content, images }) => ({
        role,
        content,
        ...(images?.length ? { images: images.map((image) => parseImage(image).data) } : {}),
      })),
    ],
  }
  const stream = await request('ollama', '/api/chat', signal, body, requestData.localEndpoint)
  for await (const line of lines(stream)) {
    if (!line.trim()) continue
    const chunk = packet(line)
    if (chunk.error) throw new ModelError('Ollama stopped generation. Check the model and available memory.')
    const { content: text, tool_calls: calls } = object(chunk.message)
    if (calls != null && !Array.isArray(calls)) throw new InvalidToolCall()
    if (Array.isArray(calls) && calls.length) {
      const fn = object(object(calls[0]).function)
      selected = tools?.find((t) => t.definition.name === fn.name)
      if (
        !selected ||
        calls.length !== 1 ||
        call !== undefined ||
        !fn.arguments ||
        typeof fn.arguments !== 'object' ||
        Array.isArray(fn.arguments)
      )
        throw new InvalidToolCall()
      call = fn.arguments
    }
    if (typeof text === 'string' && text) yield text
    if (chunk.done === true) {
      answerLimit(chunk.done_reason)
      if (selected && call !== undefined) selected.call = call
      return
    }
  }
  throw new ModelError('Ollama disconnected before finishing its response.')
}

async function* openai(requestData: ModelRequest, model: string, signal: AbortSignal) {
  const { messages, system, responseFormat, maxTokens } = requestData
  const tools = requestData.tools
  let name = '',
    args = ''
  let pending = false
  const body = {
    ...(requestData.thinking === false &&
      /(?:^|[/:._-])qwen/i.test(model) && { chat_template_kwargs: { enable_thinking: false } }),
    ...(tools && {
      tools: tools.map((t) => ({ type: 'function', function: t.definition })),
      parallel_tool_calls: false,
    }),
    model,
    stream: true,
    max_tokens: maxTokens ?? 4096,
    ...(responseFormat === 'json' && {
      response_format: requestData.jsonSchema
        ? {
            type: 'json_schema',
            json_schema: { name: 'opendawn', strict: true, schema: requestData.jsonSchema },
          }
        : { type: 'json_object' },
      temperature: 0.1,
    }),
    messages: [
      { role: 'system', content: system },
      ...messages.map(({ role, content, images }) => ({
        role,
        content: !images?.length
          ? content
          : [{ type: 'text', text: content }, ...images.map((url) => ({ type: 'image_url', image_url: { url } }))],
      })),
    ],
  }
  const stream = await request('openai', '/chat/completions', signal, body, requestData.localEndpoint)
  for await (const payload of events(stream)) {
    if (payload.trim() === '[DONE]') {
      if (pending) throw new InvalidToolCall()
      return
    }
    const chunk = packet(payload)
    if (chunk.error) throw new ModelError('The local server stopped generation. Check the selected model.')
    const choice = object(Array.isArray(chunk.choices) ? chunk.choices[0] : undefined)
    const delta = object(choice.delta)
    if (typeof delta.content === 'string' && delta.content) yield delta.content
    if (delta.tool_calls != null && !Array.isArray(delta.tool_calls)) throw new InvalidToolCall()
    if (Array.isArray(delta.tool_calls)) {
      if (delta.tool_calls.length > 1) throw new InvalidToolCall()
      for (const part of delta.tool_calls) {
        const call = object(part)
        const fn = object(call.function)
        if (
          !tools ||
          call.index !== 0 ||
          (fn.name != null && typeof fn.name !== 'string') ||
          (fn.arguments != null && typeof fn.arguments !== 'string')
        )
          throw new InvalidToolCall()
        pending = true
        if (typeof fn.name === 'string') name += fn.name
        if (typeof fn.arguments === 'string') args += fn.arguments
        if (name.length > 128 || args.length > 4096) throw new InvalidToolCall()
      }
    }
    if (choice.finish_reason === 'tool_calls' || (choice.finish_reason === 'stop' && pending)) {
      const tool = tools?.find((t) => t.definition.name === name)
      if (!tool) throw new InvalidToolCall()
      try {
        tool.call = packet(args)
      } catch {
        throw new InvalidToolCall()
      }
      return
    }
    if (choice.finish_reason === 'stop') return
    answerLimit(choice.finish_reason)
    if (choice.finish_reason) throw new ModelError('The local server ended the response unexpectedly.')
  }
  throw new ModelError('The local server disconnected before finishing its response.')
}

export async function* localStream(id: LocalId, data: ModelRequest, signal: AbortSignal) {
  // Scope the model before discovery. Recheck on each POST, including
  // template fallbacks, because grants can change while awaiting metadata.
  if (data.localEndpoint !== undefined) {
    if (id !== data.config.provider) throw new ModelError('Choose the trusted local model again.')
    data = { ...data, config: { ...data.config }, localEndpoint: { ...data.localEndpoint } }
    assertEndpoint(id, endpoint(id), data.config.model, data.localEndpoint)
  }
  const { models } = await catalog(id, signal)
  const model = data.config.model || preferred(id, models)
  if (!model || !models.includes(model)) {
    throw new ModelError(
      id === 'ollama'
        ? 'Choose an installed, offline Ollama model. To install the default, run ollama pull ' +
            DEFAULT_MODEL.model +
            '.'
        : 'Choose an available chat model on your local server.',
    )
  }
  yield* id === 'ollama' ? ollama(data, model, signal) : openai(data, model, signal)
}
