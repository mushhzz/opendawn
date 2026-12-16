import assert from 'node:assert/strict'
import { test } from 'node:test'
import { entity, type Job } from '../server/store.ts'
import { structuredFile, structuredGuide } from '../server/structured.ts'
import { DEFAULT_MODEL } from '../shared/providers.ts'
import { csvRows } from '../shared/formats.ts'
import { valuesOnly } from '../shared/cells.ts'

function job(text: string): Job {
  return {
    ...entity(),
    mode: 'artifact',
    state: 'queued',
    model: DEFAULT_MODEL,
    compose: { channel: 'synthetic', kind: 'sheet', text },
    output: 'dummy',
  }
}
function generate(text: string, columns: string[], rows: unknown[], previous?: string) {
  return csvRows(structuredFile(job(text), JSON.stringify({ title: 'Test sheet', columns, rows }), previous).body)
}

test('explicit budget templates preserve unknowns, recalculate after entry and respect the requested variance direction', () => {
  const text =
    'Make a budget tracker with rows for Venue, Catering and Travel. Use columns for Budget, Actual, Variance and Notes. Use formulas for actual minus budget and a totals row.'
  const rows = generate(text, ['Label', 'Amount'], ['Venue|1000', 'Unrequested|400'])
  assert.deepEqual(rows[0], ['Item', 'Budget', 'Actual', 'Variance', 'Notes'])
  assert.deepEqual(
    rows.map((row) => row[0]),
    ['Item', 'Venue', 'Catering', 'Travel', 'Total'],
  )
  assert.deepEqual(
    valuesOnly(rows).slice(1),
    ['Venue', 'Catering', 'Travel', 'Total'].map((name) => [name, '', '', '', '']),
  )
  rows[1][1] = '1000'
  rows[2][1] = '600'
  rows[1][2] = '950'
  assert.equal(valuesOnly(rows)[1][3], '-50')
  assert.equal(valuesOnly(rows)[2][3], '')
  assert.equal(valuesOnly(rows)[4][3], '-50')
  rows[2][2] = '675'
  assert.deepEqual(valuesOnly(rows)[4], ['Total', '1600', '1625', '25', ''])
  const reverse = generate(
    'Calculate remaining budget using budget minus actual. School fees 500.',
    ['Item', 'Budget', 'Actual', 'Remaining'],
    ['Fees|500|125|-375'],
  )
  assert.equal(reverse[1][3], '=B2-C2')
  assert.equal(valuesOnly(reverse)[1][3], '375')
})

test('dictated budget facts remain exact even when a compact model returns shifted or wrapped rows', () => {
  const prompt =
    'Make a sheet for an event budget. Use editable formulas for variance (actual minus budget) and a totals row. Venue budget 1000 actual 1200, Catering budget 540 actual 510, Travel budget 200 actual 180.'
  const rows = generate(
    prompt,
    ['Category', 'Budgeted Amount', 'Actual Amount', 'Variance'],
    ['-|Venue|-1000-|1200-', '-|Catering|-540-|510-', '-|Travel|-200-|180-'],
  )
  assert.deepEqual(rows, [
    ['Item', 'Budget', 'Actual', 'Variance'],
    ['Venue', '1000', '1200', '=C2-B2'],
    ['Catering', '540', '510', '=C3-B3'],
    ['Travel', '200', '180', '=C4-B4'],
    ['Total', '=SUM(B2:B4)', '=SUM(C2:C4)', '=SUM(D2:D4)'],
  ])
  assert.deepEqual(valuesOnly(rows).at(-1), ['Total', '1740', '1890', '150'])
  const amounts = generate(
    'Use Item, Actual, Budget and Variance columns. Compute actual minus budget and totals. Venue 1200/1000; Lunch 100/90.',
    ['Wrong'],
    [],
  )
  assert.deepEqual(amounts[1], ['Venue', '1200', '1000', '=B2-C2'])
  assert.equal(valuesOnly(amounts).at(-1)?.[3], '210')
})

