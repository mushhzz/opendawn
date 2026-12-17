import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { streamModel } from '../server/providers/index.ts'
import { appFixture, idle } from './harness.ts'

const model = process.env.OPENDAWN_TEST_AGENT_MODEL

// Real local inference. Only disposable .eml files and built-in schedules are
// available. This uses the actual worker and the connector's paging contract.
test(
  'local model finds two personal requests among 46 routine messages during a single idle check',
  {
    skip: !model,
    timeout: 180_000,
  },
  async (t) => {
    const sizes: number[] = []
    const { store: s, worker: w } = await appFixture(t, async function* (request) {
      const { records } = JSON.parse(request.messages[0].content)
      assert.ok(Array.isArray(records) && records.length <= 24)
      sizes.push(records.length)
      yield* streamModel(request)
    })
    s.meta('preferences', {
      ...s.settings,
      background: true,
      prepare: false,
      model: { provider: 'openai', model },
      quietStart: '00:00',
      quietEnd: '00:00',
      timezone: 'Australia/Melbourne',
    })
    s.patch('routines', 'brief', { enabled: false, next: null })
    s.meta('firstConnectedCheck', 'checked')
    const now = Date.now()
    for (let n = 0; n < 48; n++) {
      const [title, body, from] =
        n === 4
          ? [
              'Orchid venue',
              'Can you choose the Orchid venue by noon tomorrow? We cannot book until you decide.',
              'Morgan',
            ]
          : n === 43
            ? [
                'Ridge artwork',
                'Could you confirm which Ridge artwork to print? Production is blocked until you approve the proof.',
                'Robin',
              ]
            : [
                ['Receipt ' + n, 'Payment received. This is a receipt for your records.', 'Receipts'],
                [
                  'Weekly digest ' + n,
                  'Upgrade now to save 20% today. Manage your preferences or unsubscribe.',
                  'Insights',
                ],
                ['Delivery status ' + n, 'Your parcel was delivered. No action is required.', 'Delivery'],
                ['Library update ' + n, 'I will submit the figures this week. Just keeping you posted.', 'Sam'],
                ['Team notice ' + n, 'For information only. Taylor will handle the supplier call.', 'Rory'],
                ['Order ' + n, 'Your order confirmation is attached. Thank you for your purchase.', 'Store'],
              ][n % 6]
      writeFileSync(
        join(w.kit.inboxPath, n + '.eml'),
        [
          'From: ' + from + ' <' + from.toLowerCase() + '@example.org>',
          'To: Alex <alex@example.org>',
          'Date: ' + new Date(now - (50 - n) * 60_000).toUTCString(),
          'Subject: ' + title,
          'Content-Type: text/plain; charset=utf-8',
          '',
          '' + body,
        ].join('\r\n'),
      )
    }
    const run = async () => {
      s.patch('routines', 'checkin', { next: Date.now() - 1 })
      w.tick()
      await idle(s, 110_000)
      const m = s.all('messages').findLast((m) => m.routine === 'checkin')
      assert.equal(m?.status, 'done', m?.error)
      assert.equal(m?.sourceWarning, undefined)
      return m!
    }
    const first = await run()
    assert.equal(Object.keys(s.getMeta('observations', {})).length, 48)
    const tasks = s.all('tasks').filter((t) => t.status === 'suggested' && t.finding)
    assert.deepEqual(tasks.map((t) => t.finding!.sources[0].title).sort(), ['Orchid venue', 'Ridge artwork'])
    assert.equal(first.internal, false)
    assert.equal(s.all('approvals').length, 0)
    const before = sizes.length
    assert.ok(before >= 3)
    assert.equal((await run()).internal, true)
    assert.equal(sizes.length, before)
    assert.equal(s.all('tasks').filter((t) => t.finding).length, 2)
  },
)
