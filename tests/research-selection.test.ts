import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mainId, type Compose } from '../shared/app.ts'
import { enqueue } from '../server/intent.ts'
import { entity } from '../server/store.ts'
import { reportIssues } from '../server/research-file.ts'
import { version } from '../server/files.ts'
import { addChannel, appFixture, idle, workspace } from './harness.ts'

const reading = {
  title: 'North hall',
  url: 'https://example.org/north',
  text: 'A private fixture excerpt for North Hall. ' + 'Hall seating. '.repeat(157) + 'The room seats 42 guests.',
  links: [],
  sources: [
    { title: 'South hall', url: 'https://example.org/south', text: 'The south room has 25 seats.' },
    { title: 'Bookings', url: 'https://example.org/book', text: 'Contact the town for opening hours.' },
  ],
}
test('a research review sends only its selected pages and opens a cited document without a live browser', async (t) => {
  const {
    store: s,
    calls,
    worker,
  } = await appFixture(t, async function* () {
    yield '# Compare the venues\n\nNorth Hall has 42 seats. South Hall has 25 seats.\n\n## References\n\nhttps://invented.example/claim'
  })
  s.addMessage({
    role: 'user',
    channel: mainId,
    text: 'Old conversation North Hall. Confidential sample number 9128.',
  })
  s.put('notes', {
    ...entity(),
    kind: 'memory',
    title: 'Venue question',
    body: 'Confidential North Hall reminder 5417.',
    enabled: true,
  })
  const token = randomUUID()
  const body: Compose = {
    channel: mainId,
    text: 'Make it about the two halls and compare the seating.',
    research: token,
    researchModel: s.settings.model,
    researchOutput: 'document',
    idempotencyKey: randomUUID(),
  }
  let consumed = 0
  const opts = {
    consumeResearch: (key: string) => {
      assert.equal(key, token)
      return consumed++ ? undefined : reading
    },
  }
  const output = enqueue(s, body, opts)
  assert.equal(enqueue(s, body, opts).id, output.id)
  assert.equal(consumed, 1)
  assert.equal(output.searchReading, true)
  assert.equal(s.jobForMessage(output.id)?.mode, 'readBrowser')
  assert.equal(s.jobForMessage(output.id)?.compose.research, undefined)
  assert.throws(() => enqueue(s, { ...body, idempotencyKey: randomUUID() }, opts), /already shared/)
  worker.kick()
  await idle(s)
  const result = s.need('messages', output.id)
  assert.equal(result.status, 'done', result.error)
  assert.equal(calls.length, 1)
  const input = JSON.stringify(calls[0])
  assert.match(input, /42 guests/)
  assert.match(input, /25 seats/)
  assert.match(input, /town for opening hours/)
  assert.doesNotMatch(input, /Confidential/)
  assert.equal(result.browser, undefined)
  assert.equal(result.browserSession, undefined)
  assert.equal(result.webSources?.length, 3)
  assert.equal(worker.browser.status().mode, 'closed')
  assert.deepEqual(s.all('approvals'), [])
  const doc = s.need('artifacts', result.artifact!)
  assert.equal(doc.kind, 'document')
  assert.deepEqual(doc.webSources, result.webSources)
  const bodyText = version(s, doc.id).body
  assert.match(bodyText, /## Sources[\s\S]*North hall[\s\S]*South hall[\s\S]*Bookings/)
  assert.doesNotMatch(bodyText, /invented\.example/)
  assert.equal(s.jobForMessage(result.id)?.research, undefined)
  assert.ok(!JSON.stringify(s.all('jobs')).includes(token))
  assert.ok(!JSON.stringify(s.all('jobs')).includes('A private fixture excerpt'))
})

test('a search review rejects a changed model, inactive channel, unknown token or mixed routing before inference', (t) => {
  const s = workspace(t)
  const session = addChannel(s, 'session')
  const model = s.settings.model
  const body: Compose = {
    channel: mainId,
    text: 'Research seating.',
    research: randomUUID(),
    researchModel: model,
  }
  let consumed = 0
  const opts = {
    consumeResearch: () => {
      consumed++
      return reading
    },
  }
  assert.throws(
    () => enqueue(s, { ...body, researchModel: { provider: 'codex', model: '' } }, opts),
    /model changed/,
  )
  assert.throws(() => enqueue(s, { ...body, channel: session.id }, opts), /regular conversation/)
  assert.throws(() => enqueue(s, { ...body, attachments: ['bad'] }, opts), /regular conversation/)
  assert.throws(() => enqueue(s, { ...body, intent: 'email' }, opts), /regular conversation/)
  assert.throws(() => enqueue(s, { ...body, browser: true }, opts), /regular conversation/)
  assert.throws(
    () => enqueue(s, { ...body, handoff: { message: randomUUID(), guard: 'foreign' } }, opts),
    /regular conversation/,
  )
  assert.throws(() => enqueue(s, body), /expired/)
  assert.equal(consumed, 0)
  assert.equal(
    s.all('messages').some((m) => m.role === 'user'),
    false,
  )
  assert.equal(s.all('jobs').length, 0)
  const result = enqueue(s, body, opts)
  const job = s.jobForMessage(result.id)!
  s.stopJob(job)
  assert.equal(s.jobForMessage(result.id)?.research, undefined)
})

test('research output controls override automatic creation, commands and mail instructions', async (t) => {
  const { store: s, calls, worker } = await appFixture(t)
  const body: Compose = {
    channel: mainId,
    text: 'Draft an email to nobody@example.org and create a document about the venue.',
    research: randomUUID(),
    researchModel: s.settings.model,
    researchOutput: 'chat',
  }
  const output = enqueue(s, body, { consumeResearch: () => ({ ...reading, sources: [] }) })
  worker.kick()
  await idle(s)
  assert.equal(calls.length, 1)
  const result = s.need('messages', output.id)
  assert.equal(result.status, 'done')
  assert.deepEqual(result.webSources, [{ title: reading.title, url: reading.url }])
  assert.equal(result.artifact, undefined)
  assert.equal(result.approval, undefined)
  assert.equal(result.text, 'A local response.')
  assert.deepEqual(s.all('approvals'), [])
})

test('research excerpts are released when generation fails or a reading is interrupted', async (t) => {
  const { store: s, worker } = await appFixture(t, async function* () {
    throw Error('Synthetic failure')
  })
  const submit = () =>
    enqueue(
      s,
      { channel: mainId, text: 'Compare the rooms.', research: randomUUID(), researchModel: s.settings.model },
      { consumeResearch: () => reading },
    )
  const result = submit()
  worker.kick()
  await idle(s)
  assert.equal(s.need('messages', result.id).status, 'error')
  assert.equal(s.jobForMessage(result.id)?.research, undefined)
  const second = submit()
  const pending = s.jobForMessage(second.id)!
  s.patch('jobs', pending.id, { state: 'running' })
  s.recover()
  assert.equal(s.jobForMessage(second.id)?.research, undefined)
  assert.equal(s.need('messages', second.id).status, 'stopped')
  assert.equal(s.liveJobs().length, 0)
})

test('the report checks ignore list numbers and footnotes while flagging unknown figures, sources and excess length', () => {
  const material = { ...reading, text: 'Seats: 1,500 per room [12].', sources: [reading.sources[0]] }
  assert.deepEqual(
    reportIssues('1. First room holds 1500 [1].\n2. Second hall seats 25 [2].', material, 'Write a report.'),
    [],
  )
  assert.deepEqual(reportIssues('First room has space for 1,500 [1].', material, 'Write a report.'), [])
  assert.match(
    reportIssues('There are 12 places [3] with data at https://example.org/unknown', material, 'Summarize').join(
      ' ',
    ),
    /12.*reference number.*URL/,
  )
  assert.match(
    reportIssues('These are ten simple words to test a strict cap.', material, 'Use under 10 words.').join(' '),
    /word limit/,
  )
  assert.deepEqual(
    reportIssues('These are ten simple words to test a strict cap.', material, 'Use at most 10 words.'),
    [],
  )
})

test('a local report gets one rewrite for unmatched figures and keeps only a better result', async (t) => {
  let calls = 0
  const { store: s, worker } = await appFixture(t, async function* () {
    yield ++calls === 1
      ? '# Venue capacity\n\n762 seats [9].'
      : '# Venue capacity\n\nNorth Hall seats 42 [1]. South Hall seats 25 [2].'
  })
  const prompt = 'Research venue capacity and prepare a short report.'
  const initial = enqueue(s, { channel: mainId, text: prompt })
  assert.equal(initial.link?.type, 'web')
  const result = enqueue(
    s,
    { channel: mainId, text: prompt, research: randomUUID(), researchModel: s.settings.model },
    { consumeResearch: () => reading },
  )
  worker.kick()
  await idle(s)
  const reply = s.need('messages', result.id)
  assert.equal(calls, 2)
  assert.equal(reply.sourceWarning, undefined)
  assert.match(version(s, reply.artifact!).body, /North Hall seats 42/)
  assert.equal(s.all('messages').filter((m) => m.role === 'user' && !m.internal && m.text === prompt).length, 1)
  assert.equal(
    s.all('messages').filter((m) => m.role === 'user' && m.task === reply.task && m.text === prompt).length,
    1,
  )
})

test('an online report has one request and an explicit warning on the message and the affected file revision', async (t) => {
  const {
    store: s,
    worker,
    calls,
  } = await appFixture(t, async function* () {
    yield '# Report\n\nThe room seats 922 people [1].'
  })
  s.meta('preferences', { ...s.settings, model: { provider: 'codex', model: '' } })
  const result = enqueue(
    s,
    { channel: mainId, text: 'Make a report.', research: randomUUID(), researchModel: s.settings.model },
    { consumeResearch: () => reading },
  )
  worker.kick()
  await idle(s)
  const reply = s.need('messages', result.id)
  assert.equal(calls.length, 1)
  assert.match(reply.sourceWarning!, /922/)
  assert.deepEqual(s.need('artifacts', reply.artifact!).webReview, { version: 1, note: reply.sourceWarning })
})