test('monthly profit rows retain losses and total margin is computed from annual inputs', () => {
  const text =
    'Make a monthly profit spreadsheet with formulas for profit, margin % and totals. January revenue $1,200 expenses 820, February revenue $1,450 expenses 980, March revenue 880 expenses 950.'
  const rows = generate(text, ['Month|Revenue|Expenses|Profit|Margin%'], ['-|-|-|-|'])
  assert.deepEqual(rows[0], ['Month', 'Revenue', 'Expenses', 'Profit', 'Margin %'])
  const data = valuesOnly(rows)
  assert.deepEqual(
    data.slice(1).map((row) => row.slice(0, 4)),
    [
      ['January', '1200', '820', '380'],
      ['February', '1450', '980', '470'],
      ['March', '880', '950', '-70'],
      ['Total', '3530', '2750', '780'],
    ],
  )
  assert.ok(Math.abs(Number(data.at(-1)?.[4]) - 780 / 3530) < 1e-12)
  assert.equal(rows[3][3], '=B4-C4')
  rows[1][1] = '0'
  assert.equal(valuesOnly(rows)[1][4], '')
  const synonyms = generate(
    'Use formulas to calculate net profit for these 2 months.',
    ['Month', 'Income', 'Expenses', 'Profit'],
    ['Jan|90|60|120', 'Feb|100|75|40'],
  )
  assert.equal(synonyms[1][3], '=B2-C2')
  assert.equal(valuesOnly(synonyms)[2][3], '25')
})

test('a 12-month financial template keeps every month, totals and blank amounts', () => {
  const text =
    'Make a blank 12-month profit template with Month, Revenue, Expenses and Profit columns. Use formulas for profit and include annual totals.'
  const rows = generate(text, ['Month', 'Revenue', 'Expenses', 'Profit'], ['=SUMIF(A2:A13,A2,B:B)', '', ''])
  assert.equal(rows.length, 14)
  assert.deepEqual(rows[0], ['Month', 'Revenue', 'Expenses', 'Profit'])
  assert.equal(rows[1][0], 'January')
  assert.equal(rows[12][0], 'December')
  assert.equal(rows[13][0], 'Total')
  assert.match(rows[13][3], /SUM\(D2:D13\)/)
  assert.deepEqual(valuesOnly(rows)[13], ['Total', '', '', ''])
  rows[12][1] = '200'
  rows[12][2] = '50'
  assert.deepEqual(valuesOnly(rows)[13], ['Total', '200', '50', '150'])
})

test('quantity times price is editable and totals leave unit prices alone', () => {
  const rows = generate(
    'Make a sample order sheet. Use formulas for line total and totals.',
    ['Product', 'Qty', 'Unit price', 'Line total'],
    ['Cups|3|10|350', 'Plates|5|4|60'],
  )
  assert.equal(rows[1][3], '=B2*C2')
  assert.deepEqual(valuesOnly(rows)[3], ['Total', '8', '', '50'])
})

test('plain data, explicit opt-outs, scoped edits and attached data do not get replaced by guesses', () => {
  const cols = ['Item', 'Budget', 'Actual', 'Variance']
  const rows = ['Venue|100|90|10', 'Books|20|25|-5']
  for (const text of [
    'List the supplied items.',
    'No formulas, raw values only. Show actual minus budget.',
    'Make a sheet with Budget and Actual.',
  ]) {
    assert.deepEqual(generate(text, cols, rows), [cols, ...rows.map((r) => r.split('|'))])
  }
  const flattened = generate('Use values only. No formulas.', cols, ['Venue|100|95|=C2-B2'])
  assert.deepEqual(flattened[1], ['Venue', '100', '95', '-5'])
  const revised = generate(
    'Change venue actual to 90.',
    cols,
    rows,
    'Item,Budget,Actual,Variance\nVenue,100,85,=C2-B2\nBooks,20,25,=C3-B3',
  )
  assert.equal(revised[1][3], '=C2-B2')
  assert.equal(valuesOnly(revised)[1][3], '-10')
  const contextual = job('Calculate variance for these items. Venue budget 10 actual 15.')
  contextual.compose.attachments = ['local-fixture']
  assert.doesNotMatch(structuredGuide(contextual), /already has all/)
  const result = structuredFile(contextual, JSON.stringify({ title: 'Records', columns: cols, rows }))
  assert.equal(csvRows(result.body).length, 3)
  assert.throws(
    () =>
      generate(
        'Calculate profit for these 3 months.',
        ['Month', 'Revenue', 'Expenses', 'Profit'],
        ['-|January|-1000-|1200-'],
      ),
    /only numbers/,
  )
  assert.throws(
    () =>
      generate(
        'Use a formula to calculate my scores for these 2 items.',
        ['Name', 'Score'],
        ['Plan|=WEBSERVICE("external")'],
      ),
    /supported formula/,
  )
})
