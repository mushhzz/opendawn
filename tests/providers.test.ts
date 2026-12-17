import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { ModelRequest } from '../shared/providers.ts'
import { discoverProviders, streamModel } from '../server/providers/index.ts'
import { localStatus } from '../server/providers/local.ts'
import { InvalidToolCall } from '../server/providers/wire.ts'

const base: ModelRequest = {
  config: { provider: 'ollama', model: 'chat:4b' },
  system: 'Private system prompt',
  messages: [
    { role: 'user', content: 'Hello' },
    { role: 'assistant', content: 'Hi' },
    { role: 'user', content: 'Private last message', images: ['data:image/png;base64,YWJj'] },
  ],
}
const compatible: ModelRequest = { ...base, config: { provider: 'openai', model: 'studio/vision' } }
const codex: ModelRequest = { ...base, config: { provider: 'codex', model: 'default' } }
const claude: ModelRequest = { ...base, config: { provider: 'claude', model: 'sonnet' } }

async function collect(data: ModelRequest) {
  const tokens: string[] = []
  for await (const token of streamModel(data)) tokens.push(token)
  return tokens
}

function env(t: TestContext, pairs: Record<string, string>) {
  for (const [key, value] of Object.entries(pairs)) {
    const previous = process.env[key]
    process.env[key] = value
    t.after(() => {
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
    })
  }
}

interface Call {
  path: string
  body: string
  auth?: string
}

async function server(
  t: TestContext,
  respond: (res: ServerResponse, call: Call) => void,
  model = 'studio/vision',
) {
  const calls: Call[] = []
  const http = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const call = { path: request.url || '', body, auth: request.headers.authorization }
    calls.push(call)
    if (call.path === '/v1/models') response.end(JSON.stringify({ data: [{ id: model }] }))
    else respond(response, call)
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    http.closeAllConnections()
    await new Promise<void>((resolve) => http.close(() => resolve()))
  })
  const address = http.address()
  assert.ok(address && typeof address !== 'string')
  const origin = 'http://127.0.0.1:' + address.port
  env(t, {
    OPENDAWN_OLLAMA_URL: origin,
    OPENDAWN_OPENAI_BASE_URL: origin + '/v1',
    OPENDAWN_OPENAI_API_KEY: 'only-local',
  })
  return calls
}

test('discovery hides proxies, embedding models and accounts and sends no prompts', async (t) => {
  env(t, { OPENDAWN_LOCAL_ONLY: '1' })
  const calls = await server(t, (res) => {
    res.end(
      JSON.stringify({
        models: [
          { name: 'chat:4b', capabilities: ['completion', 'vision'] },
          { name: 'embed:latest', capabilities: ['embedding'] },
          { name: 'aliased', remote_host: 'https://example.invalid' },
          { model: 'think:100b-cloud' },
          { name: 'cloud:latest' },
        ],
      }),
    )
  })
  const providers = await discoverProviders()
  assert.deepEqual(
    providers.map((p) => [p.id, p.available, p.local]),
    [
      ['ollama', true, true],
      ['openai', true, true],
      ['claude', false, false],
      ['codex', false, false],
    ],
  )
  assert.deepEqual(providers[0].models, ['chat:4b'])
  assert.deepEqual(providers[1].models, ['studio/vision'])
  assert.ok(!JSON.stringify(providers).includes('only-local'))
  assert.ok(calls.every((call) => !call.body))
  await assert.rejects(collect(codex), /OPENDAWN_LOCAL_ONLY/)
  await assert.rejects(collect(claude), /OPENDAWN_LOCAL_ONLY/)
})

