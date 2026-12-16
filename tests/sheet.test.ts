import assert from 'node:assert/strict'
import { test } from 'node:test'
import { strFromU8, unzipSync, zipSync, strToU8 } from 'fflate'
import {
  calculations,
  columnLabel,
  copyFormula,
  fillDown,
  inputNumber,
  numberCell,
  spliceSheet,
  valuesOnly,
} from '../shared/cells.ts'
import { csvRows, toCsv } from '../shared/formats.ts'
import { excel } from '../server/files/excel.ts'
import { officeText } from '../server/files.ts'

const values = (formulas: string[]) => valuesOnly([formulas])[0]

test('finance inputs cover accounting, percentages, grouped amounts and identifier safety', () => {
  assert.equal(numberCell('($1,200.08)'), -1200.08)
  assert.equal(numberCell('€-42.01'), -42.01)
  assert.equal(numberCell('-£2,034.00'), -2034)
  assert.equal(numberCell('1.5%'), 0.015)
  assert.equal(numberCell('1.5e-2'), 0.015)
  for (const text of ['', '1,23', '1,0,00', '7 750', '4/10', '--2', '(+4)', '1e400'])
    assert.equal(numberCell(text), null)
  for (const id of ['00123', '1234567890123456']) assert.equal(inputNumber(id), null)
  assert.deepEqual([0, 25, 26, 255].map(columnLabel), ['A', 'Z', 'AA', 'IV'])
})

test('financial arithmetic, rounding, loan payments and lazy conditions have finite results', () => {
  assert.deepEqual(
    values([
      '=2+3*4',
      '=(2+3)^2',
      '=10%*300',
      '=2^3^2',
      '=1E-2+0.04',
      '=ROUND(-1.005,2)',
      '=ROUND(125,-1)',
      '=ABS(-5)',
      '=ROUND(PMT(6%/12,360,300000),2)',
      '=PMT(0,12,1200)',
      '=IF(1<=2,"A & B",1/0)',
      '=IFERROR(4/0,"")',
      '=AND(2>=2,3<>9)',
      '=OR(FALSE,5<3)',
      '="a"="A"',
      '=IF(TRUE,"He said ""Hello""","")',
    ]),
    [
      '14',
      '25',
      '30',
      '64',
      '0.05',
      '-1.01',
      '130',
      '5',
      '-1798.65',
      '-100',
      'A & B',
      '',
      'TRUE',
      'FALSE',
      'TRUE',
      'He said "Hello"',
    ],
  )
})

test('aggregates ignore empty cells and text, include zero and support grouped spend', () => {
  const rows = [
    ['Team', 'Hours', 'Rate'],
    ['Red', '2', '$15'],
    ['Blue', '3', '10'],
    ['Red', '', '0'],
    ['Blue', '4', 'pending'],
    ['=SUMPRODUCT(B2:B5,C2:C5)', '=SUMIF(A2:A5,"Red",B2:B5)', '=COUNTIF(B2:B5,">=3")'],
    ['=COUNT(B2:C5)', '=AVERAGE(B2:B5)', '=MIN(C2:C5)'],
    ['=MAX(C2:C5)', '=COUNT(B4,C4)', '=SUM(B2:C5,5)'],
  ]
  assert.deepEqual(valuesOnly(rows).slice(5), [
    ['60', '2', '2'],
    ['6', '3', '0'],
    ['15', '1', '39'],
  ])
  assert.equal(calculations([['50'], ['unknown'], ['=COUNTIF(A1:A2,">0")']])(2, 0), '1')
  const before = valuesOnly(rows)
  rows[1][1] = '10'
  assert.equal(valuesOnly(rows)[5][0], '180')
  assert.equal(before[5][0], '60')
})

