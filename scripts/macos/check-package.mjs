// Exercise the installed bundle from an empty, disposable working directory
// using its private Node, browser, production dependencies and speech weights.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'

const bundle = resolve(process.argv[2] || 'OpenDawn.app')
const workspace = join(bundle, 'Contents/Resources/Workspace')
const node = join(bundle, 'Contents/Helpers/node')
const launcher = join(bundle, 'Contents/MacOS/OpenDawn')
execFileSync('/usr/bin/codesign', ['--verify', '--strict', bundle])
execFileSync(launcher, ['--check'])
const user = 'Packaged test ' + randomUUID()
const temp = mkdtempSync(join(tmpdir(), 'opendawn-packaged-'))
const profile = join(temp, 'Application Support', 'OpenDawn')
mkdirSync(profile, { recursive: true, mode: 0o700 })
let processHandle
try {
  const reserve = createServer()
  reserve.listen(0, '127.0.0.1')
  await once(reserve, 'listening')
  const port = reserve.address().port
  reserve.close()
  await once(reserve, 'close')
  const env = {
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: temp,
    TMPDIR: temp,
    OPENDAWN_NAME: user,
    OPENDAWN_LOCAL_ONLY: '1',
    LANG: 'en_US.UTF-8',
  }
  const base = 'http://127.0.0.1:' + port
  async function start() {
    const child = spawn(node, [join(workspace, 'server/main.ts'), '--packaged', '--port', String(port)], {
      cwd: profile,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    processHandle = child
    let output = ''
    child.on('error', (err) => {
      output += err.message
    })
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (data) => {
        output = (output + String(data)).slice(-4000)
      })
    for (let i = 0; i < 200; i++) {
      if (output.includes('OpenDawn is running at ' + base)) return
      if (child.exitCode !== null || child.signalCode) break
      await wait(80)
    }
    throw Error('Bundled service failed to start. ' + output)
  }
  async function stop() {
    const child = processHandle
    if (!child || child.exitCode !== null || child.signalCode) return
    const exited = once(child, 'exit')
    child.kill('SIGTERM')
    const timeout = setTimeout(() => child.kill('SIGKILL'), 9000)
    const [code] = await exited
    clearTimeout(timeout)
    assert.equal(code, 0, 'The app should shut down without force.')
    processHandle = undefined
  }
  async function request(path, body) {
    const binary = Buffer.isBuffer(body)
    const response = await fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers:
        body === undefined
          ? {}
          : {
              'X-OpenDawn': '1',
              Origin: base,
              'Content-Type': binary ? 'application/octet-stream' : 'application/json',
            },
      body: body === undefined ? undefined : binary ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    })
    if (!response.ok)
      throw Error('Package test ' + path + ' ' + response.status + ' ' + (await response.text()).slice(0, 350))
    return response
  }
  async function json(path, body) {
    return (await request('/api/' + path, body)).json()
  }
  await start()
  const state = await json('state')
  assert.equal(state.settings.name, user)
  assert.equal(state.settings.model.provider, 'ollama')
  assert.ok(state.voiceReady)
  assert.equal(
    state.messages.some((m) => m.role === 'user'),
    false,
  )
  const html = await (await request('/')).text()
  assert.match(html, /OpenDawn/)
  const assets = Array.from(html.matchAll(/(?:href|src)="(\/assets\/[^"]+)"/g), (m) => m[1])
  assert.ok(assets.length)
  for (const asset of assets) assert.ok((await (await request(asset)).arrayBuffer()).byteLength > 0)
  console.log('PASS  Bundled Node, client, model defaults and clean workspace.')
  const doc = await json('artifacts', {
    kind: 'document',
    channel: 'everything',
    title: 'Workshop',
    body: '# Workshop\n\nOur next meeting is at 14:00.',
  })
  const download = async (id, format) =>
    Buffer.from(await (await request('/api/artifacts/' + id + '/download?format=' + format)).arrayBuffer())
  const word = await download(doc.id, 'docx')
  assert.equal(word.toString('ascii', 0, 2), 'PK')
  const pdf = await download(doc.id, 'pdf')
  assert.equal(pdf.toString('ascii', 0, 5), '%PDF-')
  const roundTrip = await json('import-preview?name=workshop.pdf', pdf)
  assert.match(roundTrip.body, /next meeting/)
  const other = [
    ['sheet', 'xlsx', 'Stock,Count\nMugs,12'],
    ['slides', 'pptx', '# Workshop\n\n- Doors at 14:00'],
  ]
  for (const [kind, format, body] of other) {
    const result = await json('artifacts', { kind, body, channel: 'everything', title: kind })
    assert.equal((await download(result.id, format)).toString('ascii', 0, 2), 'PK')
  }
  console.log('PASS  Bundled Chromium, PDF round trip, Word, Excel and PowerPoint.')
  // macOS supplies both tools. Rendering to a file does not play audio.
  const original = join(temp, 'input.aiff'),
    raw = join(temp, 'samples.caf')
  execFileSync('/usr/bin/say', ['-o', original, 'Please remember the meeting on Monday morning.'])
  execFileSync('/usr/bin/afconvert', ['-f', 'caff', '-d', 'LEI16@16000', '-c', '1', original, raw])
  const caf = readFileSync(raw)
  let pcm
  for (let offset = 8; offset + 12 <= caf.length;) {
    const id = caf.toString('ascii', offset, offset + 4)
    const length = Number(caf.readBigInt64BE(offset + 4))
    if (id === 'data') {
      pcm = caf.subarray(offset + 16, length < 0 ? undefined : offset + 12 + length)
      break
    }
    assert.ok(length >= 0)
    offset += 12 + length
  }
  assert.ok(pcm && pcm.length > 16000)
  const { text } = await json('transcribe', pcm)
  assert.match(text, /meeting|monday|morning/i)
  console.log('PASS  Offline Whisper and signed native dependencies processed synthetic speech.')
  if (process.env.OPENDAWN_TEST_APP_OLLAMA === '1') {
    const answer = await json('messages', { channel: 'everything', text: 'Reply with only the word orange.' })
    let message
    for (let i = 0; i < 150; i++) {
      message = (await json('state')).messages.find((m) => m.id === answer.id)
      if (message && ['done', 'error', 'stopped'].includes(message.status)) break
      await wait(250)
    }
    assert.equal(message.status, 'done', message.error)
    assert.match(message.text, /orange/i)
    console.log('PASS  Live local Ollama response through the bundled server.')
  }
  await stop()
  await start()
  const after = await json('state')
  assert.equal(after.settings.name, user)
  assert.ok(after.artifacts.some((file) => file.id === doc.id))
  await stop()
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', bundle])
  console.log(
    'PASS  Restart preserved the separate profile, the signature still verifies, and the app exited cleanly.',
  )
} finally {
  if (processHandle && processHandle.exitCode === null && !processHandle.signalCode) {
    const exited = once(processHandle, 'exit').catch(() => {})
    processHandle.kill('SIGTERM')
    const guard = setTimeout(() => processHandle.kill('SIGKILL'), 5000)
    await exited
    clearTimeout(guard)
  }
  rmSync(temp, { recursive: true, force: true })
}