test('Ollama discovery keeps local chat models, public metadata and dynamic thinking controls', async (t) => {
  env(t, { OPENDAWN_LOCAL_ONLY: '1' })
  let levels = ['low', 'high']
  const calls = await server(t, (res, call) => {
    if (call.path === '/api/tags')
      res.end(
        JSON.stringify({
          models: [
            { name: 'chat:4b', details: { parameter_size: '4B', quantization_level: 'Q4_K_M' } },
            { name: 'small-vector' },
            { name: 'alias' },
            { name: 'new:2b' },
          ],
        }),
      )
    else if (call.path === '/api/show') {
      const { model } = JSON.parse(call.body)
      res.end(
        JSON.stringify(
          model === 'alias'
            ? { remote_host: 'PRIVATE' }
            : model === 'small-vector'
              ? { capabilities: ['embedding'] }
              : {
                  capabilities: ['completion', 'vision', 'thinking'],
                  template: 'PRIVATE',
                  parameters: 'PRIVATE',
                  model_info: { 'general.architecture': 'chat', 'chat.context_length': 16384 },
                  ...(model === 'chat:4b' && { thinking: { values: [...levels, '--flag', 'bad value', 'low'] } }),
                },
        ),
      )
    } else res.end(JSON.stringify({ message: { content: 'Ready.' }, done: true }))
  })
  const [o] = await discoverProviders()
  assert.deepEqual(o.models, ['chat:4b', 'new:2b'])
  assert.doesNotMatch(JSON.stringify(o), /PRIVATE|--flag|bad value/)
  assert.deepEqual(o.modelInfo?.[0], {
    id: 'chat:4b',
    name: 'chat:4b',
    contextWindow: 16384,
    requestedContext: 16384,
    supportsImages: true,
    thinkingOptions: ['low', 'high'],
    description: '4B · Q4_K_M',
  })
  assert.deepEqual(o.modelInfo?.[1].thinkingOptions, [false, true])
  assert.equal(
    calls.some((c) => c.path === '/api/chat'),
    false,
  )
  const selected = { ...base, config: { ...base.config, ollamaThinking: 'high' } }
  assert.deepEqual(await collect(selected), ['Ready.'])
  assert.equal(JSON.parse(calls.at(-1)!.body).think, 'high')
  assert.equal(JSON.parse(calls.at(-1)!.body).options.num_ctx, 16384)
  levels = ['low', 'medium']
  await assert.rejects(collect(selected), /thinking options changed/)
  assert.equal(calls.filter((c) => c.path === '/api/chat').length, 1)
})

test('Ollama uses full history, image bytes, JSON format and requested length without thought text', async (t) => {
  const calls = await server(t, (res, call) => {
    if (call.path === '/api/tags') res.end(JSON.stringify({ models: [{ name: 'chat:4b' }] }))
    else if (call.path === '/api/show') res.end(JSON.stringify({ capabilities: ['vision', 'thinking'] }))
    else {
      res.write(JSON.stringify({ message: { thinking: 'private thought' } }) + '\r\n')
      res.write(JSON.stringify({ message: { content: '```json\n{"answer":' } }) + '\n')
      res.end(JSON.stringify({ message: { content: '12}\n```' }, done: true, done_reason: 'stop' }))
    }
  })
  assert.deepEqual(await collect({ ...base, responseFormat: 'json', maxTokens: 6000 }), ['{"answer":12}'])
  assert.ok(calls.every((call) => !call.auth))
  assert.deepEqual(
    calls.map((c) => c.path),
    ['/api/tags', '/api/show', '/api/chat'],
  )
  const post = JSON.parse(calls[2].body)
  assert.deepEqual(
    post.messages.map((m: { role: string }) => m.role),
    ['system', 'user', 'assistant', 'user'],
  )
  assert.ok(post.messages[0].content.includes(base.system))
  assert.deepEqual(post.messages.at(-1).images, ['YWJj'])
  assert.equal(post.options.num_predict, 6000)
  assert.equal(post.format, 'json')
  assert.equal(post.think, false)
  assert.equal(post.stream, true)
})

