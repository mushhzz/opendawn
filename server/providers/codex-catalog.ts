import { acceptsEffort, type ModelInfo } from '../../shared/providers.ts'
import { probeCatalog } from './catalog-process.ts'
import { ModelError, object, packet, validName } from './wire.ts'

/** Only public fields enter OpenDawn. The bundled model manifest may also contain
 * long instructions, tool definitions and internal provider settings. */
function label(value: unknown, limit: number) {
  if (typeof value !== 'string' || value.length > limit || !/^[\p{L}\p{N} .,/()+&'’·–—-]+$/u.test(value)) return
  if (
    /(?:\b(?:secret|private|token|password|credentials?|account|api[ _-]?key|system prompt|bearer)\b|(?:sk-|ghp_|github_pat_|AKIA|xox[baprs]-)[\w-]+|[\da-f]{24,}|[a-z\d]{36,})/i.test(
      value,
    )
  )
    return
  return value.trim().replace(/ +/g, ' ') || undefined
}
function project(raw: unknown, bundled: boolean): ModelInfo | undefined {
  const row = object(raw)
  if (
    row.hidden === true ||
    row.isHidden === true ||
    ((bundled || row.visibility !== undefined) && row.visibility !== 'list')
  )
    return
  const id = bundled ? row.slug : (row.model ?? row.id)
  if (!validName(id) || !label(id, 128) || id === 'constructor' || id === 'prototype' || id === 'default') return
  const name = label(bundled ? row.display_name : row.displayName, 80) || id
  const model: ModelInfo = { id, name }
  if (row.isDefault === true) model.isDefault = true
  const description = label(row.description, 180)
  if (description) model.description = description
  const input = bundled ? row.input_modalities : row.inputModalities
  if (Array.isArray(input)) model.supportsImages = input.includes('image')
  const levels = bundled ? row.supported_reasoning_levels : row.supportedReasoningEfforts
  const initial = bundled ? row.default_reasoning_level : row.defaultReasoningEffort
  if (Array.isArray(levels)) {
    const list = new Set<string>()
    for (const row of levels) {
      const level = typeof row === 'string' ? row : bundled ? object(row).effort : object(row).reasoningEffort
      if (acceptsEffort('codex', level)) list.add(level)
    }
    if (list.size) model.efforts = Array.from(list)
    if (typeof initial === 'string' && list.has(initial)) model.defaultEffort = initial
  }
  const tiers = bundled ? row.service_tiers : row.serviceTiers
  if (Array.isArray(tiers))
    model.supportsFastMode = tiers.some((t) => t === 'priority' || object(t).id === 'priority')
  const context = bundled ? row.context_window : row.contextWindow
  if (typeof context === 'number' && Number.isSafeInteger(context) && context >= 1000 && context <= 20_000_000)
    model.contextWindow = context
  return model
}

function unique(rows: unknown[], bundled: boolean) {
  const models = new Map<string, ModelInfo>()
  let hasDefault = false
  for (const row of rows) {
    const item = project(row, bundled)
    if (!item || models.has(item.id)) continue
    if (hasDefault) delete item.isDefault
    if (item.isDefault) hasDefault = true
    models.set(item.id, item)
    if (models.size >= 256) break
  }
  return Array.from(models.values())
}

const isolation = ['-c', 'mcp_servers={}', '-c', 'model_provider="openai"', '-c', 'analytics.enabled=false']
function invalid(): never {
  throw new ModelError('The Codex catalog could not be read.')
}

/** Start an isolated stdio client solely for model/list. No thread, turn,
 * subscription request for generation or file access is requested. */
async function live(cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  return probeCatalog(
    'codex',
    ['--no-daemon', 'app-server', '--listen', 'stdio://', ...isolation],
    cwd,
    env,
    signal,
    async (input, output) => {
      const send = (id: number | undefined, method: string, params: unknown) =>
        input.write(JSON.stringify({ id, method, params }) + '\n')
      const rows: unknown[] = []
      const cursors = new Set<string>()
      let pending = 1,
        complete = false
      send(pending, 'initialize', {
        clientInfo: { name: 'opendawn', title: 'OpenDawn', version: '1.0.0' },
        capabilities: { experimentalApi: false },
      })
      for await (const line of output) {
        if (!line.trim()) continue
        const msg = packet(line)
        if (msg.id === undefined && typeof msg.method === 'string') continue
        if (complete || msg.id !== pending || msg.error || msg.method || !msg.result) invalid()
        const result = object(msg.result)
        let cursor: string | undefined
        if (pending === 1) send(undefined, 'initialized', {})
        else {
          if (!Array.isArray(result.data) || result.data.length > 512) invalid()
          rows.push(...result.data)
          if (result.nextCursor == null || result.nextCursor === '') {
            complete = true
            input.end()
            continue
          }
          const next = result.nextCursor
          if (typeof next !== 'string' || next.length > 2048 || cursors.size >= 11 || cursors.has(next)) invalid()
          cursors.add(next)
          cursor = next
        }
        send(++pending, 'model/list', { includeHidden: false, limit: 50, modelProvider: 'openai', cursor })
      }
      if (!complete) invalid()
      return unique(rows, false)
    },
  )
}

export async function codexCatalog(cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const models = await live(cwd, env, AbortSignal.any([signal, AbortSignal.timeout(3600)]))
  // An empty authenticated catalog is authoritative. Only use the CLI's
  // own bundled suggestions if the RPC was unavailable or incompatible.
  if (models) return { source: 'cli' as const, models }
  const bundled = await probeCatalog(
    'codex',
    ['--no-daemon', ...isolation, 'debug', 'models', '--bundled'],
    cwd,
    env,
    signal,
    async (input, output) => {
      input.end()
      const lines: string[] = []
      for await (const line of output) lines.push(line)
      const entries = packet(lines.join('\n')).models
      if (!Array.isArray(entries) || entries.length > 1024) invalid()
      return unique(entries, true)
    },
  )
  return { source: bundled?.length ? ('bundled' as const) : ('fallback' as const), models: bundled ?? [] }
}
