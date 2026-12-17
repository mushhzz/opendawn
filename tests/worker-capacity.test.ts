import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { addChannel, appFixture, idle, job } from './harness.ts'
import { mainId } from '../shared/app.ts'
import type { Job } from '../server/store.ts'

async function until(ready: () => boolean) {
  for (let n = 0; n < 400; n++) {
    if (ready()) return
    await delay(5)
  }
  assert.fail('The worker did not reach the expected state')
}

async function gated(t: TestContext) {
  const gates = Array.from({ length: 8 }, () => Promise.withResolvers<void>())
  const started: string[] = []
  let count = 0,
    peak = 0
  const { store: s, worker: w } = await appFixture(t, async function* (req) {
    const gate = gates[started.length]
    const text = req.messages.at(-1)!.content
    started.push(text)
    peak = Math.max(peak, ++count)
    try {
      // Model a provider that takes time to drain even after cancellation.
      await gate.promise
      if (text.includes('throw-on-purpose')) throw Error('Isolated failure')
      yield 'Returned ' + started.length
    } finally {
      count--
    }
  })
  const channel = () => addChannel(s).id
  const add = (name: string, scope = channel(), opts: Partial<Job> = {}) =>
    s.put('jobs', { ...job(s, name, 'answer', { channel: scope }), ...opts })
  const parallel = (parallelLocal = true) => s.meta('preferences', { ...s.settings, parallelLocal })
  return {
    s,
    w,
    gates,
    started,
    add,
    parallel,
    peak: () => peak,
    async drain() {
      gates.forEach((g) => g.resolve())
      await idle(s)
    },
  }
}

test('a cancelled local call owns its slot until it stops returning tokens', async (t) => {
  const { s, w, add, parallel, gates, started, peak, drain } = await gated(t)
  assert.equal(s.settings.parallelLocal, false)
  const first = add('First slow job')
  const next = add('Second queued job')
  try {
    w.kick()
    await until(() => started.length === 1)
    w.stopMessage(first.output)
    w.kick()
    assert.equal(s.need('jobs', next.id).state, 'queued')
    await assert.rejects(
      w.withModelPreview(s.settings.model, new AbortController().signal, async () => {}),
      /busy/,
    )
    gates[0].resolve()
    await until(() => started.length === 2)
    parallel()
    add('Third simultaneous request')
    w.kick()
    await until(() => started.length === 3)
    assert.equal(s.need('messages', first.output).status, 'stopped')
    assert.equal(s.need('messages', first.output).text, '')
    assert.equal(peak(), 2)
  } finally {
    await drain()
  }
})

test('two local slots isolate failures and preserve channel order, even when turned off mid-run', async (t) => {
  const { s, w, add, parallel, gates, started, peak, drain } = await gated(t)
  parallel()
  const a = add('throw-on-purpose', mainId)
  const b = add('same channel', mainId)
  const c = add('another chat')
  const d = add('last chat')
  try {
    w.kick()
    await until(() => started.length === 2)
    assert.match(started[0], /throw-on-purpose/)
    assert.match(started[1], /another chat/)
    assert.equal(s.need('jobs', b.id).state, 'queued')
    assert.equal(s.need('jobs', d.id).state, 'queued')
    parallel(false)
    gates[0].resolve()
    await until(() => w.active.size === 1)
    assert.equal(s.need('messages', a.output).status, 'error')
    assert.equal(s.need('jobs', c.id).state, 'running')
    assert.equal(s.need('jobs', b.id).state, 'queued')
    gates[1].resolve()
    await until(() => started.length === 3)
    assert.match(started[2], /same channel/)
  } finally {
    await drain()
  }
  assert.equal(peak(), 2)
  for (const j of [b, c, d]) assert.equal(s.need('messages', j.output).status, 'done')
})

test('a local preview is exclusive and queued jobs keep their order across providers', async (t) => {
  const { s, w, add, parallel, started, gates, drain } = await gated(t)
  parallel()
  const release = Promise.withResolvers<void>()
  const preview = w.withModelPreview(s.settings.model, new AbortController().signal, () => release.promise)
  const first = add('local in main', mainId)
  const second = add('online in main', mainId, { model: { provider: 'codex', model: '' } })
  try {
    w.kick()
    assert.equal(w.active.size, 1)
    assert.ok(w.active.has('model-preview'))
    release.resolve()
    await preview
    await until(() => started.length === 1)
    assert.equal(s.need('jobs', first.id).state, 'running')
    assert.equal(s.need('jobs', second.id).state, 'queued')
    gates[0].resolve()
    await until(() => started.length === 2)
    assert.match(started[1], /online in main/)
  } finally {
    release.resolve()
    await drain()
  }
})

test('background work cannot race shared state and three jobs is the global limit', async (t) => {
  const { s, w, add, parallel, started, peak, drain } = await gated(t)
  parallel()
  add('scheduled one', undefined, { scheduled: true })
  const next = add('scheduled two', undefined, { scheduled: true })
  add('other local')
  for (const label of ['one', 'two'])
    add('online ' + label, undefined, { model: { provider: 'claude', model: '' } })
  try {
    w.kick()
    await until(() => started.length === 3)
    assert.equal(s.need('jobs', next.id).state, 'queued')
    assert.equal(w.active.size, 3)
    assert.equal(peak(), 3)
  } finally {
    await drain()
  }
  assert.equal(started.length, 5)
})
