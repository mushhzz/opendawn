import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { claudeCatalog } from '../server/providers/claude-catalog.ts'

// The fake executable is the only file on PATH. No installed login, home,
// user request, browser or network service is involved in these checks.
const posix = { skip: process.platform === 'win32' ? 'POSIX CLI fixture' : false }
async function fixture(t: TestContext, script: string) {
  const root = await realpath(
    await mkdtemp(join(process.platform === 'linux' ? '/tmp' : tmpdir(), 'opendawn-catalog-stub-')),
  )
  const cwd = join(root, 'empty')
  await mkdir(cwd)
  const localOnly = process.env.OPENDAWN_LOCAL_ONLY
  delete process.env.OPENDAWN_LOCAL_ONLY
  t.after(async () => {
    if (localOnly === undefined) delete process.env.OPENDAWN_LOCAL_ONLY
    else process.env.OPENDAWN_LOCAL_ONLY = localOnly
    await rm(root, { recursive: true, force: true })
  })
  const stub = join(root, 'claude')
  const record = join(root, 'request.json')
  const save = async (source: string) =>
    writeFile(
      stub,
      `#!${process.execPath}
const fs=require('node:fs')
const input=fs.readFileSync(0,'utf8')
const query=JSON.parse(input)
fs.writeFileSync(${JSON.stringify(record)},JSON.stringify({
  cwd:process.cwd(),args:process.argv.slice(2),input,env:Object.keys(process.env),
  nonessential:process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC
}))
function emit(value){process.stdout.write(JSON.stringify(value)+'\\r\\n')}
function reply(models,id=query.request_id){
  emit({type:'control_response',response:{request_id:id,subtype:'success',response:{
    models, account:{email:'PRIVATE@invalid.example'}, commands:[{name:'Unrelated'}],
    user_output_styles_dir:'/some/private/path',session_state:{input:'Unrelated'}
  }}})
}
${source}
`,
      { mode: 0o700 },
    )
  await save(script)
  const env = {
    PATH: root,
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'settings'),
    CODEX_HOME: 'forbidden',
    ANTHROPIC_AUTH_TOKEN: 'forbidden',
    CLAUDE_CODE_OAUTH_TOKEN: 'forbidden',
    ANTHROPIC_API_KEY: 'forbidden',
    CLAUDE_CODE_EFFORT_LEVEL: 'forbidden',
    NODE_OPTIONS: '--this-should-never-be-forwarded',
  }
  const run = (signal = new AbortController().signal) => claudeCatalog(cwd, env, signal)
  return { run, root, cwd, record, save, stub }
}

