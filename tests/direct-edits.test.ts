import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mainId } from '../shared/app.ts'
import { slideParts, csvRows } from '../shared/formats.ts'
import { valuesOnly } from '../shared/cells.ts'
import { enqueue } from '../server/intent.ts'
import { version, writeArtifact } from '../server/files.ts'
import { directEdit } from '../server/direct-edits.ts'
import { structuredFormat, structuredFile, structuredGuide } from '../server/structured.ts'
import { workspace, appFixture, idle, job } from './harness.ts'

const deck =
  '# My bakery\n\nOpening on Saturday\n\n---\n\n# Pastry\n\n- Butter\n- Flour\n\n---\n\n# Coffee\n\n- Oat\n- Dairy'
const extra = {
  title: 'Closing the loop',
  point1: 'Acknowledge feedback',
  point2: 'Set up a call',
  point3: 'Check the result',
}

test('only the new slide is generated and the original slides are preserved in order', async (t) => {
  const {
    store: s,
    worker,
    calls,
  } = await appFixture(t, async function* () {
    yield JSON.stringify(extra)
  })
  const file = writeArtifact(s, { kind: 'slides', title: 'My bakery', channel: mainId }, deck, 'you')
  s.addMessage({ channel: mainId, role: 'assistant', artifact: file.id, text: 'Your slides are ready.' })
  const send = async (text: string) => {
    const m = enqueue(s, { channel: mainId, text })
    worker.kick()
    await idle(s)
    const done = s.need('messages', m.id)
    assert.equal(done.status, 'done', done.error)
    assert.equal(done.artifact, file.id)
    return version(s, file.id).body
  }
  const added = await send('Please add a slide on follow-up after the meeting.')
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].jsonSchema?.required, ['title', 'point1', 'point2', 'point3'])
  assert.ok(added.startsWith(deck + '\n\n---\n\n'))
  assert.equal(slideParts(added)[3].title, 'Follow-up after the meeting')
  const changed = await send('Move slide 4 before slide 2.')
  assert.deepEqual(
    slideParts(changed).map((p) => p.title),
    ['My bakery', 'Follow-up after the meeting', 'Pastry', 'Coffee'],
  )
  const renamed = await send('Rename slide 3 to “Ingredients”.')
  assert.equal(slideParts(renamed)[2].title, 'Ingredients')
  assert.equal(slideParts(renamed)[2].body, slideParts(deck)[1].body)
  assert.deepEqual(
    slideParts(await send('Remove the last slide.')).map((p) => p.title),
    ['My bakery', 'Follow-up after the meeting', 'Ingredients'],
  )
  assert.equal(version(s, file.id, 1).body, deck)
  assert.equal(calls.length, 1)
})