test('Ollama refuses a cloud alias, a missing model or an unsupported image before disclosing context', async (t) => {
  let remote = true
  const calls = await server(t, (res, call) => {
    if (call.path === '/api/tags') res.end(JSON.stringify({ models: [{ name: 'chat:4b' }] }))
    else res.end(JSON.stringify(remote ? { remote_model: 'cloud-alias' } : { capabilities: ['completion'] }))
  })
  await assert.rejects(collect(base), /offline Ollama/)
  remote = false
  await assert.rejects(collect(base), /vision model/)
  await assert.rejects(collect({ ...base, config: { provider: 'ollama', model: 'missing' } }), /offline Ollama/)
  assert.ok(calls.every((c) => c.path !== '/api/chat' && !c.body.includes('Private')))
})

test('Ollama accepts an explicit response schema and optional hidden reasoning', async (t) => {
  const calls = await server(t, (res, call) => {
    if (call.path === '/api/tags') res.end(JSON.stringify({ models: [{ name: 'chat:4b' }] }))
    else if (call.path === '/api/show') res.end(JSON.stringify({ capabilities: ['thinking', 'vision'] }))
    else {
      res.write(JSON.stringify({ message: { thinking: 'private reasoning', content: '' } }) + '\n')
      res.end(JSON.stringify({ message: { content: '{"rows":[]}' }, done: true }))
    }
  })
  const schema = {
    type: 'object',
    properties: { rows: { type: 'array', items: { type: 'string' } } },
    required: ['rows'],
  }
  const data = { ...base, jsonSchema: schema, thinking: true }
  assert.deepEqual(await collect({ ...data, responseFormat: 'json' }), ['{"rows":[]}'])
  assert.deepEqual(JSON.parse(calls[2].body).format, schema)
  assert.equal(JSON.parse(calls[2].body).think, true)
  await collect(data)
  assert.equal(JSON.parse(calls[5].body).format, undefined)
})

test('Ollama falls back once on unavailable structured output and still validates the response', async (t) => {
  let answer = '{"actions":[]}'
  let error = 'structured output is unavailable'
  const calls = await server(t, (res, call) => {
    if (call.path === '/api/tags') res.end(JSON.stringify({ models: [{ name: 'chat:4b' }] }))
    else if (call.path === '/api/show') res.end(JSON.stringify({ capabilities: ['vision'] }))
    else if (JSON.parse(call.body).format) res.writeHead(501).end(JSON.stringify({ error }))
    else res.end(JSON.stringify({ message: { content: answer }, done: true }))
  })
  const data = { ...base, responseFormat: 'json' as const, jsonSchema: { type: 'object' } }
  assert.deepEqual(await collect(data), [answer])
  const posts = calls.filter((c) => c.path === '/api/chat').map((c) => JSON.parse(c.body))
  assert.equal(posts.length, 2)
  assert.deepEqual({ ...posts[1], format: data.jsonSchema }, posts[0])
  answer = 'success without json'
  await assert.rejects(collect(data), /valid JSON/)
  error = 'different refusal'
  await assert.rejects(collect(data), /501/)
  assert.equal(calls.filter((c) => c.path === '/api/chat').length, 5)
})