test('formula errors stay local, distinguish mistakes and bound expression, reference and range work', () => {
  const rows = [['=B1', '=C1', '=A1', '=1/0', '=D1+1', '=NOTREAL(2)', '=A500', '=2+', '=10^500', '=3*6']]
  assert.deepEqual(valuesOnly(rows)[0], [
    '#CYCLE!',
    '#CYCLE!',
    '#CYCLE!',
    '#DIV/0!',
    '#DIV/0!',
    '#NAME?',
    '#REF!',
    '#VALUE!',
    '#NUM!',
    '18',
  ])
  const read = calculations([['=AVERAGE(B1:B1)', '', '=IFERROR(1/0,7)', '=IF(TRUE,42,WEBSERVICE("remote"))']])
  assert.equal(read.detail(0, 0).error, '#DIV/0!')
  assert.equal(read.detail(0, 2).formula, 'IFERROR(1/0,7)')
  assert.equal(read.detail(0, 3).formula, undefined)
  for (const source of [
    '=' + '1'.repeat(1001),
    '=' + '+1'.repeat(150),
    '=' + '('.repeat(50) + '1' + ')'.repeat(50),
  ]) {
    assert.equal(calculations([[source]])(0, 0), '#LIMIT!')
  }
  const chain = Array.from({ length: 100 }, (_, r) => [r === 99 ? '1' : '=A' + (r + 2)])
  assert.equal(calculations(chain)(0, 0), '#LIMIT!')
  const big = Array.from({ length: 2000 }, () => Array(10).fill('1'))
  big[0][0] = '=SUM(B1:J2000)'
  assert.equal(calculations(big)(0, 0), '#LIMIT!')
})

test('copying formulas respects fixed coordinates and string literals while filling only adjacent blanks', () => {
  assert.equal(copyFormula('=IF($A2="A2",B$1+$C$9,SUM(D2:E2))', 2, 1), '=IF($A4="A2",C$1+$C$9,SUM(E4:F4))')
  const rows = [
    ['A', 'B'],
    ['1', '=A2*2'],
    ['3', ''],
    ['10', ''],
    ['12', '4'],
    ['15', ''],
  ]
  const next = fillDown(rows, 1, 1)
  assert.deepEqual(
    next.map((row) => row[1]),
    ['B', '=A2*2', '=A3*2', '=A4*2', '4', ''],
  )
  assert.equal(rows[2][1], '')
  assert.deepEqual(
    valuesOnly(next).map((row) => row[1]),
    ['B', '2', '6', '20', '4', ''],
  )
})

test('insertions move references, extend totals and carry row formulas, deletions shrink ranges or break references explicitly', () => {
  const rows = [
    ['Name', 'Budget', 'Actual', 'Variance'],
    ['First', '2', '4', '=C2-B2'],
    ['Second', '7', '3', '=C3-B3'],
    ['Total', '=SUM(B2:B3)', '=SUM(C2:C3)', '=SUM(D2:D3)'],
  ]
  const next = spliceSheet(rows, 'row', 3, 'insert')
  assert.deepEqual(next[3], ['', '', '', '=C4-B4'])
  assert.deepEqual(next[4], ['Total', '=SUM(B2:B4)', '=SUM(C2:C4)', '=SUM(D2:D4)'])
  next[3][1] = '5'
  next[3][2] = '4'
  assert.deepEqual(valuesOnly(next)[4], ['Total', '14', '11', '-3'])
  const shifted = spliceSheet(next, 'column', 2, 'insert')
  assert.equal(shifted[2][4], '=D3-B3')
  assert.equal(shifted[4][4], '=SUM(E2:E4)')
  const smaller = spliceSheet(shifted, 'row', 1, 'delete')
  assert.equal(smaller[1][4], '=D2-B2')
  assert.equal(smaller[3][4], '=SUM(E2:E3)')
  const deleted = spliceSheet(smaller, 'column', 1, 'delete')
  assert.equal(valuesOnly(deleted)[1][3], '#REF!')
  assert.equal(spliceSheet([['Value'], ['2'], ['=$A$2']], 'row', 1, 'delete')[1][0], '=#REF!')
  assert.equal(rows.length, 4)
})

