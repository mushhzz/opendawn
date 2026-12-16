import { test } from 'node:test'
import assert from 'node:assert/strict'
import { workspace } from './harness.ts'
import { mainId } from '../shared/app.ts'
import { version, writeArtifact } from '../server/files.ts'
import { withSpeakerNotes } from '../shared/formats.ts'

test('saved previews preserve quoted cells, evaluate formulas outside the crop and follow revisions', (t) => {
  const store = workspace(t)
  const body =
    'Name,Cost,Tax,Total,Factor\n"Salt, clay",30,5,=(B2+C2)*E2,3\nWater,1,,=B3*E3,8\nPaper,5,1,=B4+C4,1\nInk,7,2,=B5+C5,1\nOther,1,1,2,1'
  const table = writeArtifact(store, { channel: mainId, kind: 'sheet', title: 'Materials' }, body, 'you')
  assert.deepEqual(table.thumbnail, {
    cells: [
      ['Name', 'Cost', 'Tax', 'Total'],
      ['Salt, clay', '30', '5', '105'],
      ['Water', '1', '', '8'],
      ['Paper', '5', '1', '6'],
      ['Ink', '7', '2', '9'],
    ],
  })
  const next = writeArtifact(store, table, 'Name,Amount\nTea,15', 'you')
  assert.deepEqual(next.thumbnail, {
    cells: [
      ['Name', 'Amount'],
      ['Tea', '15'],
    ],
  })
  assert.equal(version(store, table.id, 1).body, body)
})

test('a presentation thumbnail only contains the cover and omits private speaker notes', (t) => {
  const store = workspace(t)
  const body =
    '# First title\n' +
    withSpeakerNotes('Opening text', 'For speaker only') +
    '\n\n---\n\n# Second slide\nOther content'
  const file = writeArtifact(store, { channel: mainId, kind: 'slides', title: 'Quarterly briefing' }, body, 'you')
  assert.deepEqual(file.thumbnail, { heading: 'First title', subtitle: 'Opening text' })
  assert.doesNotMatch(file.preview, /For speaker only/)
})
