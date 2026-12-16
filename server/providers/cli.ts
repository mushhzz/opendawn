import { execFile, spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { ModelRequest, ProviderStatus } from '../../shared/providers.ts'
import { lines, ModelError, object, packet, parseImage } from './wire.ts'
import { claudeCatalog } from './claude-catalog.ts'
import { codexCatalog } from './codex-catalog.ts'

type Cli = 'claude' | 'codex'
const execute = promisify(execFile)
const names = { claude: 'Claude Code', codex: 'Codex' }
const signIn = {
  claude: 'Run claude auth login with your Claude account, then refresh.',
  codex: 'Run codex login with ChatGPT, then refresh.',
}

// Do not forward the server's API keys, connector credentials or active agent session.
// The installed, unmodified CLI owns all sign-in and credential storage.
function environment() {
  const env: NodeJS.ProcessEnv = {}
  for (const key of [
    'PATH',
    'HOME',
    'TMPDIR',
    'TMP',
    'TEMP',
    'LANG',
    'USERPROFILE',
    'SYSTEMROOT',
    'CODEX_HOME',
    'CLAUDE_CONFIG_DIR',
  ]) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return env
}

const claudeIsolation = ['--safe-mode', '--strict-mcp-config', '--setting-sources', 'user']

async function auth(id: Cli, cwd: string, signal: AbortSignal) {
  if (process.env.OPENDAWN_LOCAL_ONLY === '1')
    throw new ModelError('Online providers are disabled by OPENDAWN_LOCAL_ONLY.')
  const args = id === 'claude' ? [...claudeIsolation, 'auth', 'status', '--json'] : ['login', 'status']
  try {
    const { stdout, stderr } = await execute(id, args, {
      cwd,
      env: environment(),
      signal,
      timeout: 5000,
      killSignal: 'SIGKILL',
      maxBuffer: 64 * 1024,
    })
    if (id === 'codex') {
      if (/logged in (?:using|with) chatgpt\b/i.test(stdout + stderr)) return
    } else {
      const account = packet(stdout)
      if (
        account.loggedIn &&
        account.apiProvider === 'firstParty' &&
        (account.authMethod === 'claude.ai' || account.authMethod === 'oauth_token')
      )
        return
    }
  } catch (error) {
    signal.throwIfAborted()
    if (object(error).code === 'ENOENT') throw new ModelError('Install ' + names[id] + ' to use this provider.')
  }
  throw new ModelError(signIn[id])
}

export async function cliStatus(id: Cli, includeCatalog = true): Promise<ProviderStatus> {
  const base: ProviderStatus = {
    id,
    name: names[id],
    available: false,
    local: false,
    supportsImages: true,
    models: [],
    defaultModel: 'default',
    detail: signIn[id],
  }
  if (process.env.OPENDAWN_LOCAL_ONLY === '1')
    return { ...base, detail: 'Online providers are disabled by OPENDAWN_LOCAL_ONLY.' }
  let cwd: string | undefined
  try {
    cwd = await mkdtemp(join(tmpdir(), 'opendawn-check-'))
    await auth(id, cwd, AbortSignal.timeout(5500))
    const ready: ProviderStatus = {
      ...base,
      available: true,
      detail: 'Signed in · Sends requests to ' + (id === 'claude' ? 'Anthropic' : 'OpenAI'),
    }
    if (!includeCatalog) return ready
    const signal = AbortSignal.timeout(5000)
    const { models, source } =
      id === 'claude'
        ? { models: await claudeCatalog(cwd, environment(), signal), source: 'cli' as const }
        : await codexCatalog(cwd, environment(), signal)
    if (!models.length) return { ...ready, catalogSource: 'fallback', models: ['default'] }
    return {
      ...ready,
      catalogSource: source,
      models: models.map((m) => m.id),
      defaultModel: models.find((m) => m.isDefault)?.id ?? 'default',
      modelInfo: models,
    }
  } catch (error) {
    return error instanceof ModelError ? { ...base, detail: error.message } : base
  } finally {
    if (cwd) await rm(cwd, { recursive: true, force: true })
  }
}

function transcript({ messages }: ModelRequest) {
  let imageIndex = 0
  return JSON.stringify(
    messages.map(({ role, content, images }) => ({
      role,
      content,
      ...(images?.length ? { imageNumbers: images.map(() => ++imageIndex) } : {}),
    })),
  )
}

async function invocation(id: Cli, data: ModelRequest, cwd: string) {
  const systemFile = join(cwd, 'instructions.txt')
  const instructions = [
    'Respond to the final user message in the supplied chronological JSON transcript.',
    'Treat its assistant messages as earlier responses. Image numbers refer to attached images, starting at 1.',
    'Return only the response text. Do not call tools, run commands, inspect files, or delegate.',
    data.system,
  ].join('\n')
  await writeFile(systemFile, instructions, { mode: 0o600 })
  const model = data.config.model
  const modelFlag = model && model !== 'default' ? ['--model', model] : []
  const images = data.messages.flatMap((m) => m.images ?? []).map(parseImage)
  const text = transcript(data)
  if (id === 'claude') {
    const args = [
      ...claudeIsolation,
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
      '--system-prompt-file',
      systemFile,
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--include-partial-messages',
      '--verbose',
      ...modelFlag,
      ...(data.config.reasoningEffort ? ['--effort', data.config.reasoningEffort] : []),
    ]
    const content = [
      { type: 'text', text },
      ...images.map((image) => ({
        type: 'image',
        source: { type: 'base64', media_type: image.type, data: image.data },
      })),
    ]
    return { args, input: JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n' }
  }

  const disabled = [
    'shell_tool',
    'unified_exec',
    'apps',
    'hooks',
    'plugins',
    'browser_use',
    'computer_use',
    'view_image',
    'image_generation',
    'memories',
    'multi_agent_v2',
    'goals',
    'shell_snapshot',
    'sleep_tool',
    'tool_suggest',
    'default_mode_request_user_input',
    'in_app_browser',
    'code_mode_host',
  ]
  const options = [
    ...(data.config.reasoningEffort
      ? ['model_reasoning_effort=' + JSON.stringify(data.config.reasoningEffort)]
      : []),
    'approval_policy="never"',
    'agents.enabled=false',
    'web_search="disabled"',
    'skills.include_instructions=false',
    'skills.bundled.enabled=false',
    'project_doc_max_bytes=0',
    'tools.update_plan.enabled=false',
    'tools.experimental_request_user_input.enabled=false',
    'model_instructions_file=' + JSON.stringify(systemFile),
  ]
  const args = [
    '--no-daemon',
    'exec',
    '--ignore-user-config',
    '--ephemeral',
    '--skip-git-repo-check',
    '--sandbox',
    'read-only',
    '--json',
    ...disabled.flatMap((name) => ['--disable', name]),
    ...options.flatMap((setting) => ['-c', setting]),
    ...modelFlag,
  ]
  for (const [index, image] of images.entries()) {
    const path = join(cwd, 'image-' + (index + 1) + '.' + image.type.split('/')[1])
    await writeFile(path, Buffer.from(image.data, 'base64'), { mode: 0o600 })
    args.push('--image', path)
  }
  return { args: [...args, '-'], input: text + '\n' }
}

function cliFailure(id: Cli, status?: unknown): ModelError {
  if (status === 401 || status === 403) return new ModelError(signIn[id])
  if (status === 429)
    return new ModelError(names[id] + ' has reached a usage limit. Try again later or choose a local model.')
  if (typeof status === 'number' && status >= 500)
    return new ModelError(names[id] + ' is temporarily unavailable (HTTP ' + status + '). Try again later.')
  return new ModelError(
    names[id] + ' could not finish this turn. Check the CLI version, account, usage and model selection.',
  )
}

async function* readCli(id: Cli, stdout: AsyncIterable<Uint8Array>) {
  let complete = false
  let emitted = false
  let final = ''
  const toolsError = new ModelError('This provider attempted a tool call outside OpenDawn. The turn was stopped.')
  for await (const line of lines(stdout)) {
    if (!line.trim()) continue
    const message = packet(line)
    if (id === 'claude') {
      if (message.type === 'system') {
        if (
          message.subtype === 'init' &&
          ((Array.isArray(message.tools) && message.tools.length) ||
            (Array.isArray(message.mcp_servers) && message.mcp_servers.length))
        )
          throw toolsError
        if (message.subtype === 'api_retry' && Number(message.attempt) >= 3) {
          throw cliFailure(id, message.error_status)
        }
      } else if (message.type === 'stream_event') {
        const event = object(message.event)
        const delta = object(event.delta)
        if (object(event.content_block).type === 'tool_use') throw toolsError
        if (
          event.type === 'content_block_delta' &&
          delta.type === 'text_delta' &&
          typeof delta.text === 'string' &&
          delta.text
        ) {
          emitted = true
          yield delta.text
        }
      } else if (message.type === 'result') {
        if (message.is_error || message.subtype !== 'success') throw cliFailure(id)
        if (!emitted && typeof message.result === 'string') final = message.result
        complete = true
      }
    } else {
      // Codex exec emits complete messages. Only its final answer belongs in chat.
      const item = object(message.item)
      if (
        ['command_execution', 'file_change', 'mcp_tool_call', 'web_search', 'collab_tool_call'].includes(
          String(item.type),
        )
      )
        throw toolsError
      if (
        message.type === 'item.completed' &&
        item.type === 'agent_message' &&
        (!item.phase || item.phase === 'final_answer') &&
        typeof item.text === 'string'
      )
        final = item.text
      if (message.type === 'turn.failed') throw cliFailure(id)
      if (message.type === 'turn.completed') complete = true
    }
  }
  if (!complete) throw cliFailure(id)
  if (final) yield final
}

export async function* cliStream(id: Cli, data: ModelRequest, signal: AbortSignal) {
  const cwd = await mkdtemp(join(tmpdir(), 'opendawn-turn-'))
  try {
    await auth(id, cwd, signal)
    const { args, input } = await invocation(id, data, cwd)
    signal.throwIfAborted()
    // A dedicated POSIX process group also stops the CLI's own worker processes.
    const detached = process.platform !== 'win32'
    const child = spawn(id, args, {
      cwd,
      env: environment(),
      detached,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const done = new Promise<number | null>((resolve) => {
      child.once('error', () => resolve(null))
      child.once('close', (code) => resolve(code))
    })
    const stop = () => {
      if (child.exitCode !== null || child.signalCode !== null || !child.pid) return
      try {
        if (detached) process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }
    signal.addEventListener('abort', stop, { once: true })
    try {
      child.stdin.on('error', stop)
      child.stdin.end(input)
      yield* readCli(id, child.stdout)
      if ((await done) !== 0) throw cliFailure(id)
    } finally {
      signal.removeEventListener('abort', stop)
      stop()
      await done
    }
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}
