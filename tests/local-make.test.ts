import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mainId } from '../shared/app.ts'
import { attach, writeArtifact, version } from '../server/files.ts'
import { enqueue, makeKind } from '../server/intent.ts'
import { appFixture, idle, job, workspace, addChannel } from './harness.ts'
import { localMake } from '../server/local-make.ts'

const csv = 'Month,Sales,Costs\nJanuary,456,123\nFebruary,550,144\nMarch,671,181'
test('follow-up can quote and chart one prior upload, with the source still visible and unchanged', async (t) => {
  const { store: s, worker, calls } = await appFixture(t)
  const file = await attach(s, 'Q1.csv', Buffer.from(csv))
  const send = async (text: string, attachments?: string[]) => {
    const response = enqueue(s, { channel: mainId, text, attachments })
    worker.kick()
    await idle(s)
    const done = s.need('messages', response.id)
    assert.equal(done.status, 'done', done.error)
    return done
  }
  const first = await send('What are the total sales?', [file.id])
  assert.match(first.text, /1,677/)
  const second = await send('Which month had the highest costs in the CSV? Quote the row.')
  assert.match(second.text, /March,671,181/)
  const third = await send('Make a line chart of Sales from this CSV.')
  assert.ok(third.artifact)
  const item = s.need('artifacts', third.artifact)
  assert.deepEqual(item.chart, { style: 'Line', series: 'Sales' })
  assert.equal(item.kind, 'data')
  assert.equal(version(s, item.id).body, csv)
  assert.equal(calls.length, 0)
  assert.equal(s.all('messages').filter((m) => m.role === 'user' && m.attachments?.includes(file.id)).length, 3)
})

test('reading an attachment again requires the same context, enabled history and no implicit model switch', async (t) => {
  const { store: s, worker } = await appFixture(t)
  const file = await attach(s, 'Q1.csv', Buffer.from(csv))
  const third = addChannel(s)
  async function seed() {
    enqueue(s, { channel: mainId, text: 'What are the total Sales?', attachments: [file.id] })
    worker.kick()
    await idle(s)
  }
  const ask = (text: string, channel = mainId) =>
    s.jobForMessage(enqueue(s, { text, channel }).id)?.compose.attachments
  await seed()
  assert.equal(ask('Show me the same CSV.', third.id), undefined)
  assert.equal(ask('Make a new csv and keep it short.'), undefined)
  await seed()
  s.meta('preferences', { ...s.settings, history: false })
  assert.equal(ask('Make a chart from this CSV.'), undefined)
  s.meta('preferences', { ...s.settings, history: true })
  await seed()
  s.meta('preferences', { ...s.settings, model: { provider: 'codex', model: '' } })
  assert.throws(() => ask('Summarize the attached file.'), /model changed/)
  assert.equal(ask('Explain why rainbows form.'), undefined)
})

test('a pinned spreadsheet becomes a separate data file and keeps its formulas', async (t) => {
  const { store: s, worker, calls } = await appFixture(t)
  const withFormulas = 'Month,Sales,Costs\nJanuary,456,=B2/3\nFebruary,550,=B3/5\nMarch,671,=B4/2'
  const table = writeArtifact(s, { channel: mainId, title: 'Q1', kind: 'sheet' }, withFormulas, 'you')
  s.addMessage({ role: 'assistant', channel: mainId, text: 'Done.', artifact: table.id })
  const result = enqueue(s, { channel: mainId, text: 'Turn it into a donut chart of Costs.' })
  writeArtifact(s, table, 'Month,Costs\nApril,20', 'you')
  worker.kick()
  await idle(s)
  const item = s.need('artifacts', s.need('messages', result.id).artifact!)
  assert.notEqual(item.id, table.id)
  assert.deepEqual(item.chart, { style: 'Donut', series: 'Costs' })
  assert.equal(version(s, item.id).body, withFormulas)
  assert.equal(calls.length, 0)
  assert.equal(makeKind('What is a bar chart?'), undefined)
  assert.equal(makeKind('Write a report on bar charts.'), 'document')
})

test('literal boards retain the supplied names, punctuation and order, incomplete assignments stay with the model', async (t) => {
  const s = workspace(t)
  const prompt =
    'Make a whiteboard titled Zine launch. Use exactly these three columns and put each card with its owner in the specified column. Ready: Cover proof (Bo), Venue confirmed (Eli). Next: Order paper (Rui), Send invitations (Kai). Blocked: Final print quote (Ana), Sponsor logo (Uma). No other tasks.'
  const board = (text: string) => localMake(s, job(s, text, 'artifact', { kind: 'whiteboard' }))
  const file = await board(prompt)
  assert.equal(file?.title, 'Zine launch')
  assert.deepEqual(file?.body.match(/^## .+$/gm), ['## Ready', '## Next', '## Blocked'])
  assert.deepEqual(file?.body.match(/^- .+$/gm), [
    '- Cover proof (Bo)',
    '- Venue confirmed (Eli)',
    '- Order paper (Rui)',
    '- Send invitations (Kai)',
    '- Final print quote (Ana)',
    '- Sponsor logo (Uma)',
  ])
  assert.equal(await board(prompt.replace('three', 'four')), undefined)
  assert.equal(await board('Sketch a whiteboard of ideas for a craft workshop.'), undefined)
})
