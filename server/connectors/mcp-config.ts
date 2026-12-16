import { randomUUID } from 'node:crypto'
import { constants, closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { parse as toml } from 'smol-toml'
import type { McpCandidate, McpImport, McpPreview, McpScan } from '../../shared/mcp.ts'
import { check, ConnectorError, record, singleLine } from './common.ts'

interface Settings {
  kind: 'mcp'
  enabledTools?: string[]
  disabledTools?: string[]
}

export interface HttpConfig extends Settings {
  url: string
  token?: string
  headers?: Record<string, string>
  trustedOrigin?: string
  oauth?: import('./mcp-oauth.ts').McpGrant
}

export interface CommandConfig extends Settings {
  command: string
  args: string[]
  env: Record<string, string>
  cwd: string
}

export type McpConfig = HttpConfig | CommandConfig
type Entry = { name: string; scope: string; definition: unknown; directory?: string; disabled: boolean }
const LOCAL = ['127.0.0.1', 'localhost', '[::1]']
const limit = 4 * 1024 * 1024
const maxServers = 64
const expires = 5 * 60_000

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
    )
      origins.add(url.origin)
  }
  return [...origins]
}

/** A configured origin policy always wins. Otherwise the user may explicitly
 * trust the exact HTTPS origin for one connection, never for other servers. */
export function endpoint(input: string, trustedOrigin?: string): URL {
  const url = URL.parse(singleLine(input, 2048, 'server URL'))
  check(
    url && !url.username && !url.password && !url.hash && ['http:', 'https:'].includes(url.protocol),
    'Use an HTTP or HTTPS endpoint without embedded credentials or a fragment.',
  )
  const trusted =
    url.protocol === 'https:' && !process.env.OPENDAWN_MCP_ORIGINS?.trim() && trustedOrigin === url.origin
  check(
    LOCAL.includes(url.hostname) || mcpOrigins().includes(url.origin) || trusted,
    'Use a loopback address or a trusted HTTPS origin allowed by your configuration.',
    'denied',
  )
  return url
}