test(
  'one isolated SDK initialize yields alias IDs, resolved names and only explicitly supported options',
  posix,
  async (t) => {
    const fake = await fixture(
      t,
      `
    emit({type:'system',subtype:'init',tools:[],mcp_servers:[]})
    reply([{value:'unrelated'}],'earlier-discovery')
    reply([
      {value:'default',resolvedModel:'claude-opus-5-5',displayName:'Default (recommended)',
        description:'Use default · $10/$27 per Mtok',supportsEffort:true,
        supportedEffortLevels:['high','medium','low','xhigh','max','high','unknown'],supportsFastMode:true,supportsAdaptiveThinking:true},
      {value:'opus',displayName:'Opus',resolvedModel:'claude-opus-5-5',isDefault:true,
        description:'Opus 5.5 · For complex work · $10/$27 per Mtok',supportsFastMode:false,supportsEffort:true,
        supportedEffortLevels:['high','xhigh'],defaultEffortLevel:'high'},
      {value:'claude-fable-5-2[1m]',resolvedModel:'claude-fable-5-2',displayName:'Fable',
        supportedEffortLevels:['low','max'],defaultEffort:'ultra',supportsImages:true},
      {value:'sonnet',displayName:'Sonnet',resolvedModel:'claude-3-5-sonnet-20241022',contextWindow:200000,
        supportsEffort:false,supportedEffortLevels:['medium'],supportsAdaptiveThinking:false},
      {value:'haiku',displayName:'Haiku',description:'For quick answers',supportsEffort:true},
      {value:'experimental-7',displayName:'Experimental 7',description:'A new model',contextWindowTokens:32000},
      {value:'haiku',displayName:'Replacement'},
    ])
    process.stderr.write('PRIVATE session metadata')
  `,
    )
    const rows = await fake.run()
    assert.deepEqual(rows, [
      {
        id: 'default',
        resolvedModel: 'claude-opus-5-5',
        name: 'Default · Opus 5.5',
        isDefault: true,
        efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        supportsFastMode: true,
        supportsAdaptiveThinking: true,
      },
      {
        id: 'opus',
        name: 'Opus 5.5',
        resolvedModel: 'claude-opus-5-5',
        description: 'For complex work',
        supportsFastMode: false,
        efforts: ['high', 'xhigh'],
        defaultEffort: 'high',
      },
      {
        id: 'claude-fable-5-2[1m]',
        name: 'Fable 5.2',
        resolvedModel: 'claude-fable-5-2',
        contextWindow: 1_000_000,
        efforts: ['low', 'max'],
        supportsImages: true,
      },
      {
        id: 'sonnet',
        name: 'Sonnet 3.5',
        resolvedModel: 'claude-3-5-sonnet-20241022',
        contextWindow: 200000,
        supportsAdaptiveThinking: false,
      },
      { id: 'haiku', name: 'Haiku', description: 'For quick answers' },
      { id: 'experimental-7', name: 'Experimental 7', description: 'A new model', contextWindow: 32000 },
    ])
    assert.doesNotMatch(JSON.stringify(rows), /PRIVATE|Mtok|Unrelated|\$|@|earlier-discovery/)
    const { cwd, input, args, env, nonessential } = JSON.parse(await readFile(fake.record, 'utf8'))
    assert.equal(cwd, fake.cwd)
    assert.equal(nonessential, '1')
    assert.ok(env.includes('CLAUDE_CONFIG_DIR'))
    assert.doesNotMatch(JSON.stringify(env), /CODEX|AUTH_TOKEN|API_KEY|EFFORT_LEVEL|NODE_OPTIONS/)
    assert.equal(input.trim().split('\n').length, 1)
    const query = JSON.parse(input)
    assert.match(query.request_id, /^[0-9a-f-]{36}$/)
    assert.deepEqual(query, {
      type: 'control_request',
      request_id: query.request_id,
      request: { subtype: 'initialize', hooks: {}, agents: {}, skills: [] },
    })
    assert.deepEqual(args, [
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
    ])
  },
)

test(
  'catalog validation drops unsafe names, untrusted properties, pricing and spurious defaults',
  posix,
  async (t) => {
    const invalid = [
      '--run',
      'bad path',
      'file:///tmp/model',
      'https://invalid.example',
      'person@example.org',
      'trial[2m]',
      'trial[1m]tail',
      'trial..bad',
      'constructor',
      'prototype',
      'sku\n',
      'sk-ant-synthetic',
      'oauth_synthetic',
      'synthetic_api_key_demo',
      'a'.repeat(140),
      10,
      null,
    ]
    const { run } = await fixture(
      t,
      `
    reply([
      null,{},...${JSON.stringify(invalid)}.map(value=>({value})),
      {value:'first',displayName:'API key: PRIVATE',description:'bearer hidden',resolvedModel:'--permission-mode',
       supportsAdaptiveThinking:1,supportsFastMode:'yes',supportedEffortLevels:['auto','xhigh','xhigh','--execute',10],defaultEffort:'xhigh',contextWindow:1.5,isDefault:true},
      {value:'second',displayName:'Safe name',resolvedModel:'https://host.invalid/',description:'$4/$20 per Mtok',isDefault:true,supportsImages:'yes'},
      {value:'third',displayName:'Unsafe\\\\nName',description:'Contact private@example.net',contextWindow:999999999999},
      {value:'fourth',displayName:'Repeated   spaces',description:'<b>title</b>',supportedEffortLevels:['invalid']},
      {value:'fifth',displayName:'Hidden\\\\u202eName',description:'LOW PRICE',other:{raw:'PRIVATE'}},
      {value:'sixth',resolvedModel:'claude-opus-5-5[1m]',supportsEffort:'false',supportedEffortLevels:['max'],defaultEffort:'max'},
    ])
  `,
    )
    assert.deepEqual(await run(), [
      { id: 'first', name: 'first', efforts: ['xhigh'], defaultEffort: 'xhigh', isDefault: true },
      { id: 'second', name: 'Safe name' },
      { id: 'third', name: 'third' },
      { id: 'fourth', name: 'Repeated spaces' },
      { id: 'fifth', name: 'fifth' },
      { id: 'sixth', name: 'Opus 5.5', resolvedModel: 'claude-opus-5-5[1m]', contextWindow: 1_000_000 },
    ])
  },
)

