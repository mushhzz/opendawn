import assert from 'node:assert/strict'
import { truncateSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { mainId } from '../shared/app.ts'
import type { SourceItem } from '../shared/connectors.ts'
import { Connectors } from '../server/connectors/index.ts'
import { DAY } from '../server/connectors/time.ts'
import { createRoutine, enqueue } from '../server/intent.ts'
import { mailCoverage, type MailCoverage } from '../server/proactive/coverage.ts'
import { candidates, reconcile } from '../server/proactive/state.ts'
import { Store, type Job } from '../server/store.ts'
import { addChannel, appFixture, folder, idle, job, workspace } from './harness.ts'

const now = Date.parse('2026-12-16T22:00:00Z')
const signal = new AbortController().signal
function addMail(dir: string, number: number, date = now - 60_000, request = false) {
  const title =
    number === 15 ? 'Blocked decision' : request ? 'Nightjar shipping address ' + number : 'Receipt ' + number
  writeFileSync(
    join(dir, 'client-private-' + number + '.eml'),
    [
      'From: Shannon <shannon@example.org>',
      'To: Jordan <jordan@example.org>',
      'Date: ' + new Date(date).toUTCString(),
      'Subject: ' + title,
      'Content-Type: text/plain; charset=utf-8',
      '',
      request
        ? 'Please confirm the Nightjar shipping address before the courier leaves today.'
        : 'Order confirmation for the Nightjar shipping team.',
    ].join('\r\n'),
  )
  return title
}

function publish(s: Store, j: Job, pass: MailCoverage, rows = candidates(s, j, pass.items, now)) {
  return s.atomic(() => {
    reconcile(s, j, pass.items, rows, [], now, new Set())
    return pass.commit(rows)
  })
}

test('a burst of 15 reaches triage, including the oldest decision, and an unchanged pass needs no model', async (t) => {
  const s = workspace(t)
  const kit = new Connectors(s.db, s.dir)
  kit.connectInbox()
  const j = job(s, 'check', 'checkin')
  for (let n = 1; n <= 15; n++) addMail(kit.inboxPath, n, now - n * 60_000)
  writeFileSync(join(kit.inboxPath, 'untouched.txt'), 'Not a mail source')
  const first = await mailCoverage(s, kit, j, signal, false, now)
  assert.deepEqual(first.errors, [])
  const inputs = candidates(s, j, first.items, now)
  assert.equal(inputs.length, 15)
  assert.equal(inputs.at(-1)?.title, 'Blocked decision')
  assert.ok(inputs.every((i) => i.kind === 'mail' && !i.body))
  assert.ok(publish(s, j, first))
  const second = await mailCoverage(s, kit, j, signal, false, now)
  assert.equal(second.items.length, 1)
  assert.deepEqual(candidates(s, j, second.items, now), [])
  assert.ok(publish(s, j, second))
  const saved = JSON.stringify(s.getMeta('mailCoverage', {}))
  assert.doesNotMatch(saved, /Receipt|client-private|example|Nightjar|Blocked|eml|Shannon|inbox/)
  assert.ok(!saved.includes(first.items[0].id))
  s.meta('observations', {})
  const reset = await mailCoverage(s, kit, j, signal, false, now)
  assert.deepEqual(candidates(s, j, reset.items, now), first.items)
})

test('a restart, equal dates and another burst during catch-up leave no gaps or perpetual truncation', async (t) => {
  const dir = folder(t)
  let s = new Store(dir)
  let kit = new Connectors(s.db, dir)
  kit.connectInbox()
  const j = job(s, 'check', 'checkin')
  const missing = new Set<string>()
  const passed = new Set<string>()
  try {
    for (let n = 1; n <= 97; n++) missing.add(addMail(kit.inboxPath, n))
    for (let pass = 0; pass < 14; pass++) {
      if (pass === 1) {
        s.close()
        s = new Store(dir)
        kit = new Connectors(s.db, dir)
        for (let n = 98; n <= 122; n++) missing.add(addMail(kit.inboxPath, n, now + 60_000))
      }
      const at = now + pass * 60_000
      const result = await mailCoverage(s, kit, j, signal, false, at)
      assert.deepEqual(result.errors, [])
      const rows = candidates(s, j, result.items, at)
      assert.ok(rows.length <= 20)
      if (!pass) assert.equal(rows.length, 16)
      if (pass === 1) {
        assert.ok(
          rows.some((r) => Date.parse(r.date) > now),
          'poll while catching up',
        )
        assert.ok(
          rows.some((r) => !passed.has(r.id) && Date.parse(r.date) < now),
          'resume the older query',
        )
      }
      for (const row of rows) {
        missing.delete(row.title)
        passed.add(row.id)
      }
      assert.equal(publish(s, j, result), !result.truncated)
      if (!result.truncated) break
      assert.ok(pass < 13, 'the scan must eventually finish')
    }
    assert.deepEqual([...missing], [])
    assert.equal(passed.size, 122)
    const idle = await mailCoverage(s, kit, j, signal, false, now + DAY / 2)
    assert.equal(idle.truncated, false)
    assert.deepEqual(candidates(s, j, idle.items, now), [])
    const saved = JSON.stringify(s.getMeta('mailCoverage', {}))
    assert.doesNotMatch(saved, /Receipt|client-private|example|Nightjar|Blocked|eml|Shannon|inbox/)
  } finally {
    s.close()
  }
})

test('no advancement on failed inference, cancellation, omitted or changed rows, or transaction rollback', async (t) => {
  const s = workspace(t)
  const kit = new Connectors(s.db, s.dir)
  kit.connectInbox()
  const j = job(s, 'check', 'checkin')
  for (let n = 1; n <= 30; n++) addMail(kit.inboxPath, n)
  const read = (abort = signal) => mailCoverage(s, kit, j, abort, false, now)
  const ids = (items: SourceItem[]) => items.map((r) => r.id)
  const first = await read()
  const expected = ids(first.items)
  assert.equal(first.truncated, true)
  assert.equal(expected.length, 16)
  const stop = new AbortController()
  const cancelled = await read(stop.signal)
  stop.abort()
  assert.throws(() => cancelled.commit(cancelled.items), { name: 'AbortError' })
  await assert.rejects(read(stop.signal), { name: 'AbortError' })
  assert.equal(first.commit(first.items.map((i) => ({ ...i, snippet: 'altered' }))), false)
  assert.deepEqual(s.getMeta('mailCoverage', {}), {})
  const retry = await read()
  assert.deepEqual(ids(retry.items), expected)
  assert.throws(
    () =>
      s.atomic(() => {
        publish(s, j, retry)
        throw new Error('cancel publication')
      }),
    /cancel publication/,
  )
  assert.deepEqual(s.getMeta('mailCoverage', {}), {})
  assert.deepEqual(s.getMeta('observations', {}), {})
  const partial = await read()
  assert.equal(publish(s, j, partial, partial.items.slice(0, 14)), false)
  const again = await read()
  const inputs = candidates(s, j, again.items, now)
  assert.deepEqual(ids(inputs.slice(0, 2)), expected.slice(-2))
  assert.equal(publish(s, j, again, inputs.slice(0, 2)), false)
  const final = await read()
  assert.equal(final.items.filter((i) => !expected.includes(i.id)).length, 14)
  assert.ok(publish(s, j, final))
})

test('accounts share a bounded pass and rotate across runs without hiding a quieter mailbox', async (t) => {
  const s = workspace(t)
  const kit = new Connectors(s.db, s.dir)
  const expected = new Map<string, number>()
  for (let n = 0; n < 7; n++) {
    const path = folder(t)
    const account = kit.connectFolder(path)
    const count = n === 0 ? 27 : n === 1 ? 11 : 1
    for (let m = 0; m < count; m++) addMail(path, m, now - n * 600_000)
    expected.set(account.id, count)
  }
  const j = job(s, 'check', 'checkin')
  const seen = new Map<string, Set<string>>()
  for (let pass = 0; pass < 15; pass++) {
    const next = await mailCoverage(s, kit, j, signal, false, now)
    assert.ok(next.truncated)
    assert.ok(next.items.length <= 20)
    assert.deepEqual(next.errors, [])
    for (const item of next.items) {
      const group = seen.get(item.connectorId) ?? new Set()
      group.add(item.id)
      seen.set(item.connectorId, group)
    }
    publish(s, j, next)
    if (pass === 1) assert.equal(seen.size, 7)
  }
  assert.deepEqual(new Map([...seen].map(([k, values]) => [k, values.size])), expected)
})

test('cursor scopes are separate by channel and window and removed on disconnect', async (t) => {
  const s = workspace(t)
  const kit = new Connectors(s.db, s.dir)
  const account = kit.connectInbox()
  const j = job(s, 'check', 'checkin')
  const other = job(s, 'check', 'brief', { channel: addChannel(s).id })
  for (let n = 1; n <= 28; n++) addMail(kit.inboxPath, n)
  const first = await mailCoverage(s, kit, j, signal, false, now)
  publish(s, j, first)
  const short = await mailCoverage(s, kit, j, signal, false, now, DAY)
  assert.deepEqual(short.items, first.items)
  const independent = await mailCoverage(s, kit, other, signal, false, now)
  assert.deepEqual(independent.items, first.items)
  assert.equal(candidates(s, other, independent.items, now).length, 16)
  const pending = await mailCoverage(s, kit, j, signal, false, now)
  kit.disconnect(account.id)
  assert.equal(pending.commit(pending.items), false)
  assert.deepEqual(s.getMeta('mailCoverage', {}), { positions: {}, turns: {} })
})

test('an oversized file keeps the warning without obstructing any readable messages', async (t) => {
  const s = workspace(t)
  const kit = new Connectors(s.db, s.dir)
  kit.connectInbox()
  const j = job(s, 'check', 'checkin')
  for (let i = 0; i < 37; i++) addMail(kit.inboxPath, i)
  const path = join(kit.inboxPath, 'too-large.eml')
  writeFileSync(path, '')
  truncateSync(path, 9 * 1024 * 1024)
  const covered = new Set<string>()
  for (let i = 0; i < 4; i++) {
    const page = await mailCoverage(s, kit, j, signal, false, now)
    assert.ok(page.truncated)
    assert.deepEqual(page.errors, [])
    assert.equal(publish(s, j, page), false)
    for (const item of page.items) covered.add(item.title)
    if (i === 3) assert.equal(page.items.length, 1)
  }
  assert.equal(covered.size, 37)
})

test('silent worker runs warn on partial coverage, reach off-page mail, then stay quiet without another inference', async (t) => {
  const batches: string[][] = []
  const { store: s, worker: w } = await appFixture(t, async function* (request) {
    const { records } = JSON.parse(request.messages[0].content)
    batches.push(records.map((i: SourceItem) => i.title))
    yield '{"actions":[]}'
  })
  for (let n = 1; n <= 45; n++) addMail(w.kit.inboxPath, n, Date.now() - n * 60_000)
  const run = async () => {
    const message = w.runRoutine(s.need('routines', 'checkin'), false)!
    w.kick()
    await idle(s)
    const result = s.need('messages', message.id)
    assert.equal(result.status, 'done', result.error)
    assert.ok(result.internal)
    return result
  }
  assert.ok((await run()).sourceWarning)
  assert.ok((await run()).sourceWarning)
  assert.ok(!(await run()).sourceWarning)
  assert.ok(!(await run()).sourceWarning)
  assert.equal(batches.length, 3)
  assert.ok(batches.every((rows) => rows.length <= 20))
  assert.equal(new Set(batches.flat()).size, 45)
})

test('a brief on another page links earlier mail without replaying triage or starting drafts', async (t) => {
  const batches: string[][] = []
  const { store: s, worker: w } = await appFixture(t, async function* (r) {
    const { records } = JSON.parse(r.messages[0].content)
    batches.push(records.map((v: SourceItem) => v.title))
    const record = records[8]
    yield JSON.stringify({
      actions:
        batches.length === 1
          ? [
              {
                refs: [record.id],
                kind: 'decision',
                title: 'Confirm the shipping address',
                quote: record.text,
                due: '',
                priority: 'now',
              },
            ]
          : [],
    })
  })
  s.meta('preferences', { ...s.settings, prepare: false })
  const run = async (id: string) => {
    const message = w.runRoutine(s.need('routines', id), false)!
    w.kick()
    await idle(s)
    const result = s.need('messages', message.id)
    assert.equal(result.status, 'done', result.error)
    return result
  }
  const reads: string[] = []
  w.kit.detail = async (id) => {
    reads.push(id)
    throw new Error('Unexpected full read')
  }
  const recent = w.kit.recent.bind(w.kit)
  w.kit.recent = async (opts) => {
    if (opts?.mailPage?.recheck) reads.push(opts.mailPage.recheck)
    return recent(opts)
  }
  for (let n = 1; n <= 52; n++) addMail(w.kit.inboxPath, n, Date.now() - n * 60_000, true)
  const first = await run('checkin')
  const task = s.all('tasks').find((t) => t.finding)!
  assert.ok(first.sourceWarning)
  assert.equal(first.brief?.items[0].task, task.id)
  const other = await run('brief')
  assert.ok(other.sourceWarning)
  assert.deepEqual(other.brief?.earlier, [{ id: task.id, updatedAt: task.updatedAt }])
  assert.deepEqual(other.brief?.items, [])
  assert.doesNotMatch(JSON.stringify(other), /shipping|Nightjar|Shannon|Receipt/)
  assert.ok(!batches[1].includes(task.finding!.sources[0].title))
  assert.ok((await run('checkin')).internal)
  assert.ok((await run('checkin')).internal)
  assert.equal(new Set(batches.flat()).size, 52)
  assert.ok(batches.every((rows) => rows.length <= 20))
  assert.deepEqual(reads, [])
  assert.deepEqual(s.need('tasks', task.id), task)
  assert.equal(s.all('approvals').length, 0)
})

test('a read-only watch followed by a different page prepares the original local reply exactly once', async (t) => {
  let picked = ''
  const { store: s, worker: w } = await appFixture(t, async function* (request) {
    if (request.system.includes('Classify the purpose')) yield '{"purpose":"triage"}'
    else if (request.system.includes('Triage recent records')) {
      if (picked) {
        yield '{"actions":[]}'
        return
      }
      const { records } = JSON.parse(request.messages[0].content)
      const record = records[8]
      picked = record.title
      yield JSON.stringify({
        actions: [
          {
            refs: [record.id],
            kind: 'request',
            title: 'Review Nightjar order',
            quote: record.text,
            due: '',
            priority: 'later',
          },
        ],
      })
    } else yield '{"subject":"Nightjar review","body":"Thank you for the order."}'
  })
  s.meta('preferences', { ...s.settings, prepare: true })
  const watch = createRoutine(s, {
    channel: mainId,
    kind: 'routine',
    title: 'Watch mail',
    prompt: 'Check my emails and suggest tasks',
    schedule: { type: 'interval', minutes: 15 },
  })
  const run = async (id: string) => {
    const message = w.runRoutine(s.need('routines', id), false)!
    w.kick()
    await idle(s)
    const result = s.need('messages', message.id)
    assert.equal(result.status, 'done', result.error)
  }
  const refreshes: string[] = []
  const recent = w.kit.recent.bind(w.kit)
  w.kit.recent = async (options) => {
    if (options?.mailPage?.recheck) refreshes.push(options.mailPage.recheck)
    return recent(options)
  }
  for (let n = 1; n <= 52; n++) addMail(w.kit.inboxPath, n, Date.now() - n * 60_000, true)
  await run(watch.id)
  const task = s.all('tasks').find((t) => t.finding)!
  assert.equal(task.finding?.sources[0].title, picked)
  assert.equal(s.all('approvals').length, 0)
  assert.deepEqual(refreshes, [])
  for (let n = 53; n <= 57; n++) addMail(w.kit.inboxPath, n, Date.now() - 5000)
  await run('checkin')
  assert.deepEqual(refreshes, [task.sourceId])
  assert.equal(s.all('approvals').length, 1)
  assert.equal(s.all('approvals')[0].task, task.id)
  assert.equal(s.all('approvals')[0].action.type, 'draft_email')
  await run('checkin')
  assert.equal(s.all('approvals').length, 1)
  assert.deepEqual(refreshes, [task.sourceId])
})

async function scheduledInbox(t: Parameters<typeof workspace>[0], total: number) {
  const batches: string[][] = []
  const hooks: { onBatch?: (n: number) => string | undefined } = {}
  const { store: s, worker: w } = await appFixture(t, async function* (request) {
    if (!request.system.includes('Triage recent records')) {
      yield 'A foreground reply.'
      return
    }
    const { records } = JSON.parse(request.messages[0].content)
    batches.push(records.map((r: SourceItem) => r.title))
    yield hooks.onBatch?.(batches.length) ?? '{"actions":[]}'
  })
  s.meta('preferences', {
    ...s.settings,
    prepare: false,
    background: true,
    quietStart: '00:00',
    quietEnd: '00:00',
  })
  s.patch('routines', 'brief', { enabled: false, next: null })
  s.meta('firstConnectedCheck', 'checked')
  for (let n = 1; n <= total; n++) addMail(w.kit.inboxPath, n, Date.now() - n * 60_000)
  const run = async () => {
    s.patch('routines', 'checkin', { next: Date.now() - 1 })
    w.tick()
    await idle(s)
    const message = s.all('messages').findLast((m) => m.routine === 'checkin')!
    assert.equal(message?.status, 'done', message?.error)
    return message
  }
  return { s, w, run, batches, hooks }
}

test('one idle scheduled check covers up to four pages and publishes once with no repeated model work', async (t) => {
  const { s, run, batches } = await scheduledInbox(t, 93)
  const first = await run()
  assert.equal(first.internal, true)
  assert.match(first.sourceWarning!, /mail is still unchecked/)
  assert.equal(s.all('messages').filter((m) => m.routine === 'checkin').length, 1)
  assert.deepEqual(
    batches.map((b) => b.length),
    [16, 16, 16, 16],
  )
  const second = await run()
  assert.equal(second.sourceWarning, undefined)
  assert.equal(batches.length, 6)
  assert.equal(new Set(batches.flat()).size, 93)
  assert.equal(Object.keys(s.getMeta('observations', {})).length, 93)
  const quiet = await run()
  assert.equal(quiet.sourceWarning, undefined)
  assert.equal(batches.length, 6)
  assert.equal(s.all('approvals').length, 0)
})

test('failed later assessment keeps earlier pages, retries precisely and never clears a partial warning prematurely', async (t) => {
  const { s, run, batches, hooks } = await scheduledInbox(t, 58)
  hooks.onBatch = (n) => (n === 3 ? 'not usable' : undefined)
  assert.match((await run()).sourceWarning!, /mail is still unchecked/)
  assert.equal(Object.keys(s.getMeta('observations', {})).length, 32)
  assert.equal((await run()).sourceWarning, undefined)
  assert.equal(new Set(batches.flat()).size, 58)
  assert.ok(batches[2].every((title) => batches[3].includes(title)))
  assert.equal(Object.keys(s.getMeta('observations', {})).length, 58)
})

test('a foreground request preempts catch-up while allowing the first page to publish', async (t) => {
  const { s, w, run, batches, hooks } = await scheduledInbox(t, 54)
  hooks.onBatch = (n) => {
    if (n === 2) {
      enqueue(s, { channel: mainId, text: 'Can you tell me a joke?' })
      w.kick()
    }
    return undefined
  }
  assert.match((await run()).sourceWarning!, /mail is still unchecked/)
  assert.equal(batches.length, 2)
  assert.equal(Object.keys(s.getMeta('observations', {})).length, 16)
  assert.equal(s.all('messages').at(-1)?.text, 'A foreground reply.')
  s.meta('lastInteraction', Date.now() - 6 * 60_000)
  assert.equal((await run()).sourceWarning, undefined)
  assert.equal(Object.keys(s.getMeta('observations', {})).length, 54)
})

test('the scheduled inbox path can advance through an empty page without checking new sources', async (t) => {
  const { s, w, run, batches } = await scheduledInbox(t, 48)
  const recent = w.kit.recent.bind(w.kit)
  let pages = 0
  w.kit.recent = async (opts) => {
    const result = await recent(opts)
    if (opts?.mailPage && !pages++) return { ...result, items: [] }
    return result
  }
  assert.equal((await run()).sourceWarning, undefined)
  assert.equal(pages, 3)
  assert.equal(batches.length, 2)
  assert.equal(Object.keys(s.getMeta('observations', {})).length, 32)
})
