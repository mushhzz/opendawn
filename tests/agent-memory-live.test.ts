import assert from 'node:assert/strict'
import test from 'node:test'
import { mainId as channel } from '../shared/app.ts'
import type { ModelRequest } from '../shared/providers.ts'
import { application } from '../server/app.ts'
import { enqueue } from '../server/intent.ts'
import { changeWorkMemory, workMemoryState } from '../server/memory/work.ts'
import { streamModel } from '../server/providers/index.ts'
import { folder, idle } from './harness.ts'

const model = process.env.OPENDAWN_TEST_AGENT_MODEL
test(
  'local work recall distinguishes the current owner and lead across corrections and restart',
  { skip: !model, timeout: 150_000 },
  async (t) => {
    const dir = folder(t)
    const calls: ModelRequest[] = []
    const open = () =>
      application({
        dir,
        worker: false,
        stream: async function* (request) {
          calls.push(request)
          assert.ok(request.localEndpoint?.allowed?.())
          assert.equal(request.tools, undefined)
          yield* streamModel(request)
        },
      })
    let app = await open()
    const send = async (text: string) => {
      const { store, worker } = app
      const m = enqueue(store, { channel, text }, { desktopChat: true })
      worker.kick()
      await idle(store, 65_000)
      const result = store.need('messages', m.id)
      assert.equal(result.status, 'done', result.error)
      assert.equal(result.memoryControl, true, text)
      return result.text
    }
    try {
      const s = app.store
      s.meta('preferences', { ...s.settings, model: { provider: 'openai', model } })
      const initial = workMemoryState(s)
      assert.ok(initial.local)
      const trusted = changeWorkMemory(s, {
        action: 'trust',
        target: initial.local.fingerprint,
        value: true,
        version: initial.version,
      })
      changeWorkMemory(s, { action: 'access', option: 'recall', value: true, version: trusted.version })
      await send('Remember project Atlas.')
      await send('Remember that Mira Reed owns Atlas.')
      await send('Remember that Nia Chen leads Atlas.')
      assert.match(await send('Who owns Atlas?'), /Mira Reed/)
      await send('Actually, Rowan Hill owns Atlas now.')
      assert.equal(calls.length, 0)
      const summary = await send('What do we know about project Atlas?')
      assert.match(summary, /Rowan Hill/)
      assert.match(summary, /Nia Chen/)
      assert.doesNotMatch(summary, /Mira Reed/)
      assert.equal(calls.length, 1)
      assert.doesNotMatch(JSON.stringify(calls[0].messages), /Mira Reed/)
      assert.match(await send('And who owns it?'), /Rowan Hill/)
      assert.match(await send('And who leads it?'), /Nia Chen/)
      assert.match(await send('What does she lead?'), /Nia Chen leads Atlas/)
      await app.close()
      app = await open()
      assert.match(await send('Remind me who owns Atlas'), /Rowan Hill/)
      await send('Correction: Jo Bell now owns Atlas, not Rowan Hill.')
      const owner = await send('Who owns Atlas?')
      assert.match(owner, /Jo Bell/)
      assert.doesNotMatch(owner, /Rowan Hill|Mira Reed|Nia Chen/)
      assert.match(await send('Who leads Atlas?'), /Nia Chen/)
      assert.equal(calls.length, 1)
      assert.deepEqual(app.store.all('notes'), [])
      assert.deepEqual(app.store.all('approvals'), [])
    } finally {
      await app.close()
    }
  },
)