test('failed, malformed, oversized or uncorrelated responses do not expose CLI details', posix, async (t) => {
  const { run, save, stub } = await fixture(t, '')
  for (const code of [
    'reply([{value:"old"}],"wrong-id")',
    'emit({type:"control_response",response:{request_id:query.request_id,subtype:"error",error:"PRIVATE"}})',
    'process.stdout.write("PRIVATE unstructured failure")',
    'reply([{value:"ok"}]);process.exitCode=3',
    'reply([{value:"first"}]);reply([{value:"second"}])',
    'reply("PRIVATE")',
    'emit({type:"assistant",message:"PRIVATE"});reply([{value:"ok"}])',
    'emit({type:"system",subtype:"init",tools:["Bash"]});reply([{value:"ok"}])',
    'emit({type:"system",subtype:"init",mcp_servers:"unexpected"});reply([{value:"ok"}])',
    'emit({type:"control_request",request:{subtype:"can_use_tool"}});reply([{value:"ok"}])',
    'reply(Array.from({length:513},()=>({value:"many"})))',
    'process.stdout.write(Buffer.alloc(1024*1024+1,32));reply([{value:"ok"}])',
  ]) {
    await save(code)
    assert.deepEqual(await run(), [], code)
  }
  await rm(stub)
  assert.deepEqual(await run(), [])
})

test('local-only mode and pre-cancelled probes never start a child', posix, async (t) => {
  const { run, record } = await fixture(t, 'reply([{value:"never"}])')
  assert.deepEqual(await run(AbortSignal.abort()), [])
  process.env.OPENDAWN_LOCAL_ONLY = '1'
  assert.deepEqual(await run(), [])
  await assert.rejects(access(record), { code: 'ENOENT' })
})

test(
  'aborting discovery also terminates a descendant holding the response pipe',
  { ...posix, timeout: 9000 },
  async (t) => {
    const { root, run } = await fixture(
      t,
      `
    const {spawn}=require('node:child_process')
    const heartbeat=require('node:path').join(__dirname,'beat')
    spawn(process.execPath,['-e', 'const fs=require("node:fs");const path=process.argv[1];setInterval(()=>fs.writeFileSync(path,String(Date.now())),30);setTimeout(()=>process.exit(0),4000)',heartbeat],
      {stdio:['ignore','inherit','ignore']})
    setInterval(()=>{},1000)
  `,
    )
    const controller = new AbortController()
    const pending = run(controller.signal)
    const heartbeat = () => readFile(join(root, 'beat'), 'utf8').catch(() => '')
    for (let i = 0; i < 150 && !(await heartbeat()); i++) await delay(15)
    assert.ok(await heartbeat())
    controller.abort()
    assert.deepEqual(await pending, [])
    await delay(60)
    const previous = await heartbeat()
    await delay(150)
    assert.equal(await heartbeat(), previous)
  },
)

test(
  'a non-exiting CLI hits a private deadline without a caller timeout',
  { ...posix, timeout: 10_000 },
  async (t) => {
    const { run } = await fixture(t, 'process.stdout.end();setInterval(()=>{},1000)')
    const start = Date.now()
    assert.deepEqual(await run(), [])
    assert.ok(Date.now() - start < 9000)
  },
)
