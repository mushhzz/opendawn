import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { fileDraft } from '../src/native-files.ts'

function item(name: string, input: string | Uint8Array = 'Synthetic file') {
  const bytes = typeof input === 'string' ? Buffer.from(input, 'utf8') : Buffer.from(input)
  return { name, data: bytes.toString('base64'), size: bytes.length }
}
function receiver(remaining = 8) {
  const staged: File[][] = []
  const draft = fileDraft('Synthetic conversation', remaining, async (files) => {
    staged.push(files)
  })
  const ticket = draft.destination()!.token
  return { draft, staged, ticket }
}

test('Reviewed Finder data enters one draft as ordinary basename-only Files in order', async () => {
  const { draft, staged, ticket } = receiver(2)
  const first = item('Café & notes #1.MD', 'A synthetic résumé.')
  const bytes = new Uint8Array([0, 1, 2, 3, 250, 251, 252, 253, 254, 255])
  const second = item('Chart.png', bytes)
  assert.equal(staged.length, 0)
  assert.equal(draft.stage(crypto.randomUUID(), [first]), false)
  assert.equal(draft.stage(ticket, [first, second]), true)
  assert.equal(draft.stage(ticket, [first, second]), false)
  assert.equal(draft.destination(), null)
  assert.equal(staged.length, 1)
  const files = staged[0]
  assert.deepEqual(
    files.map((f) => [f.name, f.size, f instanceof File]),
    [
      [first.name, first.size, true],
      [second.name, second.size, true],
    ],
  )
  assert.equal(await files[0].text(), 'A synthetic résumé.')
  assert.deepEqual(new Uint8Array(await files[1].arrayBuffer()), bytes)
  assert.ok(files.every((file) => !('path' in file)))
})

test('Closing or changing a draft invalidates an in-flight review, including a same-title draft', () => {
  const old = receiver(),
    next = receiver()
  const files = [item('Draft.txt')]
  old.draft.revoke()
  assert.equal(old.draft.stage(old.ticket, files), false)
  assert.equal(next.draft.stage(old.ticket, files), false)
  assert.equal(old.draft.destination(), null)
  assert.deepEqual(old.staged, [])
  assert.deepEqual(next.staged, [])
})

test('Malformed Finder batches never start a partial upload or grant a replay', () => {
  const a = item('Budget.csv')
  const malformed = [
    {},
    null,
    [],
    [null],
    [a, a],
    [a, item('BUDGET.CSV')],
    [a, item('Test.txt', '')],
    [a, { ...item('Memo.md'), path: '/private/example' }],
    [a, { ...item('Memo.md'), data: '!'.repeat(a.data.length) }],
    [a, { ...item('Memo.md'), size: a.size + 1 }],
    [a, { ...item('Memo.md'), size: 15 * 1024 * 1024 + 1 }],
    [a, { ...item('Memo.md'), size: 0.5 }],
    Array.from({ length: 9 }, (_, i) => item('File ' + i + '.txt')),
    ...[
      '/tmp/report.pdf',
      'secret\\file.txt',
      '../doc.md',
      'a:b.txt',
      '.hidden.txt',
      'Test\u202e.pdf',
      'my\nfile.jpeg',
      'file\u0000.txt',
      'file.command',
      'photo.svg',
      'test.json ',
      ' '.repeat(3) + 'name.txt',
      'a'.repeat(177) + '.txt',
    ].map((name) => [a, item(name)]),
  ]
  for (const value of malformed) {
    const { draft, staged, ticket } = receiver()
    assert.equal(draft.stage(ticket, value), false)
    assert.equal(draft.stage(ticket, [a]), false)
    assert.deepEqual(staged, [])
  }
  for (const remaining of [0, 1, 9, NaN]) {
    const { draft, staged, ticket } = receiver(remaining)
    assert.equal(draft.stage(ticket, [a, item('Two.txt')]), false)
    assert.deepEqual(staged, [])
  }
})