test('OpenAI-compatible SSE handles split UTF-8, keepalives, image URLs and reasoning deltas', async (t) => {
  const calls = await server(t, (res) => {
    res.setHeader('content-type', 'text/event-stream')
    res.write(
      ': ping\r\n\r\nevent: message\r\ndata: {"choices":[{"delta":{"reasoning_content":"not public"}}]}\r\n\r\n',
    )
    const latin = Buffer.from('data: {"choices":[{"delta":{"content":"Café"}}]}\r\n\r\n')
    const offset = latin.indexOf(0xc3)
    res.write(latin.subarray(0, offset + 1))
    setImmediate(() => {
      res.write(latin.subarray(offset + 1))
      res.write('data: {"choices":[{"delta":{"content":"!"}}]}\n\n')
      res.end('data: [DONE]')
    })
  })
  assert.deepEqual(await collect(compatible), ['Café', '!'])
  assert.equal(calls.length, 2)
  assert.ok(calls.every((c) => c.auth === 'Bearer only-local'))
  const post = JSON.parse(calls[1].body)
  assert.deepEqual(post.messages.at(-1).content, [
    { type: 'text', text: 'Private last message' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,YWJj' } },
  ])
})

test('JSON mode rejects malformed output and incomplete streams, without returning provider payloads', async (t) => {
  const outputs = [
    'data: {"choices":[{"delta":{"content":"incomplete"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"bad"},"finish_reason":"stop"}]}\n\n',
    'data: {"choices":[{"delta":{"content":"part"},"finish_reason":"length"}]}\n\n',
    'data: {"error":"PRIVATE details from provider"}\n\n',
    'data: {"choices":[{"delta":{"reasoning_content":"thinking"}}]}\n\ndata: [DONE]\n\n',
  ]
  const calls = await server(t, (res) => res.end(outputs.shift()))
  const data: ModelRequest = { ...compatible, responseFormat: 'json' }
  for (const error of [/disconnected/, /valid JSON/, /output limit/, /stopped generation/, /empty response/]) {
    await assert.rejects(collect(data), error)
  }
  assert.deepEqual(JSON.parse(calls[1].body).response_format, { type: 'json_object' })
})

test('loopback URL and redirect restrictions reject misconfiguration', async (t) => {
  const calls = await server(t, (res) => {
    res.writeHead(307, { Location: '/should-never-follow' })
    res.end()
  })
  await assert.rejects(collect(compatible), /OpenAI-compatible/)
  assert.equal(calls.length, 2)
  for (const url of [
    'https://example.invalid',
    'http://127.0.0.1@private.example',
    'http://127.0.0.1/?token=a',
    'file:///tmp/data',
  ]) {
    process.env.OPENDAWN_OLLAMA_URL = url
    assert.match((await localStatus('ollama')).detail, /loopback/)
    await assert.rejects(collect(base), /loopback/)
  }
})

test('cancellation stops local inference immediately even while awaiting a new chunk', async (t) => {
  const calls = await server(t, (res) => {
    res.write('data: {"choices":[{"delta":{"content":"first"}}]}\n\n')
  })
  const abort = new AbortController()
  const stream = streamModel({ ...compatible, signal: abort.signal })
  assert.equal((await stream.next()).value, 'first')
  const next = stream.next()
  abort.abort()
  await assert.rejects(next, { name: 'AbortError' })
  await assert.rejects(collect({ ...compatible, signal: abort.signal }), { name: 'AbortError' })
  assert.equal(calls.length, 2)
})

test('request validation blocks flags, unsupported images and unreasonable lengths', async () => {
  for (const model of [
    '--dangerously-bypass-permissions',
    'x;echo foo',
    'foo\nbar',
    '../elsewhere',
    'https://something',
  ]) {
    await assert.rejects(collect({ ...claude, config: { provider: 'claude', model } }), /valid model name/)
  }
  await assert.rejects(
    collect({ ...base, messages: [{ role: 'user', content: '', images: ['file:///tmp/image.jpg'] }] }),
    /Attach a PNG/,
  )
  await assert.rejects(collect({ ...base, maxTokens: 99999 }), /output limit/)
})

async function stub(t: TestContext, mode = 'ok') {
  const bin = await mkdtemp(join(tmpdir(), 'opendawn-stubs-'))
  t.after(() => rm(bin, { force: true, recursive: true }))
  env(t, {
    PATH: bin,
    OPENDAWN_LOCAL_ONLY: '0',
    OPENAI_API_KEY: 'not-for-cli',
    ANTHROPIC_API_KEY: 'not-for-cli',
    OPENDAWN_SERVER_SECRET: 'not-for-cli',
    OPENDAWN_OPENAI_API_KEY: 'not-for-cli',
  })
  const trace = join(bin, 'trace.json')
  const script = `#!${process.execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
const mode = ${JSON.stringify(mode)}
const isClaude = process.argv[1].endsWith('claude')
const emit = data => console.log(JSON.stringify(data))
if (args.includes('status')) {
  if (isClaude) emit({loggedIn:true,apiProvider:'firstParty',authMethod:mode==='api'?'api_key':'claude.ai',email:'PRIVATE'})
  else console.error(mode==='api'?'Logged in using an API key PRIVATE':'Logged in using ChatGPT')
  process.exit(0)
}
const input = JSON.parse(fs.readFileSync(0,'utf8'))
const path = isClaude ? args[args.indexOf('--system-prompt-file')+1] : JSON.parse(args.find(k => k.startsWith('model_instructions_file=')).split('=')[1])
fs.writeFileSync(${JSON.stringify(trace)},JSON.stringify({
  args,input,cwd:process.cwd(),system:fs.readFileSync(path,'utf8'),
  leaked:Object.values(process.env).includes('not-for-cli'),
  image:isClaude?null:fs.readFileSync(args[args.indexOf('--image')+1],'utf8'),
}))
if (mode==='error') {console.error('PRIVATE metadata');process.exit(1)}
if (isClaude) {
  emit({type:'system',subtype:'init',tools:mode==='badtools'?['shell']:[],mcp_servers:[]})
  if (mode==='retry') emit({type:'system',subtype:'api_retry',attempt:3,error_status:503})
  emit({type:'stream_event',event:{type:'content_block_delta',delta:{type:'thinking_delta',thinking:'secret'}}})
  emit({type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:'hello'}}})
  if (mode==='hang') setInterval(()=>{},1000)
  else emit({type:'result',subtype:'success',result:'hello'})
} else {
  emit({type:'item.completed',item:{type:'agent_message',phase:'commentary',text:'irrelevant'}})
  emit({type:'item.completed',item:{type:'agent_message',phase:'final_answer',text:'done'}})
  emit({type:'turn.completed'})
}`
  for (const name of ['codex', 'claude']) await writeFile(join(bin, name), script, { mode: 0o700 })
  return trace
}

test('CLI providers keep prompts out of argv, omit unrelated secrets and clean up isolated files', async (t) => {
  const trace = await stub(t)
  for (const req of [claude, codex]) {
    const isClaude = req === claude
    assert.deepEqual(await collect(req), [isClaude ? 'hello' : 'done'])
    const run = JSON.parse(await readFile(trace, 'utf8'))
    assert.ok(!existsSync(run.cwd))
    assert.ok(!JSON.stringify(run.args).includes('Private'))
    assert.match(run.system, /Private system prompt/)
    assert.ok(JSON.stringify(run.input).includes('Private last message'))
    assert.equal(run.leaked, false)
    if (isClaude) {
      for (const flag of [
        '--safe-mode',
        '--strict-mcp-config',
        '--no-session-persistence',
        '--disable-slash-commands',
        '--no-chrome',
      ])
        assert.ok(run.args.includes(flag))
      assert.equal(run.args[run.args.indexOf('--tools') + 1], '')
      assert.equal(run.input.message.content[1].source.data, 'YWJj')
    } else {
      for (const flag of [
        '--ignore-user-config',
        '--ephemeral',
        'read-only',
        'shell_tool',
        'agents.enabled=false',
        'web_search="disabled"',
      ])
        assert.ok(run.args.includes(flag))
      assert.equal(run.image, 'abc')
    }
  }
})

test('the selected model and effort reach the matching CLI and defaults stay implicit', async (t) => {
  const trace = await stub(t)
  for (const request of [claude, codex]) {
    const provider = request.config.provider
    const model = provider === 'claude' ? 'claude-sample-1[1m]' : 'gpt-example'
    const reasoningEffort = provider === 'claude' ? 'max' : 'persistent'
    await collect({ ...request, config: { provider, model, reasoningEffort } })
    const { args } = JSON.parse(await readFile(trace, 'utf8'))
    assert.equal(args[args.indexOf('--model') + 1], model)
    if (provider === 'claude') assert.equal(args[args.indexOf('--effort') + 1], reasoningEffort)
    else assert.ok(args.includes('model_reasoning_effort="persistent"'))
    await collect({ ...request, config: { provider, model: 'default' } })
    const defaults = JSON.parse(await readFile(trace, 'utf8')).args as string[]
    assert.ok(
      !defaults.some(
        (arg) => arg === '--model' || arg === '--effort' || arg.startsWith('model_reasoning_effort='),
      ),
    )
  }
})

test('a CLI using an API key is never invoked for inference', async (t) => {
  const trace = await stub(t, 'api')
  for (const req of [codex, claude]) await assert.rejects(collect(req), /login/)
  assert.ok(!existsSync(trace))
})

test('CLI failure does not disclose account or stderr details', async (t) => {
  await stub(t, 'error')
  await assert.rejects(
    collect(codex),
    (error) => error instanceof Error && /Codex/.test(error.message) && !/PRIVATE/.test(error.message),
  )
})

test('a CLI exposing tools is stopped before its text is accepted', async (t) => {
  await stub(t, 'badtools')
  await assert.rejects(collect(claude), /outside OpenDawn/)
})

test('extended CLI provider unavailability has an actionable HTTP status', async (t) => {
  await stub(t, 'retry')
  await assert.rejects(collect(claude), /temporarily unavailable \(HTTP 503\)/)
})

test('CLI cancellation kills the worker and removes its private directory', { timeout: 10000 }, async (t) => {
  const trace = await stub(t, 'hang')
  const controller = new AbortController()
  const stream = streamModel({ ...claude, signal: controller.signal })
  assert.equal((await stream.next()).value, 'hello')
  controller.abort()
  await assert.rejects(stream.next(), { name: 'AbortError' })
  const run = JSON.parse(await readFile(trace, 'utf8'))
  assert.ok(!existsSync(run.cwd))
})

test('local tools capture only a complete single function call, including split SSE arguments', async (t) => {
  const definition = { name: 'save_tasks', description: 'Save', parameters: { type: 'object' } }
  let index = 0
  const calls = await server(t, (res, call) => {
    if (call.path === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'chat:4b' }] }))
    if (call.path === '/api/show')
      return res.end(JSON.stringify({ capabilities: ['tools', 'vision', 'completion'] }))
    if (call.path === '/api/chat') {
      res.write(
        JSON.stringify({
          message: { tool_calls: [{ function: { name: 'save_tasks', arguments: { ids: ['1'] } } }] },
        }) + '\n',
      )
      return res.end('{"done":true}\n')
    }
    res.setHeader('content-type', 'text/event-stream')
    for (const fn of [{ name: 'save_tasks', arguments: '{"ids":' }, { arguments: '["1"]}' }]) {
      res.write(
        'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index, function: fn }] } }] }) + '\n\n',
      )
    }
    res.end('data: {"choices":[{"finish_reason":"tool_calls"}]}\n\n')
  })
  for (const config of [base, compatible]) {
    const tool: NonNullable<ModelRequest['tools']>[number] = { definition }
    assert.deepEqual(await collect({ ...config, tools: [tool] }), [])
    assert.deepEqual(tool.call, { ids: ['1'] })
    assert.deepEqual(JSON.parse(calls.at(-1)!.body).tools, [{ type: 'function', function: definition }])
  }
  index = 1
  await assert.rejects(collect({ ...compatible, tools: [{ definition }] }), /Unexpected tool call/)
})

