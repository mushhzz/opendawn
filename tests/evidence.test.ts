import assert from 'node:assert/strict'
import { test } from 'node:test'
import { evidenceIssues } from '../server/evidence.ts'
import { reportIssues, selectedPages, pageReferences, evidenceReview } from '../server/research-file.ts'

const pages = [
  {
    title: 'Solar eclipse',
    text: 'A solar eclipse happens when the Moon obscures the Sun.',
    url: 'https://example.org/eclipse',
  },
  {
    title: 'Eclipses in the 21st century',
    text: 'The century includes 224 eclipses. 77 will be partial, 72 will be annular, 68 will be total and 7 will be hybrids. The longest in this century is on July 22, 2009.',
    url: 'https://example.org/lists',
  },
]
const reading = { ...pages[0], links: [], sources: pages.slice(1) }
test('check a figure against the label and the specific page, not just its presence', () => {
  const issue = reportIssues('There will be 72 total solar eclipses [2].', reading, 'Write a short note.')
  assert.match(issue.join(' '), /total.*72.*total.*68.*annular.*72/)
  assert.deepEqual(reportIssues('The events include 68 total and 72 annular eclipses [2].', reading, 'Write.'), [])
  assert.match(
    reportIssues('There will be 72 annular eclipses [1].', reading, 'Write.').join(' '),
    /\[1\] does not contain 72/,
  )
  assert.deepEqual(reportIssues('There will be 72 annular eclipses. [1] [2]', reading, 'Write.'), [])
  assert.deepEqual(
    reportIssues(
      'There will be 68 total eclipses. [2] Elsewhere, the Moon obscures the Sun [1].',
      reading,
      'Write.',
    ),
    [],
  )
  assert.match(
    evidenceIssues('July 22, 2009 set the longest duration ever recorded [2].', pages, 'Sum up.').join(' '),
    /all-time/,
  )
})
test('mismatched labels apply to price tiers and units without equating every paraphrase to an error', () => {
  const plans = [
    {
      title: 'Subscriptions',
      text: 'Starter costs $9 and Plus costs $14. The package holds 12 litres and weighs 4 kg.',
    },
  ]
  assert.match(evidenceIssues('Plus costs $9 [1].', plans, 'Summarize.').join(' '), /plus.*14/)
  assert.match(evidenceIssues('It weighs 12 kg [1].', plans, 'Summarize.').join(' '), /kg.*4/)
  assert.deepEqual(evidenceIssues('The entry package is $9. Plus is $14 [1].', plans, 'Write.'), [])
  assert.deepEqual(evidenceIssues('There are 12 containers [1].', plans, 'Write.'), [])
  assert.deepEqual(
    evidenceIssues(
      'A seat at 1,500 is possible [1].',
      [{ title: 'Seats', text: 'Capacity is 1500.' }],
      'Compare.',
    ),
    [],
  )
})
test('six reviewed pages have matching public references, only the selected material enters the request', () => {
  const source = {
    ...pages[0],
    links: [],
    sources: Array.from({ length: 7 }, (_, i) => ({
      ...pages[0],
      title: 'Page ' + (i + 2),
      url: 'https://example.org/page/' + (i + 2),
      text: 'Line'.repeat(1000),
    })),
  }
  const selected = selectedPages(source)
  assert.equal(selected.length, 6)
  assert.equal(selected.at(-1)?.source, 6)
  assert.equal(selected.at(-1)?.text.length, 3200)
  assert.deepEqual(
    pageReferences(source).map((x) => x.url),
    selected.map((x) => x.url),
  )
})

test('labels stay scoped to the cited page and unambiguous unit changes are visible', () => {
  const data = [
    { title: 'Quarter one', text: 'The parcel weighs 12 kg and shipping costs $22.' },
    { title: 'Quarter two', text: 'The parcel weighs 12 g and shipping costs £22.' },
  ]
  assert.deepEqual(evidenceIssues('The parcel weighs 12 kilograms and costs $22 [1].', data, ''), [])
  assert.deepEqual(evidenceIssues('The parcel weighs 12 g and costs £22 [2].', data, ''), [])
  assert.match(evidenceIssues('The parcel weighs 12 mg [1].', data, '').join(' '), /kg.*mg/)
  assert.match(evidenceIssues('Shipping costs £22 [1].', data, '').join(' '), /\$.*£/)
  assert.deepEqual(evidenceIssues('The parcel weighs 12 g and costs £22 [1][2].', data, ''), [])
})
test('a long table with repeated numerical data can be checked without a quadratic scan of the entire source per sentence', () => {
  const data = Array.from({ length: 6 }, (_, p) => ({
    title: 'Table ' + p,
    text: Array.from({ length: 250 }, (_, i) => i + 1 + ' bottles').join(', '),
  }))
  assert.deepEqual(evidenceIssues('We have 50 bottles [1].\n'.repeat(1800), data, ''), [])
})

test('a shortage can be expressed as people or places without a spurious swapped number', () => {
  const evidence = [
    { title: 'Workshop totals', text: 'B fits 40 people. It is 8 places short. B has 5 spare places.' },
  ]
  assert.deepEqual(evidenceIssues('A would leave us short by 8 people. B seats 40 guests.', evidence, ''), [])
})
test('attachments and calculated values support claims without adding invented citation numbers', () => {
  const material = [
    { title: 'Facts', text: 'Capacity is 45.' },
    { title: 'Local arithmetic', text: 'There are 5 places left.' },
  ]
  const required = { numbered: 1, requireCitation: true }
  assert.deepEqual(
    evidenceReview('Capacity is 45 [1]. There are 5 places left.', material, '', true, required),
    [],
  )
  assert.match(evidenceReview('Capacity is 45 [2].', material, '', true, required).join(' '), /reference number/)
  assert.match(evidenceReview('Capacity is 45.', material, '', true, required).join(' '), /inline source/)
  assert.deepEqual(evidenceReview('Capacity is 45.', material, '', true, { numbered: 0 }), [])
})

test('mixed-source comparisons separate the cited clauses and allow a comparison of both figures', () => {
  const selection = [
    { title: 'Venue', text: 'Capacity is 42 visitors.' },
    { title: 'Trip', text: 'Our group consists of 37 visitors.' },
  ]
  assert.deepEqual(
    evidenceIssues(
      'The limit is 42 visitors [1]. The group has 37 visitors [2], so it fits because 37 is less than 42.',
      selection,
      '',
    ),
    [],
  )
  assert.deepEqual(evidenceIssues('A has 42 visitors [1] and B has 37 visitors [2].', selection, ''), [])
  assert.match(
    evidenceIssues('A has 37 visitors [1] and B has 42 visitors [2].', selection, '').join(' '),
    /\[1\] does not contain 37/,
  )
})
