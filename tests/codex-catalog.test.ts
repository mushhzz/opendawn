import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { codexCatalog } from '../server/providers/codex-catalog.ts'
import { cliStatus } from '../server/providers/cli.ts'
import { modelConfig } from '../server/schema.ts'

const posix = { skip: process.platform === 'win32' }
async function fixture(t: TestContext, mode: string) {
  const root = await mkdtemp(join(process.platform === 'linux' ? '/tmp' : tmpdir(), 'opendawn-test-codex-'))
  const before = process.env.OPENDAWN_LOCAL_ONLY
  delete process.env.OPENDAWN_LOCAL_ONLY
  t.after(async () => {
    if (before !== undefined) process.env.OPENDAWN_LOCAL_ONLY = before
    else delete process.env.OPENDAWN_LOCAL_ONLY
    await rm(root, { recursive: true, force: true })
  })
  const log = join(root, 'requests')
  const bin = join(root, 'codex')
  const stub = `#!${process.execPath}
const fs=require('node:fs')
const args=process.argv.slice(2)
const mode=${JSON.stringify(mode)}
const log=event=>fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(event)+'\\n')
log({args,leaked:Object.values(process.env).includes('PRIVATE')})
if(args.includes('status')){
  console.error(mode==='key'?'Logged in using an API key':'Logged in using ChatGPT')
  process.exit(0)
}
if(args.includes('debug')){
  if(!args.includes('--bundled')||mode==='reject')process.exit(1)
  console.log(JSON.stringify({models:[
    {slug:'gpt-backup',display_name:'GPT Backup',visibility:'list',default_reasoning_level:'medium',supported_reasoning_levels:[{effort:'medium'},{effort:'OTHER_PRIVATE'}],input_modalities:['text'],context_window:250000,base_instructions:'PRIVATE'},
    {slug:'hidden-backup',visibility:'hide'},
    {slug:'internal-backup'}]},null,2))
  process.exit(0)
}
const send=(id,result)=>console.log(JSON.stringify({id,result}))
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const event=JSON.parse(line)
 log(event)
 const {id,method,params}=event
 if(mode==='hang'){setInterval(()=>{},1000);return}
 if(mode==='malformed'){console.log('PRIVATE');return}
 if(mode==='limit'){console.log('A'.repeat(5*1024*1024));return}
 if(mode==='reject'){console.log(JSON.stringify({id,error:{message:'PRIVATE'}}));return}
 if(method==='initialize'){
   console.log(JSON.stringify({method:'account/updated',params:{email:'PRIVATE'}}))
   send(id,{userAgent:'PRIVATE'})
 }else if(method==='model/list'){
   if(mode==='empty'){send(id,{data:[]});return}
   if(mode==='badid'){send(id+1,{data:[]});return}
   if(params.cursor){
     send(id,{data:[{model:'gpt-example',displayName:'wrong'},{id:'gpt-light',isDefault:true,displayName:'SECRET',description:'person@example.com',contextWindow:100000}],nextCursor:mode==='loop'?'page2':null})
   } else send(id,{data:[
     {model:'gpt-example',id:'internal-ID',displayName:'GPT Example',description:'General writing',hidden:false,isDefault:true,defaultReasoningEffort:'medium',supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'medium'},{reasoningEffort:'medium'},{reasoningEffort:'persistent'},{reasoningEffort:'OTHER_PRIVATE'}],serviceTiers:[{id:'priority'}],inputModalities:['image','text'],instructions:'PRIVATE'},
     {model:'hidden',hidden:true},{model:'internal',visibility:'hide'},{model:'--help'},{model:'constructor'},{model:'SK-PRIVATE'},{model:'https://example.org'}],nextCursor:'page2'})
 }
})
`
  await writeFile(bin, stub, { mode: 0o700 })
  const env = {
    PATH: root,
    HOME: root,
    CODEX_HOME: root,
    OPENAI_API_KEY: 'PRIVATE',
    CLAUDE_CONFIG_DIR: 'PRIVATE',
    OPENDAWN_SECRET: 'PRIVATE',
  }
  const run = (signal = AbortSignal.timeout(4000)) => codexCatalog(root, env, signal)
  const calls = async () =>
    (await readFile(log, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
  return { root, run, calls }
}

test(
  'Codex discovery initializes stdio, follows cursors, filters private data and never opens a thread',
  posix,
  async (t) => {
    const { run, calls } = await fixture(t, 'list')
    assert.deepEqual(await run(), {
      source: 'cli',
      models: [
        {
          id: 'gpt-example',
          name: 'GPT Example',
          description: 'General writing',
          isDefault: true,
          supportsImages: true,
          efforts: ['low', 'medium', 'persistent'],
          defaultEffort: 'medium',
          supportsFastMode: true,
        },
        { id: 'gpt-light', name: 'gpt-light', contextWindow: 100000 },
      ],
    })
    const [start, ...events] = await calls()
    assert.equal(start.leaked, false)
    assert.ok(start.args.includes('app-server'))
    assert.ok(start.args.includes('stdio://'))
    assert.ok(start.args.includes('model_provider="openai"'))
    assert.deepEqual(
      events.map((e) => e.method),
      ['initialize', 'initialized', 'model/list', 'model/list'],
    )
    assert.deepEqual(events[2].params, { includeHidden: false, limit: 50, modelProvider: 'openai' })
    assert.equal(events[3].params.cursor, 'page2')
  },
)

test('an authoritative empty response never gets replaced by the bundled catalog', posix, async (t) => {
  const { run, calls } = await fixture(t, 'empty')
  assert.deepEqual(await run(), { source: 'cli', models: [] })
  assert.equal((await calls()).filter((e) => e.args).length, 1)
})

for (const reason of ['malformed', 'badid', 'loop', 'limit'])
  test('Codex can label its offline catalog after ' + reason, posix, async (t) => {
    const { run, calls } = await fixture(t, reason)
    assert.deepEqual(await run(), {
      source: 'bundled',
      models: [
        {
          id: 'gpt-backup',
          name: 'GPT Backup',
          supportsImages: false,
          efforts: ['medium'],
          defaultEffort: 'medium',
          contextWindow: 250000,
        },
      ],
    })
    const probes = (await calls()).filter((e) => e.args)
    assert.equal(probes.length, 2)
    assert.ok(probes[1].args.includes('--bundled'))
  })

test('an aborted probe and local-only mode suppress follow-up commands', posix, async (t) => {
  const { run, calls } = await fixture(t, 'hang')
  process.env.OPENDAWN_LOCAL_ONLY = '1'
  assert.deepEqual(await run(), { source: 'fallback', models: [] })
  await assert.rejects(calls(), { code: 'ENOENT' })
  delete process.env.OPENDAWN_LOCAL_ONLY
  const clock = performance.now()
  assert.deepEqual(await run(AbortSignal.timeout(650)), { source: 'fallback', models: [] })
  assert.ok(performance.now() - clock < 3200)
  assert.equal((await calls()).filter((e) => e.args).length, 1)
})

for (const mode of ['key', 'reject', 'list'])
  test('Codex sign-in and catalog errors are separate for ' + mode, posix, async (t) => {
    const { root, calls } = await fixture(t, mode)
    const path = process.env.PATH
    process.env.PATH = root
    t.after(() => {
      process.env.PATH = path
    })
    const status = await cliStatus('codex')
    assert.equal(status.available, mode !== 'key')
    assert.equal(status.catalogSource, mode === 'key' ? undefined : mode === 'reject' ? 'fallback' : 'cli')
    assert.equal(status.defaultModel, mode === 'list' ? 'gpt-example' : 'default')
    assert.deepEqual(
      status.models,
      mode === 'key' ? [] : mode === 'list' ? ['gpt-example', 'gpt-light'] : ['default'],
    )
    if (mode === 'key') assert.equal((await calls()).length, 1)
    assert.doesNotMatch(JSON.stringify(status), /PRIVATE/)
  })

test('model choices accept only per-provider effort levels and exact Claude context suffixes', () => {
  for (const [provider, model, reasoningEffort, valid] of [
    ['claude', 'claude-sample-1[1m]', 'max', true],
    ['claude', 'claude-sample-1[1m]', 'persistent', false],
    ['claude', 'sonnet[1m][1m]', 'high', false],
    ['codex', 'gpt-example', 'persistent', true],
    ['codex', 'gpt-example[1m]', 'high', false],
    ['codex', 'gpt-example', '--help', false],
    ['ollama', 'qwen3:4b', 'medium', false],
    ['openai', 'chat/vision', undefined, true],
  ]) {
    assert.equal(modelConfig.safeParse({ provider, model, reasoningEffort }).success, valid)
  }
})
