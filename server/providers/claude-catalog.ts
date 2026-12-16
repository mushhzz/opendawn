import { probeCatalog } from './catalog-process.ts'
import { randomUUID } from 'node:crypto'
import type { ModelInfo } from '../../shared/providers.ts'
import { object, packet } from './wire.ts'

// Claude Code's SDK control protocol. "initialize" returns the picker rows
// before a turn starts. Never send a prompt, session ID or tool request.
const args = [
  '--safe-mode',
  '--strict-mcp-config',
  '--setting-sources',
  'user',
  '--print',
  '--tools',
  '',
  '--disable-slash-commands',
  '--permission-mode',
  'dontAsk',
  '--permission-prompts',
  'none',
  '--no-chrome',
  '--prompt-suggestions',
  'false',
  '--no-session-persistence',
  '--input-format',
  'stream-json',
  '--output-format',
  'stream-json',
  '--verbose',
]
const efforts = ['low', 'medium', 'high', 'xhigh', 'max']
const privateText =
  /(?:(?:^|[^a-z\d])(?:private|credentials?|password|secret|token|authorization|bearer|oauth|cookies?|account|session|api[ _-]?key|system[ _-]prompt)(?:$|[^a-z\d])|(?:sk-|ghp_|github_pat_|AKIA|xox[baprs]-)[\w-]+|[\da-f]{24,}|[a-z\d]{36,}|\b[\w-]+\.[a-z]{2,}\b)/i

function modelId(value: unknown) {
  return typeof value === 'string' &&
    value.length <= 128 &&
    /^[a-z][a-z0-9]*(?:[-_.][a-z0-9]+)*(?:\[1m\])?$/.test(value) &&
    !privateText.test(value) &&
    value !== 'constructor' &&
    value !== 'prototype'
    ? value
    : undefined
}

function human(value: unknown, limit: number) {
  if (
    typeof value !== 'string' ||
    value.length > limit ||
    privateText.test(value) ||
    !/^[\p{L}\p{N} .,()+&'’·–—\[\]-]+$/u.test(value)
  )
    return
  return value.trim().replace(/ +/g, ' ') || undefined
}

// Keep the alias as the runnable value. Derive a versioned label only for
// the two standard Claude ID shapes, with an optional date or context suffix.
function versionName(value: string) {
  const model = value.replace(/\[1m\]$/, '').replace(/-\d{8}$/, '')
  const modern = model.match(/^claude-([a-z]+)-(\d{1,2})(?:[-.](\d{1,2}))?$/)
  const legacy = model.match(/^claude-(\d{1,2})(?:[-.](\d{1,2}))?-([a-z]+)$/)
  const family = modern?.[1] || legacy?.[3]
  if (!family) return
  const version = modern ? modern.slice(2) : legacy!.slice(1, 3)
  return family[0].toUpperCase() + family.slice(1) + ' ' + version.filter(Boolean).join('.')
}

function model(row: Record<string, unknown>): ModelInfo | undefined {
  const id = modelId(row.value)
  if (!id) return
  const resolvedModel = modelId(row.resolvedModel)
  const version = versionName(resolvedModel ?? id)
  const display = human(row.displayName, 80)
  const name = id === 'default' && version ? 'Default · ' + version : (version ?? display ?? id)
  const output: ModelInfo = { id, name }
  if (resolvedModel) output.resolvedModel = resolvedModel
  if (id === 'default' || row.isDefault === true) output.isDefault = true

  // An SDK description may contain API rates. The signed-in account may
  // use a subscription, so only keep the short capability description.
  if (typeof row.description === 'string' && row.description.length <= 512 && id !== 'default') {
    const parts = row.description.split(/\s*[·•]\s*/)
    if (parts[0] === version || parts[0] === display) parts.shift()
    const description = human(parts[0], 160)
    if (description && !/\b(?:pricing|price|costs?|usd|mtok|credits?)\b/i.test(description))
      output.description = description
  }
  if (typeof row.supportsImages === 'boolean') output.supportsImages = row.supportsImages
  if (typeof row.supportsFastMode === 'boolean') output.supportsFastMode = row.supportsFastMode
  if (typeof row.supportsAdaptiveThinking === 'boolean')
    output.supportsAdaptiveThinking = row.supportsAdaptiveThinking
  const window = row.contextWindow ?? row.contextWindowTokens
  if (typeof window === 'number' && Number.isSafeInteger(window) && window >= 1000 && window <= 20_000_000)
    output.contextWindow = window
  else if (id.endsWith('[1m]') || resolvedModel?.endsWith('[1m]')) output.contextWindow = 1_000_000

  const levels = row.supportedEffortLevels
  if ((row.supportsEffort === undefined || row.supportsEffort === true) && Array.isArray(levels)) {
    const available = efforts.filter((level) => levels.includes(level))
    if (available.length) output.efforts = available
    const initial = row.defaultEffort ?? row.defaultEffortLevel
    if (typeof initial === 'string' && available.includes(initial)) output.defaultEffort = initial
  }
  return output
}

function catalog(lines: string[], id: string) {
  let found: ModelInfo[] | undefined
  for (const line of lines) {
    if (!line.trim()) continue
    const event = packet(line)
    if (event.type === 'system') {
      for (const tools of [event.tools, event.mcp_servers])
        if (tools !== undefined && (!Array.isArray(tools) || tools.length)) return []
      continue
    }
    if (event.type !== 'control_response') return []
    const response = object(event.response)
    if (response.request_id !== id) continue
    if (found || response.subtype !== 'success') return []
    const entries = object(response.response).models
    if (!Array.isArray(entries) || entries.length > 512) return []
    const unique = new Map<string, ModelInfo>()
    for (const value of entries) {
      const item = model(object(value))
      if (item && !unique.has(item.id)) unique.set(item.id, item)
      if (unique.size === 100) break
    }
    found = [...unique.values()]
    const chosen = unique.get('default') ?? found.find((item) => item.isDefault)
    for (const item of found) if (item !== chosen) delete item.isDefault
  }
  return found ?? []
}

/** Caller checks first-party sign-in and owns the empty working directory.
 * Discovery is one bounded subprocess. Ignore stderr, including auth errors.
 * No raw CLI data survives the call or becomes part of a provider error. */
export async function claudeCatalog(
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<ModelInfo[]> {
  const id = randomUUID()
  return (
    (await probeCatalog('claude', args, cwd, env, signal, async (input, output) => {
      input.end(
        JSON.stringify({
          type: 'control_request',
          request_id: id,
          request: { subtype: 'initialize', hooks: {}, agents: {}, skills: [] },
        }) + '\n',
      )
      const lines: string[] = []
      for await (const line of output) lines.push(line)
      return catalog(lines, id)
    })) ?? []
  )
}
