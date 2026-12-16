import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mainId } from '../shared/app.ts'
import { answerTable } from '../server/table-answer.ts'
import { enqueue } from '../server/intent.ts'
import { attach, writeArtifact } from '../server/files.ts'
import { appFixture, idle } from './harness.ts'

const text = 'Session,Booked,Capacity\nMorning glazes,14,20\nPaper florals,17,18\nBookbinding,9,16\n'
const question =
  'Using only the attached workshop roster, which session has the fewest seats left and how many? Give total bookings across all sessions. Quote the exact CSV row for the tightest session. Does the roster say there is a waitlist?'
test('roster answers calculate availability per row and quote the exact input record', async (t) => {
  const { worker, store: s, calls } = await appFixture(t)
  const upload = await attach(s, 'roster.csv', Buffer.from(text))
  const result = enqueue(s, { text: question, channel: mainId, attachments: [upload.id] })
  worker.kick()
  await idle(s)
  const reply = s.need('messages', result.id)
  assert.equal(reply.status, 'done', reply.error)
  assert.match(reply.text, /Paper florals.+\*\*1\*\* \(18 Capacity − 17 Booked\)/)
  assert.match(reply.text, /Total bookings · \*\*40\*\*/)
  assert.match(reply.text, /doesn’t mention “waitlist”/)
  assert.match(reply.text, /\nPaper florals,17,18\n/)
  assert.doesNotMatch(reply.text, /Bookbinding/)
  assert.equal(calls.length, 0)
})

test('extremes show every tie, preserve CSV quoting and compare optional columns literally', () => {
  const t =
    'Location,Sales,Cost\r\n"Port, East","$1,123.50",$100.50\r\n"Old ""Jetty""","$1,123.50",$210.50\r\nTotal,$2247,$311\r\n'
  const a = answerTable(t, 'Which location has the highest sales? Quote the original CSV rows.')!
  assert.ok(a)
  assert.match(a, /Port, East/)
  assert.match(a, /Jetty/)
  assert.match(a, /"Old ""Jetty""","\$1,123.50",\$210.50/)
  assert.match(a, /\*\*\$1,123.5\*\*/)
  assert.match(a, /excluded 1 total row/)
  assert.match(
    answerTable(t, 'What are the total sales and average cost?')!,
    /2,247.+\n\nAverage Cost · \*\*\$155.5/s,
  )
  assert.match(answerTable(t, 'Which location has the largest profit?')!, /Port, East.*1,023/)
  assert.match(
    answerTable(
      'Name\tPoints\nChris\t9\nJo\t14\n',
      'Which has the highest Points? Quote the TSV row.',
      false,
      true,
    )!,
    /\nJo\t14\n/,
  )
})

test('only complete non-ambiguous whole-table reductions are answered directly', () => {
  for (const input of [
    'Item,Amount\nJune,1\nJuly,\n',
    'Item,Amount\nJune,1\nJuly,unknown\n',
    'Item,Amount\nJune,1\nJuly,2,3\n',
    'Item,Amount\nJune,1\nJuly,=1+2\n',
    'Item,Amount\nJune,1\nJuly,"200\n',
    'Item,Amount,Amount\nJune,1,2',
    'Item,Amount\nJune,€26\nJuly,$24',
    'Item,Amount\nJune,2\nSubtotal,2',
  ])
    assert.equal(answerTable(input, 'What is the total amount?'), undefined, input)
  for (const q of [
    'Which session has the highest capacity in December?',
    'What is the total booked for Paper florals?',
    'Show the average booked by session',
    'Which session has the highest capacity? Recommend a marketing plan.',
    'What is the weighted average capacity?',
    'Create a memo on total bookings.',
    'What are the total bookings without Bookbinding?',
    'What is the average wait time?',
  ]) {
    assert.equal(answerTable(text, q), undefined, q)
  }
})

test('a question on a saved spreadsheet evaluates formulas against the pinned revision without a model', async (t) => {
  const { store: s, worker, calls } = await appFixture(t)
  const file = writeArtifact(
    s,
    { channel: mainId, kind: 'sheet', title: 'Events' },
    'Team,Registered,Rate,Sales\nIndigo,20,14,=B2*C2\nPear,10,7,=B3*C3\nTotal,,,=SUM(D2:D3)',
    'you',
  )
  const out = enqueue(s, {
    channel: mainId,
    artifact: file.id,
    text: 'Which team has the highest sales? What are the total sales?',
  })
  writeArtifact(s, file, 'Team,Registered,Rate,Sales\nIndigo,20,14,=B2*C2\nPear,10,90,=B3*C3', 'you')
  worker.kick()
  await idle(s)
  const answer = s.need('messages', out.id)
  assert.equal(answer.status, 'done', answer.error)
  assert.match(answer.text, /Indigo.*280/)
  assert.match(answer.text, /350/)
  assert.equal(s.need('artifacts', file.id).version, 2)
  assert.equal(calls.length, 0)
})