test('insertion handles a position or several old headings without losing any old title or notes', (t) => {
  const s = workspace(t)
  const make = (text: string) => job(s, text, 'artifact', { kind: 'slides', artifact: 'fixture' })
  const before = make('Insert one slide before slide 2 on Meeting prep.')
  const source = '## Birds\n\n- Intro\n## Owls\n- Night'
  const result = structuredFile(before, JSON.stringify(extra), source)
  assert.deepEqual(
    slideParts(result.body).map((p) => p.title),
    ['Birds', 'Meeting prep', 'Owls'],
  )
  assert.match(result.body, /## Owls\n- Night/)
  assert.deepEqual(structuredFormat(before, false, deck)?.required, ['title', 'point1', 'point2', 'point3'])
  assert.match(structuredGuide(before, deck), /only one new slide/)
  assert.throws(() => structuredFile(before, JSON.stringify({ ...extra, point3: extra.point2 }), deck), /distinct/)
  assert.throws(() => structuredFormat(make('Add a slide after slide 20'), false, deck), /1 to 3/)
  assert.throws(() => directEdit(make('Delete slide 1'), '# Only'), /at least one/)
  assert.throws(
    () =>
      structuredFormat(
        make('Add another slide on scaling'),
        false,
        Array.from({ length: 24 }, (_, i) => '# Slide ' + i).join('\n---\n'),
      ),
    /24 slides/,
  )
  assert.equal(
    structuredFormat(make('Add a slide on apples and update the title'), false, deck)?.required?.length,
    5,
  )
  assert.equal(structuredFormat(make('Add two slides'), false, deck)?.required?.length, 6)
})

test('literal sheet edits keep sparse cells and formulas, recalculate dependents and reject broken references', async (t) => {
  const { store: s, worker, calls } = await appFixture(t)
  const body =
    'Item,Plan,Actual,Variance\n"Hall, A",600,740,=C2-B2\nFood,90,100,=C3-B3\nTotal,=SUM(B2:B3),=SUM(C2:C3),=C4-B4'
  const file = writeArtifact(s, { channel: mainId, title: 'Budget', kind: 'sheet' }, body, 'you')
  s.addMessage({ channel: mainId, role: 'assistant', artifact: file.id, text: 'Your budget is ready.' })
  const send = async (text: string) => {
    const m = enqueue(s, { channel: mainId, text })
    worker.kick()
    await idle(s)
    const done = s.need('messages', m.id)
    assert.equal(done.status, 'done', done.error)
    assert.equal(done.artifact, file.id)
    return csvRows(version(s, file.id).body)
  }
  const updated = await send('Set B2 to 700.')
  assert.equal(updated[1][0], 'Hall, A')
  assert.equal(updated[1][3], '=C2-B2')
  assert.deepEqual(valuesOnly(updated).at(-1), ['Total', '790', '840', '50'])
  const changed = await send('Change cell C3 to =B3+40')
  assert.deepEqual(valuesOnly(changed).at(-1), ['Total', '790', '870', '80'])
  const inserted = await send('Insert a row before row 4')
  assert.equal(inserted[4][1], '=SUM(B2:B4)')
  assert.equal((await send('Delete row 4'))[3][1], '=SUM(B2:B3)')
  assert.equal((await send('Clear C3'))[2][2], '')
  assert.equal(calls.length, 0)
  assert.equal(version(s, file.id, 1).body, body)
  const edit = (text: string) => directEdit(job(s, text, 'artifact', { artifact: file.id, kind: 'sheet' }), body)
  assert.throws(() => edit('Set B2 to =B2'), /itself/)
  assert.throws(() => edit('Set Z500 to 92'), /outside/)
  assert.throws(() => edit('Delete column B'), /broken cell/)
  assert.equal(edit('Set B2 to the current forecast'), undefined)
  assert.equal(edit('Set B2 to 32 and add two rows'), undefined)
})

test('a named cell edit keeps row labels, other values, formulas and the original version', async (t) => {
  const {
    store: s,
    worker,
    calls,
  } = await appFixture(t, async function* () {
    yield JSON.stringify({ title: 'Sales', columns: ['Month', 'Revenue'], rows: ['A|1200', 'B|1500', 'C|880'] })
  })
  const body = 'Month,Revenue,Net sales\nJanuary,1200,=B2-100\nFebruary,1450,=B3-100\nMarch,880,=B4-100'
  const file = writeArtifact(s, { channel: mainId, title: 'Sales', kind: 'data' }, body, 'you')
  const reply = enqueue(s, {
    channel: mainId,
    kind: 'data',
    artifact: file.id,
    text: 'Change February revenue to 1500. Keep all three months and every other value unchanged.',
  })
  worker.kick()
  await idle(s)
  const done = s.need('messages', reply.id)
  assert.equal(done.status, 'done', done.error)
  assert.equal(done.artifact, file.id)
  assert.equal(calls.length, 0)
  assert.equal(version(s, file.id, 1).body, body)
  assert.equal(version(s, file.id).body, body.replace('1450', '1500'))
  const edit = (text: string, source = body) =>
    directEdit(job(s, text, 'artifact', { artifact: file.id, kind: 'sheet' }), source)
  assert.equal(
    edit('Update West End net sales to -2.45.', 'Town,Net Sales\nWest End,12\nEast'),
    'Town,Net Sales\nWest End,-2.45\nEast',
  )
  assert.equal(edit('Change March revenue to 880.'), body)
  assert.throws(() => edit('Set March revenue to 10.', body + '\nmarch,25'), /More than one/)
  assert.throws(() => edit('Set March revenue to 10.', body.replace('Net sales', 'Revenue')), /More than one/)
  assert.throws(() => edit('Set March net sales to 10.'), /formula/)
  assert.equal(edit('Change March revenue to 50 and delete January.'), undefined)
  assert.equal(edit('Change April revenue to 50.'), undefined)
  assert.equal(edit('Change March revenue to the monthly average.'), undefined)
})

test('literal document replacements are case sensitive and require explicit all for repeated phrases', async (t) => {
  const { store: s, worker, calls } = await appFixture(t)
  const body = '# Workshop\n\nDeadline: Friday\n\nPickup: Friday\n'
  const file = writeArtifact(s, { channel: mainId, title: 'Workshop', kind: 'document' }, body, 'you')
  const edit = (text: string) =>
    directEdit(job(s, text, 'artifact', { artifact: file.id, kind: 'document' }), body)
  assert.throws(() => edit('Replace "Friday" with "Monday"'), /several/)
  assert.throws(() => edit('Replace "friday" with "Monday"'), /capitalization/)
  s.addMessage({ channel: mainId, role: 'assistant', artifact: file.id, text: 'Your schedule is ready.' })
  const msg = enqueue(s, { channel: mainId, text: 'Replace all “Friday” with “Wednesday”.' })
  worker.kick()
  await idle(s)
  assert.equal(s.need('messages', msg.id).artifact, file.id)
  assert.equal(calls.length, 0)
  assert.equal(version(s, file.id).body, body.replaceAll('Friday', 'Wednesday'))
  assert.equal(version(s, file.id, 1).body, body)
})
