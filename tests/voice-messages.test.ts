import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mainId, type Message } from '../shared/app.ts'
import { listen } from '../server/app.ts'
import { validateRecording } from '../server/voice-messages.ts'
import { addChannel, appFixture, idle } from './harness.ts'

function wav(size = 32000) {
  const bytes = Buffer.alloc(44 + size)
  bytes.write('RIFF')
  bytes.writeUInt32LE(36 + size, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(16000, 24)
  bytes.writeUInt32LE(32000, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(size, 40)
  for (let i = 44; i + 1 < bytes.length; i += 2) bytes.writeInt16LE(Math.trunc(Math.sin(i * 0.1) * 12000), i)
  return bytes
}

async function route(t: TestContext) {
  const fixture = await appFixture(t)
  const base = await listen(fixture.server)
  const audio = wav()
  const fields = {
    text: 'Can you explain why the sky looks blue?',
    model: fixture.store.settings.model,
    channel: mainId,
    idempotencyKey: randomUUID(),
  }
  function send(changes: object = {}, bytes = audio) {
    return fetch(base + '/api/voice-messages', {
      method: 'POST',
      headers: { 'X-OpenDawn': '1', 'Content-Type': 'application/octet-stream', Origin: base },
      body: Buffer.concat([Buffer.from(JSON.stringify({ ...fields, ...changes }) + '\n'), bytes]),
    })
  }
  const count = () => Number(fixture.store.db.prepare('SELECT COUNT(*) n FROM voice_messages').get()!.n)
  return { ...fixture, base, fields, audio, send, count }
}

test('recordings require one bounded, uncompressed, correctly described 16 kHz WAV', () => {
  const first = validateRecording(wav()).info
  assert.equal(first.durationMs, 1000)
  assert.equal(first.peaks.length, 44)
  assert.ok(first.peaks.every((p) => p >= 0 && p <= 100))
  assert.equal(validateRecording(wav(32000 * 180)).info.durationMs, 180000)
  for (const size of [0, 1, 31, 999, 32000 * 180 + 2])
    assert.throws(() => validateRecording(wav(size)), /voice recording/)
  for (const offset of [0, 4, 8, 12, 16, 20, 22, 24, 28, 32, 34, 36, 40]) {
    const bad = wav()
    bad[offset] ^= 0xff
    assert.throws(() => validateRecording(bad), /voice recording/)
  }
  assert.throws(() => validateRecording(Buffer.alloc(22)))
  assert.throws(() => validateRecording(Buffer.concat([wav(), Buffer.from('junk')])))
})

test('a sent recording is stored once locally, while only the transcript reaches model context', async (t) => {
  const { send, store, calls, count, fields, audio, base } = await route(t)
  const requests = await Promise.all([send(), send()])
  assert.deepEqual(
    requests.map((r) => r.status),
    [200, 200],
  )
  const [first, second] = await Promise.all(requests.map(async (r) => (await r.json()) as Message))
  assert.equal(first.id, second.id)
  await idle(store)
  assert.equal(count(), 1)
  const user = store.all('messages').find((m) => m.voice)!
  assert.equal(user.role, 'user')
  assert.equal(user.text, fields.text)
  assert.equal(user.voice?.durationMs, 1000)
  assert.equal(user.attachments, undefined)
  assert.equal(store.all('attachments').length, 0)
  assert.equal(calls.length, 1)
  assert.ok(calls[0].messages.at(-1)!.content.includes(fields.text))
  assert.equal(calls[0].messages.at(-1)!.images?.length || 0, 0)
  const snapshot = await (await fetch(base + '/api/export')).text()
  assert.match(snapshot, /why the sky looks blue/)
  for (const text of [snapshot, JSON.stringify(calls), JSON.stringify(store.all('jobs'))]) {
    assert.doesNotMatch(text, /RIFF|UklGR|audio\/wav|"wav":/)
    assert.ok(!text.includes(audio.toString('base64').slice(0, 48)))
  }
  assert.doesNotMatch(JSON.stringify(calls), /"peaks":|"durationMs":/)
})

test('private playback supports Safari probes, seeking, replay and deletion with the original message', async (t) => {
  const { send, store, count, base, audio } = await route(t)
  const response = await send()
  assert.equal(response.status, 200)
  await idle(store)
  const user = store.all('messages').find((m) => m.voice)!
  const file = base + '/api/messages/' + user.id + '/voice'
  const read = (Range: string) => fetch(file, { headers: { Range } })
  const probe = await read('bytes=0-1')
  assert.equal(probe.status, 206)
  assert.equal(probe.headers.get('content-type'), 'audio/wav')
  assert.equal(probe.headers.get('content-range'), 'bytes 0-1/32044')
  assert.equal(probe.headers.get('accept-ranges'), 'bytes')
  assert.equal(probe.headers.get('cache-control'), 'no-store')
  assert.equal(await probe.text(), 'RI')
  const last = await read('bytes=-16')
  assert.deepEqual(Buffer.from(await last.arrayBuffer()), audio.subarray(-16))
  assert.equal((await read('bytes=49000-')).status, 416)
  assert.equal((await read('bytes=0-20,100-')).status, 416)
  const normal = await fetch(file)
  assert.deepEqual(Buffer.from(await normal.arrayBuffer()), audio)
  assert.equal((await fetch(file, { headers: { Origin: 'https://example.org' } })).status, 403)
  assert.equal(
    (await fetch(base + '/api/messages/' + user.id, { method: 'DELETE', headers: { 'X-OpenDawn': '1' } })).status,
    204,
  )
  assert.equal(count(), 0)
  assert.equal((await fetch(file)).status, 404)
})

test('rejecting a message never creates an orphan recording or a pending job', async (t) => {
  const { send, store, count, calls } = await route(t)
  const task = store.all('tasks')[0]
  const previous = store.all('messages').length
  assert.equal((await send({ channel: 'missing' })).status, 404)
  assert.equal((await send({ model: { provider: 'codex', model: '' } })).status, 409)
  assert.equal((await send({ text: '  ' })).status, 400)
  assert.equal((await send({ attachments: ['invalid'] })).status, 400)
  assert.equal((await send({}, Buffer.from('bad'))).status, 400)
  assert.equal((await send({ task: task.id, channel: addChannel(store).id })).status, 400)
  assert.equal(count(), 0)
  assert.equal(store.all('messages').length, previous)
  assert.equal(store.all('jobs').length, 0)
  assert.equal(calls.length, 0)
})

test('channel removal and workspace reset remove audio from immediate command messages', async (t) => {
  const { send, store, count, base } = await route(t)
  const channel = addChannel(store)
  const text = 'Remember that I like pears.'
  assert.equal((await send({ text, channel: channel.id })).status, 200)
  assert.equal((await send({ text, idempotencyKey: randomUUID() })).status, 200)
  assert.equal(count(), 2)
  assert.equal(
    (await fetch(base + '/api/channels/' + channel.id, { method: 'DELETE', headers: { 'X-OpenDawn': '1' } })).status,
    204,
  )
  assert.equal(count(), 1)
  store.reset()
  assert.equal(count(), 0)
  assert.equal(
    store.all('messages').some((m) => m.voice),
    false,
  )
})
