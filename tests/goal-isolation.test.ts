import test from 'node:test'
import assert from 'node:assert/strict'
import { mainId } from '../shared/app.ts'
import { attach } from '../server/files.ts'
import { enqueue } from '../server/intent.ts'
import { loadGoal, runCommand } from '../server/goals/state.ts'
import { appFixture, idle } from './harness.ts'

for (const phase of ['ready', 'complete'] as const) {
  test(
    'the regular channel cannot inherit a ' + phase + ' goal’s attachments, even by quoting its input',
    async (t) => {
      const {
        store: s,
        worker: w,
        calls,
      } = await appFixture(t, async function* (request) {
        if (request.system.includes('Propose a short work plan'))
          yield JSON.stringify({
            title: 'Meeting notes',
            sources: false,
            web: false,
            query: '',
            steps: [{ kind: 'analysis', instruction: 'Read the notes.' }],
          })
        else yield 'The summary is ready.'
      })
      const model = { provider: 'codex' as const, model: '' }
      s.meta('preferences', { ...s.settings, model })
      const file = await attach(s, 'sensitive.txt', Buffer.from('Private attachment 19076'))
      const goal = enqueue(s, {
        channel: mainId,
        text: '/goal Summarize these materials.',
        attachments: [file.id],
      })
      w.kick()
      await idle(s)
      const initial = loadGoal(s, goal.id)
      assert.equal(initial.card.phase, 'ready')
      assert.doesNotMatch(JSON.stringify(calls), /sensitive\.txt|19076/)
      if (phase === 'complete') {
        runCommand(
          w,
          goal.id,
          {
            action: 'start',
            revision: initial.card.revision,
            model,
            confirmOnline: true,
            steps: [{ kind: 'analysis', instruction: 'Read the notes.' }],
          },
          () => undefined,
        )
        w.kick()
        await idle(s)
        assert.match(JSON.stringify(calls.at(-1)), /19076/)
      }
      assert.equal(loadGoal(s, goal.id).card.phase, phase)
      const reviewed = calls.length
      for (const quote of [undefined, initial.j.input, goal.id]) {
        const message = enqueue(s, { channel: mainId, text: 'Summarize it.', quote })
        assert.equal(s.jobForMessage(message.id)?.compose.attachments, undefined)
        w.kick()
        await idle(s)
        assert.equal(s.need('messages', message.id).status, 'done')
      }
      assert.equal(calls.length, reviewed + 3)
      assert.doesNotMatch(JSON.stringify(calls.slice(reviewed)), /sensitive\.txt|19076/)
      // Reattaching the same file is an explicit selection, still supported.
      const attached = enqueue(s, { channel: mainId, text: 'Summarize this file.', attachments: [file.id] })
      assert.deepEqual(s.jobForMessage(attached.id)?.compose.attachments, [file.id])
      w.kick()
      await idle(s)
      assert.match(JSON.stringify(calls.at(-1)), /19076/)
    },
  )
}

for (const change of ['during read', 'during generation'] as const) {
  test('a retained Apple connector cannot authorize goal work after access is lost ' + change, async (t) => {
    let status: 'connected' | 'denied' | 'offline' = 'offline'
    const {
      store: s,
      worker: w,
      calls,
    } = await appFixture(t, async function* (request) {
      if (request.system.includes('Propose a short work plan')) {
        yield JSON.stringify({
          title: 'Meeting notes',
          sources: true,
          web: false,
          query: '',
          steps: [{ kind: 'document', instruction: 'Create a meeting memo.' }],
        })
        return
      }
      if (change === 'during generation') status = 'denied'
      yield '# Discard this file\n\nPrivate meeting 9218 [1].'
    })
    const id = '3fb349d1-1eda-4a20-9e39-8f1f70ffc620'
    w.kit.list = () => [
      {
        id,
        kind: 'apple',
        apple: 'calendar',
        appleStatus: status,
        createdAt: '2026-01-01T00:00:00Z',
        name: 'Synthetic calendar',
        sources: ['event'],
        actions: [],
      },
    ]
    let reads = 0
    w.kit.recent = async () => {
      reads++
      if (change === 'during read') status = 'offline'
      return {
        items: [
          {
            id: 'local-event',
            title: 'Private meeting 9218',
            connectorId: id,
            kind: 'event',
            source: 'Calendar',
            date: new Date().toISOString(),
            snippet: 'Private meeting 9218',
          },
        ],
        errors: [],
        truncated: false,
      }
    }
    const goal = enqueue(s, { channel: mainId, text: '/goal Check my calendar and write a meeting memo.' })
    w.kick()
    await idle(s)
    const plan = loadGoal(s, goal.id)
    const start = () =>
      runCommand(
        w,
        goal.id,
        {
          action: 'start',
          revision: plan.card.revision,
          model: s.settings.model,
          reviewer: { provider: 'codex', model: '' },
          confirmOnline: true,
          steps: [
            { kind: 'sources', instruction: '' },
            { kind: 'document', instruction: 'Write the meeting memo.' },
          ],
          connections: [id],
        },
        () => undefined,
      )
    assert.throws(start, /source changed/)
    status = 'denied'
    assert.throws(start, /source changed/)
    status = 'connected'
    start()
    w.kick()
    await idle(s)
    const { card } = loadGoal(s, goal.id)
    assert.equal(reads, 1)
    assert.equal(card.phase, 'blocked')
    assert.match(card.detail!, /connection changed/)
    assert.equal(s.all('artifacts').length, 0)
    assert.equal(s.all('approvals').length, 0)
    assert.equal(calls.length, change === 'during read' ? 1 : 2)
    assert.ok(!calls.some((call) => call.config.provider === 'codex'))
  })
}