test('malformed and parallel tool packets are identifiable and never publish even the first change', async (t) => {
  const definition = { name: 'save_tasks', description: 'Save', parameters: { type: 'object' } }
  const valid = { index: 0, function: { name: definition.name, arguments: '{"ids":["1"]}' } }
  let reply = ''
  await server(t, (res, call) => {
    if (call.path === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'chat:4b' }] }))
    if (call.path === '/api/show')
      return res.end(JSON.stringify({ capabilities: ['tools', 'vision', 'completion'] }))
    res.end(reply)
  })
  const attempt = async (config: ModelRequest) => {
    const tool: NonNullable<ModelRequest['tools']>[number] = { definition }
    await assert.rejects(
      collect({ ...config, tools: [tool] }),
      (e) => e instanceof InvalidToolCall && !e.message.includes('private'),
    )
    assert.equal(tool.call, undefined)
  }
  for (const tool_calls of [
    [valid, valid],
    [valid, { ...valid, index: 1 }],
    [{ index: 0, function: { name: 'private', arguments: '{}' } }],
    [{ index: 0, function: { name: definition.name, arguments: '{private' } }],
    [{ index: 0, function: { name: definition.name, arguments: '[]' } }],
    [{ index: 0, function: { name: definition.name, arguments: { ids: ['1'] } } }],
    [{ index: 0, function: { name: definition.name, arguments: ' '.repeat(5000) } }],
  ]) {
    reply =
      'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls }, finish_reason: 'tool_calls' }] }) + '\n\n'
    await attempt(compatible)
  }
  reply = 'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [valid] } }] }) + '\n\ndata: [DONE]\n\n'
  await attempt(compatible)
  for (const tool_calls of [[valid], [valid, valid], [{ function: { name: definition.name, arguments: [] } }]]) {
    reply = JSON.stringify({ message: { tool_calls }, done: true }) + '\n'
    await attempt(base)
  }
})

