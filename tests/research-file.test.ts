import test from 'node:test'
import assert from 'node:assert/strict'
import { mainId } from '../shared/app.ts'
import { enqueue } from '../server/intent.ts'
import { decide } from '../server/reviews.ts'
import { version } from '../server/files.ts'
import { attributeDocument, pageReferences } from '../server/research-file.ts'
import { appFixture, idle } from './harness.ts'

const reading = {
  title: 'Example [news]',
  url: 'https://example.org/guide',
  links: [],
  text: 'The community hall seats 42 people.',
}
test('an approved web request creates an editable source-linked file and never revisits solely to edit it', async (t) => {
  const {
    store: s,
    worker,
    calls,
  } = await appFixture(t, async function* () {
    yield '# Hall plans\n\nPlan for 42 attendees.\n\n## Sources\n\nhttps://invented.invalid/extras'
  })
  const visits: string[] = []
  worker.browser.openApproved = async (url) => {
    visits.push(url)
    return reading
  }
  const first = enqueue(s, {
    channel: mainId,
    text: 'Read https://example.org/guide and write a project proposal based on its contents.',
  })
  worker.kick()
  await idle(s)
  assert.deepEqual(visits, [])
  assert.equal(calls.length, 0)
  const card = s.need('approvals', s.need('messages', first.id).approval!)
  assert.equal(card.state, 'pending')
  assert.equal(card.action.type, 'open_browser')
  await decide(s, worker.kit, card.id, 'approve', card.updatedAt)
  worker.kick()
  await idle(s)
  assert.deepEqual(visits, ['https://example.org/guide'])
  assert.equal(calls.length, 1)
  const task = s.need('tasks', first.task!)
  assert.ok(task.artifact, task.summary)
  const file = s.need('artifacts', task.artifact)
  assert.equal(file.kind, 'document')
  assert.equal(file.webSources?.[0].url, reading.url)
  assert.match(calls[0].messages.at(-1)!.content, /hall seats 42/)
  assert.match(version(s, file.id).body, /## Sources[\s\S]*Example news[\s\S]*https:\/\/example\.org\/guide/)
  assert.doesNotMatch(version(s, file.id).body, /invented/)
  const change = enqueue(s, { channel: mainId, text: 'Shorten this proposal.', artifact: file.id })
  worker.kick()
  await idle(s)
  assert.equal(s.need('messages', change.id).status, 'done')
  assert.equal(s.need('artifacts', file.id).version, 2)
  assert.doesNotMatch(version(s, file.id).body, /invented/)
  assert.match(version(s, file.id).body, /example\.org\/guide/)
  assert.equal(s.need('artifacts', file.id).webSources?.[0].url, reading.url)
  assert.equal(visits.length, 1)
})

test('explicit Make request can use a page after review, and the requested kind survives approval', async (t) => {
  const {
    store: s,
    worker,
    calls,
  } = await appFixture(t, async function* () {
    yield JSON.stringify({
      title: 'Hall plans',
      subtitle: '42 seats',
      slide2: 'Capacity | 42 seats | Speak to staff',
      slide3: 'Next steps | Organise chairs | Send seating plan',
    })
  })
  worker.browser.openApproved = async () => reading
  const first = enqueue(s, {
    channel: mainId,
    kind: 'slides',
    text: 'Prepare 3 pages using https://example.org/guide',
  })
  worker.kick()
  await idle(s)
  const card = s.need('approvals', s.need('messages', first.id).approval!)
  await decide(s, worker.kit, card.id, 'approve', card.updatedAt)
  worker.kick()
  await idle(s)
  const task = s.need('tasks', first.task!)
  assert.equal(task.kind, 'slides')
  assert.ok(task.artifact, task.summary)
  assert.equal(calls[0].responseFormat, 'json')
  assert.match(version(s, task.artifact).body, /42/)
})

test('the citation list is bounded, query-free, Markdown-safe and limited to actual readings', () => {
  const refs = pageReferences({
    ...reading,
    url: 'https://example.org/guide?code=private#secret',
    sources: [
      { ...reading, url: 'https://docs.example.org/manual?campaign=private' },
      { ...reading, url: 'http://localhost:3333/private' },
      { ...reading, url: reading.url },
    ],
  })
  assert.deepEqual(
    refs.map((s) => s.url),
    [reading.url, 'https://docs.example.org/manual'],
  )
  const report = attributeDocument('# Document\n\nBody.', 'document', refs)
  assert.doesNotMatch(report, /secret|private|localhost|\[news\]/)
  assert.equal(attributeDocument('column\nvalue', 'sheet', refs), 'column\nvalue')
})