function configFile(client: 'claude' | 'codex') {
  const claude = client === 'claude'
  const file = claude
    ? join(process.env.CLAUDE_CONFIG_DIR || homedir(), '.claude.json')
    : join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml')
  // Read exactly one regular config. Never crawl projects, run either CLI,
  // follow a symlink to another file or look in the clients' token caches.
  let fd: number | undefined
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
    const stat = fstatSync(fd)
    check(stat.isFile() && stat.size <= limit, 'Select a regular configuration file up to 4 MiB.')
    const data = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < data.length) {
      const n = readSync(fd, data, offset, data.length - offset, offset)
      check(n > 0, 'The configuration changed while reading it. Try again.')
      offset += n
    }
    return data.toString('utf8')
  } catch (e) {
    if (e instanceof ConnectorError) throw e
    throw new ConnectorError(
      claude
        ? 'Couldn’t read Claude Code’s .claude.json. Choose a JSON file or paste its MCP block.'
        : 'Couldn’t read Codex’s config.toml. Choose a TOML file or paste its MCP block.',
    )
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function entries(input: McpScan): Entry[] {
  const data = (input.source === 'custom' ? input.config : configFile(input.source)).trim()
  const json = input.source === 'claude' || (input.source === 'custom' && data.startsWith('{'))
  let raw: unknown
  try {
    raw = json ? JSON.parse(data) : toml(data, { unsafeKeyBehaviour: 'throw' })
  } catch {
    // Parser errors can contain entire lines of a user's credentials.
    throw new ConnectorError('Couldn’t read the configuration. Use Claude Code JSON or Codex TOML.')
  }
  check(record(raw), 'Use a JSON object or a TOML table.')
  const out: Entry[] = []
  function group(value: unknown, scope: string, disabled: unknown, directory?: string) {
    if (value === undefined) return
    check(record(value), 'The servers section must be an object.')
    for (const [name, definition] of Object.entries(value)) {
      check(out.length < maxServers, 'Choose a smaller configuration with up to 64 servers.')
      out.push({
        name,
        scope,
        definition,
        directory,
        disabled: Array.isArray(disabled) && disabled.includes(name),
      })
    }
  }
  const custom = input.source === 'custom'
  const scope = custom ? 'Selected configuration' : json ? 'Claude Code · User' : 'Codex · User'
  group(raw.mcpServers, scope, raw.disabledMcpServers)
  group(raw.mcp_servers, scope, undefined)
  if (json && record(raw.projects))
    for (const [directory, project] of Object.entries(raw.projects)) {
      if (!record(project) || !isAbsolute(directory) || !project.mcpServers) continue
      const folder = basename(directory)
        .replace(/[\p{Cc}\p{Bidi_Control}]/gu, '')
        .slice(0, 60)
      group(project.mcpServers, 'Claude Code · Project ' + folder, project.disabledMcpServers, directory)
    }
  if (custom && !out.length && (raw.command || raw.url)) {
    group({ [input.name || (typeof raw.name === 'string' ? raw.name : 'Custom MCP')]: raw }, scope, undefined)
  }
  if (
    custom &&
    !out.length &&
    !raw.mcpServers &&
    !raw.mcp_servers &&
    !raw.projects &&
    Object.values(raw).every((e) => record(e) && (e.command || e.url))
  )
    group(raw, scope, undefined)
  return out
}

function list(value: unknown, max: number) {
  check(
    Array.isArray(value) &&
      value.length <= max &&
      value.every((v) => typeof v === 'string' && v.length <= 8192 && !v.includes('\0')),
    'Invalid list of arguments or tool names.',
  )
  return value as string[]
}

function pairs(value: unknown) {
  if (value === undefined) return []
  check(record(value) && Object.keys(value).length <= 64, 'Use up to 64 header or environment entries.')
  return Object.entries(value).map(([key, v]) => {
    check(
      typeof v === 'string' && v.length <= 8192 && !v.includes('\0'),
      'Environment and header values must be strings.',
    )
    return [key, v] as const
  })
}

const variableName = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/
const privateName = /^(?:OPENDAWN_|T3_|NODE_OPTIONS$|NODE_PATH$|DYLD_|LD_PRELOAD$)/i
function readServer(entry: Entry, candidate: McpCandidate, localConfig: boolean): McpConfig {
  const { definition: d } = entry
  check(record(d), 'Invalid server definition.')
  check(!entry.disabled && d.enabled !== false && d.disabled !== true, 'Disabled in the source configuration.')
  check(
    !d.headersHelper && !d.http_headers_helper,
    'Dynamic header commands aren’t imported. Use a static header or sign in separately.',
  )
  check(
    !d.environment_id || d.environment_id === 'local',
    'Remote executor settings cannot be used on this computer.',
  )
  check(!d.auth || d.auth === 'oauth', 'Sign-in tied to another app cannot be imported.')
  check(
    d.type === undefined || ['http', 'streamable-http', 'stdio'].includes(String(d.type)),
    'Use a Streamable HTTP or stdio server. Legacy SSE, WebSocket and in-process servers are unsupported.',
  )
  check(
    Boolean(d.url) !== Boolean(d.command) &&
      (d.type !== 'stdio' || d.command) &&
      (!d.type || d.type === 'stdio' || d.url),
    'Provide either one command or one server URL.',
  )
  const uses = new Set<string>()
  function lookup(key: string, fallback?: string) {
    check(
      variableName.test(key) && !privateName.test(key),
      'This server references an unsupported environment variable.',
    )
    // A downloaded or pasted file cannot ask for secrets from the app's process.
    if (!localConfig) {
      if (fallback !== undefined) return fallback
      throw new ConnectorError(
        'Use the original app’s import button for environment references, or supply the values in your configuration.',
      )
    }
    const value = process.env[key] ?? fallback
    check(value !== undefined, 'Missing ' + key + '. Set it for OpenDawn and scan again.')
    uses.add(key)
    return value
  }
  function expand(value: string) {
    const result = value.replace(/\$\{([A-Za-z_][A-Za-z_0-9]*)(?::-([^}]*))?\}/g, (_, key, def) =>
      lookup(key, def),
    )
    check(
      result.length <= 8192 && !result.includes('\0') && !result.includes('${'),
      'Unsupported or oversized variable expansion.',
    )
    return result
  }
  const base: Settings = {
    kind: 'mcp',
    enabledTools: d.enabled_tools === undefined ? undefined : list(d.enabled_tools, 200),
    disabledTools: d.disabled_tools === undefined ? undefined : list(d.disabled_tools, 200),
  }
  if (d.url) {
    check(
      typeof d.url === 'string' && !/^[^/]+\/\/[^/]*\$\{/.test(d.url),
      'Use a literal server origin without variables.',
    )
    const url = expand(d.url)
    const trustedOrigin = URL.parse(url)?.origin
    const target = endpoint(url, trustedOrigin)
    const headers: Record<string, string> = Object.create(null)
    const add = (name: string, value: string) => {
      const key = name.toLowerCase()
      check(
        /^[a-z0-9][a-z0-9_-]{0,99}$/.test(key) &&
          !/^(?:host$|connection$|cookie|content-|accept$|proxy-|sec-|origin$|referer$|transfer-|upgrade$|mcp-|forwarded$|x-forwarded-|x-opendawn|expect$|te$|trailer$|keep-alive$|constructor$|prototype$)/i.test(
            key,
          ) &&
          !(key in headers) &&
          /^[\x20-\x7e]{1,8192}$/.test(value),
        'Unsupported, repeated or unsafe HTTP header.',
      )
      headers[key] = value
    }
    for (const [key, value] of [...pairs(d.headers), ...pairs(d.http_headers)]) add(key, expand(value))
    for (const [key, value] of pairs(d.env_http_headers)) add(key, lookup(value))
    if (d.bearer_token_env_var !== undefined)
      add('authorization', 'Bearer ' + lookup(singleLine(d.bearer_token_env_var, 128, 'token variable')))
    if (d.token !== undefined) add('authorization', 'Bearer ' + expand(singleLine(d.token, 8192, 'bearer token')))
    Object.assign(candidate, {
      transport: 'http',
      destination: target.origin,
      headers: Object.keys(headers).length,
      ...(target.protocol === 'https:' &&
        !LOCAL.includes(target.hostname) &&
        !/[?#]/.test(target.href) &&
        !d.url.includes('${') &&
        !Object.keys(headers).length &&
        !uses.size && { canSignIn: true }),
      uses: [...uses],
    })
    return { ...base, url: target.href, headers, trustedOrigin }
  }
  const command = expand(singleLine(d.command, 1024, 'command'))
  check(
    (isAbsolute(command) || /^[\w.-]+$/.test(command)) && !/[\p{Cc}\p{Bidi_Control}]/u.test(command),
    'Use an executable name or absolute path and separate arguments.',
  )
  const args = list(d.args ?? [], 128).map(expand)
  const cwd =
    d.cwd === undefined ? entry.directory || homedir() : expand(singleLine(d.cwd, 2048, 'working directory'))
  check(isAbsolute(cwd), 'Use an absolute working directory.')
  const env: Record<string, string> = Object.create(null)
  function add(key: string, value: string) {
    check(
      variableName.test(key) &&
        !privateName.test(key) &&
        !['__proto__', 'constructor', 'prototype'].includes(key) &&
        !(key in env),
      'Unsupported or repeated environment entry.',
    )
    env[key] = value
  }
  for (const [key, value] of pairs(d.env)) add(key, expand(value))
  if (d.env_vars !== undefined) {
    check(Array.isArray(d.env_vars) && d.env_vars.length <= 64, 'Invalid environment variable list.')
    for (const value of d.env_vars) {
      const key = record(value) && value.source === 'local' ? value.name : value
      check(typeof key === 'string', 'Only local environment variables can be forwarded.')
      add(key, lookup(key))
    }
  }
  const program = singleLine(basename(command), 128, 'executable')
  Object.assign(candidate, {
    transport: 'stdio',
    destination: program,
    arguments: args.length,
    variables: Object.keys(env).length,
    uses: [...uses],
  })
  return { ...base, command, args, env, cwd }
}

type PreviewServer = { config: McpConfig; canSignIn?: boolean }
type Batch = { configs: Map<string, PreviewServer>; timer: NodeJS.Timeout; until: number }
export class McpImports {
  readonly #batches = new Map<string, Batch>()
  scan(input: McpScan): McpPreview {
    const batch = randomUUID()
    const configs = new Map<string, PreviewServer>()
    let bytes = 0
    const candidates = entries(input).map((entry) => {
      const candidate: McpCandidate = { name: 'Invalid name', scope: entry.scope }
      try {
        candidate.name = singleLine(entry.name, 80, 'server name')
        const config = readServer(entry, candidate, input.source !== 'custom')
        const size = Buffer.byteLength(JSON.stringify(config))
        check(size <= 128 * 1024 && (bytes += size) <= limit, 'This server configuration is too large.')
        candidate.id = randomUUID()
        configs.set(candidate.id, { config, canSignIn: candidate.canSignIn })
      } catch (e) {
        candidate.problem = e instanceof ConnectorError ? e.message : 'Invalid server definition.'
      }
      return candidate
    })
    if (configs.size) {
      while (this.#batches.size >= 4) this.cancel(this.#batches.keys().next().value!)
      const timer = setTimeout(() => this.cancel(batch), expires)
      timer.unref()
      this.#batches.set(batch, { configs, timer, until: Date.now() + expires })
    }
    return { batch, candidates }
  }
  #get(input: McpImport) {
    const batch = this.#batches.get(input.batch)
    const entry = batch?.configs.get(input.id)
    check(batch && entry && batch.until > Date.now(), 'This preview has expired. Scan again.', 'cancelled')
    check(
      input.consent === ('command' in entry.config ? 'launch' : 'connect'),
      'Review the server before connecting.',
      'denied',
    )
    return entry
  }
  forSignIn(input: McpImport): HttpConfig {
    const { config, canSignIn } = this.#get(input)
    // Never use an expanded local secret as the public OAuth resource URL.
    check(
      canSignIn && 'url' in config,
      'Sign-in requires an HTTPS URL without variables, credentials or headers.',
      'denied',
    )
    return config
  }
  take(input: McpImport): McpConfig {
    const { config } = this.#get(input)
    const batch = this.#batches.get(input.batch)!
    batch.configs.delete(input.id)
    if (!batch.configs.size) this.cancel(input.batch)
    return config
  }
  cancel(id: string) {
    const batch = this.#batches.get(id)
    if (batch) clearTimeout(batch.timer)
    this.#batches.delete(id)
  }
  reset() {
    for (const id of this.#batches.keys()) this.cancel(id)
  }
}