test('Excel includes validated local formulas with cached numeric, boolean, escaped text and blank values', async () => {
  const rows = [
    ['Category', 'Budget', 'Actual', 'Variance', 'Flag', 'Note', 'Ratio %', 'Wait', 'Code'],
    [
      'Travel',
      '$1,000.25',
      '(5.25)',
      '= c2 - $b2',
      '=D2<0',
      '=IF(E2,"A & <B>","")',
      '=C2/B2',
      '=IF(D2<0,"",2)',
      '001234',
    ],
    ['Total', '=SUM(B2:B2)', '=SUM(C2:C2)', '=SUM(D2:D2)', '', '', '', '', ''],
  ]
  const bytes = await excel('Finance', rows)
  const xml = strFromU8(unzipSync(bytes)['xl/worksheets/sheet1.xml'])
  assert.match(xml, /<c r="B2"[^>]*><v>1000.25<\/v>/)
  assert.match(xml, /<c r="C2"><v>-5.25<\/v>/)
  assert.match(xml, /<f>C2-\$B2<\/f><v>-1005.5<\/v>/)
  assert.match(xml, /<c r="E2" t="b"><f>D2&lt;0<\/f><v>1<\/v>/)
  assert.match(xml, /<c r="F2" t="str"><f>[^<]+<\/f><v>A &amp; &lt;B&gt;<\/v>/)
  assert.match(xml, /<c r="H2" t="str"><f>[^<]+<\/f><v><\/v>/)
  assert.match(xml, /<autoFilter ref="A1:I2"/)
  const extracted = officeText(bytes)
  assert.match(extracted, /Travel\t1000.25\t-5.25\t-1005.5\tTRUE\tA & <B>\t-0\.005[0-9]+\t\t001234/)
  assert.doesNotMatch(extracted, /=IF/)
  const noCache = zipSync({
    'xl/worksheets/sheet1.xml': strToU8(
      '<worksheet><row><c><f>1+2</f></c><c t="str"><f>3+4</f><v/></c><c><v>End</v></c></row></worksheet>',
    ),
  })
  assert.match(officeText(Buffer.from(noCache)), /=1\+2\t\tEnd/)
})

test('Excel never stores unsupported calls, other sheets, hidden external calls or pasted text as executable formulas', async () => {
  const blocked = [
    '=WEBSERVICE("https://example.test")',
    '=HYPERLINK("https://example.test","test")',
    '=IF(FALSE,WEBSERVICE("https://example.test"),0)',
    '=IF(TRUE,7,INDIRECT("B2"))',
    '=IFERROR([other.xlsx]Sheet1!A1,0)',
    "='Sheet two'!A1",
    '=SUM(Sheet1!A1:A2)',
    '=SUM(A1:A2)+1;HYPERLINK("url")',
    '=UNSUPPORTED(1)',
    '=A9000',
    '=B2',
    '=1/0',
    "='external'|'path'!A1",
    '+external',
    '@external',
    ' =SUM(B2:B3)',
    '=IF(0,"_x0022_",1)',
  ]
  const rows = [['Name', 'Unsafe', 'Allowed'], ...blocked.map((value, n) => ['Example', value, '=1+' + n])]
  const buffer = await excel('Safety', rows)
  const files = unzipSync(buffer)
  const xml = strFromU8(files['xl/worksheets/sheet1.xml'])
  assert.equal(xml.match(/<f>/g)?.length, blocked.length)
  assert.doesNotMatch(xml, /<c r="B\d+"[^>]*><f>|WEBSERVICE|HYPERLINK|INDIRECT|externalLinks|other\.xlsx/)
  assert.equal(
    Object.keys(files).some((name) => /externalLinks|vbaProject/.test(name)),
    false,
  )
  const csv = toCsv(valuesOnly([['Input'], ['+external'], [' =SUM(A2:A3)'], ['="=NOTSAFE()"'], ['-20']]), true)
  assert.deepEqual(csvRows(csv).flat(), ['Input', "'+external", "' =SUM(A2:A3)", "'=NOTSAFE()", '-20'])
})

test('single-column sheets keep blank cells in their original positions across CSV saves', () => {
  const rows = [['Amount'], [''], ['5'], ['=SUM(A2:A3)'], ['']]
  assert.deepEqual(csvRows(toCsv(rows)), rows)
  assert.equal(valuesOnly(csvRows(toCsv(rows)))[3][0], '5')
})