test('local Qwen receives the actual output contract and the task thinking preference', async (t) => {
  const model = 'local/Qwen4-35B'
  const calls = await server(
    t,
    (res) => res.end('data: {"choices":[{"delta":{"content":"{}"},"finish_reason":"stop"}]}\n\n'),
    model,
  )
  const jsonSchema = { type: 'object', additionalProperties: false, properties: {} }
  const data: ModelRequest = {
    ...compatible,
    config: { provider: 'openai', model },
    responseFormat: 'json',
    jsonSchema,
    thinking: false,
  }
  assert.deepEqual(await collect(data), ['{}'])
  const body = JSON.parse(calls[1].body)
  assert.deepEqual(body.response_format, {
    type: 'json_schema',
    json_schema: { name: 'opendawn', strict: true, schema: jsonSchema },
  })
  assert.deepEqual(body.chat_template_kwargs, { enable_thinking: false })
  await collect({ ...data, thinking: true })
  assert.equal(JSON.parse(calls[3].body).chat_template_kwargs, undefined)
})

test('unsupported local options degrade individually on explicit validation errors only', async (t) => {
  const model = 'qwen3.5'
  const errors = ['Unknown argument chat_template_kwargs', 'Unsupported response_format.type json_schema']
  const calls = await server(
    t,
    (res) => {
      const error = errors.shift()
      if (error) {
        res.statusCode = 422
        res.end(JSON.stringify({ error }))
        return
      }
      res.end('data: {"choices":[{"delta":{"content":"{}"},"finish_reason":"stop"}]}\n\n')
    },
    model,
  )
  const options: ModelRequest = {
    ...compatible,
    config: { provider: 'openai', model },
    responseFormat: 'json',
    thinking: false,
    jsonSchema: { type: 'object' },
  }
  await collect(options)
  assert.equal(calls.length, 4)
  const [first, second, plain] = calls.slice(1).map((c) => JSON.parse(c.body))
  assert.deepEqual(
    second,
    Object.fromEntries(Object.entries(first).filter(([key]) => key !== 'chat_template_kwargs')),
  )
  assert.deepEqual(plain, { ...second, response_format: { type: 'json_object' } })
  errors.push('Private example exceeds context')
  await assert.rejects(collect(options), /model rejected this request/)
  assert.equal(calls.length, 6)
})
