import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { marked } from 'marked'
import { type Attachment, mainId } from '../shared/app.ts'
import { canImport, csvRows, slideParts } from '../shared/formats.ts'
import { valuesOnly } from '../shared/cells.ts'
import { attach, inspectAttachment, officeText, readFile, version, writeArtifact } from '../server/files.ts'
import { editableFile } from '../server/files/import.ts'
import { excel } from '../server/files/excel.ts'
import { slides } from '../server/files/slides.ts'
import { word } from '../server/files/word.ts'
import { entity, Store } from '../server/store.ts'

function office(entries: Record<string, string>) {
  return Buffer.from(
    zipSync(Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, strToU8(value)]))),
  )
}
function original(name: string, bytes: Buffer) {
  const meta: Attachment = {
    ...entity(),
    name,
    size: bytes.length,
    image: false,
    type: 'application/octet-stream',
    preview: 'Excerpt',
  }
  return { meta, bytes, text: 'An incomplete search excerpt' }
}
const convert = async (name: string, bytes: Buffer, sheet = 0) =>
  editableFile(await inspectAttachment(name, bytes), sheet)

function pdf(pages: string[]) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count ' +
      pages.length +
      ' /Kids [' +
      pages.map((_, i) => 4 + i * 2 + ' 0 R').join(' ') +
      '] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  for (const [i, commands] of pages.entries()) {
    objects.push(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> >> /Contents ' +
        (5 + i * 2) +
        ' 0 R >>',
    )
    objects.push('<< /Length ' + commands.length + ' >>\nstream\n' + commands + '\nendstream')
  }
  let body = '%PDF-1.4\n'
  const offsets: string[] = []
  objects.forEach((value, i) => {
    offsets.push(String(body.length).padStart(10, '0') + ' 00000 n \n')
    body += i + 1 + ' 0 obj\n' + value + '\nendobj\n'
  })
  const start = body.length
  body += 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n' + offsets.join('')
  return Buffer.from(
    body + 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n',
  )
}

test('preview has no storage side effects, saving a copy keeps the original attachment intact', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'opendawn-import-fixture-'))
  const store = new Store(directory)
  t.after(() => {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const bytes = Buffer.from('Item,Qty\nSeeds,12\n')
  const candidate = await inspectAttachment('Seed list.CSV', bytes)
  assert.equal(candidate.text, bytes.toString())
  assert.equal(candidate.meta.name, 'Seed list.CSV')
  assert.equal(store.all('attachments').length, 0)
  assert.equal(store.all('artifacts').length, 0)
  const original = await attach(store, candidate.meta.name, bytes)
  const { title, kind, body } = await editableFile(readFile(store, original.id))
  assert.equal(title, 'Seed list')
  assert.equal(kind, 'sheet')
  const item = writeArtifact(store, { title, kind, channel: mainId }, body, 'you')
  assert.equal(version(store, item.id).body, 'Item,Qty\nSeeds,12')
  assert.equal(store.all('attachments').length, 1)
  assert.deepEqual(readFile(store, original.id).bytes, bytes)
})

test('only supported source types are accepted, and missing or corrupt bytes never fall back to indexed text', async () => {
  for (const ext of ['xlsx', 'docx', 'pptx', 'csv', 'tsv', 'pdf', 'md', 'markdown', 'txt'])
    assert.ok(canImport('Example.' + ext.toUpperCase()))
  for (const label of [
    '.txt',
    'plain',
    'report.xlsx.exe',
    'old.xls',
    'book.xlsm',
    'picture.png',
    'app.html',
    'demo.js',
  ])
    assert.equal(canImport(label), false)
  const data = original('document.docx', Buffer.from('not a ZIP'))
  await assert.rejects(editableFile(data), /complete|encrypted|valid Office/)
  await assert.rejects(editableFile({ ...data, bytes: data.bytes.subarray(1) }), /incomplete/)
  await assert.rejects(editableFile(original('program.js', Buffer.from('abc'))), /Choose/)
  await assert.rejects(editableFile(original('text.txt', Buffer.from([97, 0, 98]))), /UTF-8/)
  await assert.rejects(editableFile(original('document.txt', Buffer.from('content')), 1), /worksheet/)
  await assert.rejects(editableFile(data, -1), /worksheet/)
  await assert.rejects(editableFile(data, 0.4), /worksheet/)
})

test('text uses original UTF-16 bytes beyond the search excerpt, preserving literal Markdown and line breaks', async () => {
  const long = 'A'.repeat(100_500) + '\nFinal paragraph ✓'
  const source = await inspectAttachment(
    'Long.txt',
    Buffer.concat([Buffer.from([255, 254]), Buffer.from(long, 'utf16le')]),
  )
  assert.equal(source.text.length, 100000)
  assert.match((await editableFile(source)).body, /Final paragraph ✓$/)
  const text = await convert(
    'Literal.txt',
    Buffer.from('# No heading\n**No emphasis**\n- No list\n[No link](test)\n<img src="remote">\n---'),
  )
  const html = marked.parse(text.body, { async: false })
  assert.doesNotMatch(html, /<(?:a |h1>|ul>|li>|hr|img |strong>)/)
  assert.match(html, /# No heading/)
  assert.match(html, /<br>/)
  const markdown = await convert(
    'Note.markdown',
    Buffer.from('# Heading\n\n- **Item**\n\n<img src="remote">\n\n~~~\n<example>\n~~~'),
  )
  assert.ok(markdown.body.startsWith('# Heading\n\n- **Item**'))
  assert.doesNotMatch(markdown.body, /<img /)
  assert.match(markdown.body, /~~~\n<example>\n~~~/)
  await assert.rejects(convert('Huge.txt', Buffer.alloc(900_001, 65)), /900,000/)
})

test('quoted tables, CRLF, semicolons, sparse rows and formula-like fields survive without execution', async () => {
  const csv = await convert(
    'Sample.csv',
    Buffer.from(
      'Item,Amount,Note\r\n"Seed, soil",-15,"Line one\r\nLine two"\r\n=1+1,+external,@unknown\r\nOnly one\r\n',
    ),
  )
  const data = csvRows(csv.body)
  assert.deepEqual(data, [
    ['Item', 'Amount', 'Note'],
    ['Seed, soil', '-15', 'Line one\nLine two'],
    ["'=1+1", "'+external", "'@unknown"],
    ['Only one', '', ''],
  ])
  assert.deepEqual(valuesOnly(data), data)
  assert.match(csv.notes.join(' '), /apostrophe/)
  const tsv = await convert('Sample.tsv', Buffer.from('Name\tText\nA\t"two\tparts"\nB\t"say ""hi"""\n'))
  assert.deepEqual(csvRows(tsv.body), [
    ['Name', 'Text'],
    ['A', 'two\tparts'],
    ['B', 'say "hi"'],
  ])
  assert.deepEqual(csvRows((await convert('Sample.csv', Buffer.from('Item;Amount\nOne;20\n'))).body), [
    ['Item', 'Amount'],
    ['One', '20'],
  ])
  await assert.rejects(convert('Incomplete.csv', Buffer.from('Name,Price\n"unclosed,1')), /quotes/)
  await assert.rejects(convert('Wide.csv', Buffer.from(Array(257).fill('x').join(','))), /256 columns/)
  await assert.rejects(convert('Tall.csv', Buffer.from(Array(2001).fill('x').join('\n'))), /2,000/)
})

test('visible sheet selection preserves positions and styles and never executes imported formulas', async () => {
  const book = office({
    'xl/workbook.xml':
      '<workbook><sheets><sheet name="Blank" r:id="a"/><sheet name="Hidden" state="veryHidden" r:id="b"/><sheet name="Forecast" r:id="c"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':
      '<Relationships><Relationship Id="a" Target="worksheets/sheet8.xml"/><Relationship Id="b" Target="worksheets/sheet2.xml"/><Relationship Id="c" Target="/xl/worksheets/sheet4.xml"/></Relationships>',
    'xl/worksheets/sheet8.xml': '<worksheet><sheetData/></worksheet>',
    'xl/worksheets/sheet2.xml':
      '<worksheet><row><c t="inlineStr"><is><t>Hidden facts</t></is></c></row></worksheet>',
    'xl/worksheets/sheet4.xml':
      '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>Price</t></is></c></row><row r="3"><c r="A3" s="1"><v>45292</v></c><c r="B3" s="2"><v>0.125</v></c><c r="C3"><f>4*5</f><v>20</v></c><c r="D3"><f>SUM(C3:C3)</f></c></row><row r="42"><c r="B42" t="str"><f>1+1</f><v>=2+3</v></c><c r="C42"><f>WEBSERVICE("https://example.test")</f></c></row></sheetData></worksheet>',
    'xl/sharedStrings.xml': '<sst><si><r><t>Product</t></r><r><t> name</t></r></si></sst>',
    'xl/styles.xml':
      '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="10"/></cellXfs></styleSheet>',
  })
  const original = await inspectAttachment('Budget.xlsx', book)
  const empty = await editableFile(original)
  assert.deepEqual(empty.sheets, ['Blank', 'Forecast'])
  assert.equal(empty.body, '""')
  assert.match(empty.notes.join(' '), /empty/)
  const selected = await editableFile(original, 1)
  assert.match(selected.title, /Forecast/)
  const rows = csvRows(selected.body)
  assert.equal(rows.length, 42)
  assert.deepEqual(rows[0], ['Product name', '', 'Price', ''])
  assert.deepEqual(rows[2], ['2024-01-01', '12.5%', '20', "'=SUM(C3:C3)"])
  assert.equal(rows[41][1], "'=2+3")
  assert.match(rows[41][2], /^'=WEBSERVICE/)
  assert.deepEqual(valuesOnly(rows), rows)
  assert.doesNotMatch(JSON.stringify(selected), /Hidden|Row 42/)
  assert.match(selected.notes.join(' '), /last saved|without saved/)
  const exported = await excel(selected.title, rows)
  assert.doesNotMatch(strFromU8(unzipSync(exported)['xl/worksheets/sheet1.xml']), /<f[ >]/)
  await assert.rejects(editableFile(original, 2), /visible worksheet/)
})

test('unsupported worksheet shapes, unresolved relationships and missing shared formula results fail explicitly', async () => {
  for (const [row, reason] of [
    ['<row r="2001"><c><v>1</v></c></row>', /2,000/],
    ['<row><c r="IW1"><v>1</v></c></row>', /256/],
    ['<row r="1"><c r="A3"><v>1</v></c></row>', /invalid cell/],
    ['<row><c r="A1"><f t="shared" si="0"/></c></row>', /no saved/],
  ] as const) {
    const bytes = office({ 'xl/worksheets/sheet1.xml': '<worksheet>' + row + '</worksheet>' })
    await assert.rejects(editableFile(original('Input.xlsx', bytes)), reason)
  }
  const missing = office({
    'xl/workbook.xml': '<workbook><sheets><sheet r:id="absent"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':
      '<Relationships><Relationship Id="absent" Target="worksheets/sheet8.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<worksheet><row><c><v>2</v></c></row></worksheet>',
  })
  await assert.rejects(editableFile(original('Input.xlsx', missing)), /missing/)
})

test('a Word export becomes editable headings, paragraphs, emphasis, lists, tables and code', async () => {
  const source = [
    '# Workshop',
    '## Preparation',
    'Send **draft plans** and *timing*. Use \x60npm test\x60 locally.',
    '- Supplies\n  - Soil\n  - Pots\n- Venue',
    '1. Prepare\n2. Plant',
    '- [x] Water\n- [ ] Review',
    '| Item | Cost |\n| --- | --- |\n| Soil | 20 |',
    '~~~text\n# Do not reinterpret\n- code\n~~~',
  ].join('\n\n')
  const copy = await convert('Workshop.docx', await word('Workshop', source))
  assert.equal(copy.kind, 'document')
  assert.match(copy.body, /^# Workshop\n\n## Preparation\n\nSend \*\*draft plans\*\* and \*timing\*\./)
  assert.match(copy.body, /Use \x60 npm test \x60 locally\./)
  assert.match(copy.body, /- Supplies\n  - Soil\n  - Pots\n- Venue/)
  assert.match(copy.body, /1\. Prepare\n2\. Plant/)
  assert.match(copy.body, /- \[x\] Water\n- \[ \] Review/)
  assert.match(copy.body, /\| --- \| --- \|\n\| Soil \| 20 \|/)
  assert.match(copy.body, /~~~\n# Do not reinterpret\n- code\n~~~/)
  const result = officeText(await word('Updated', copy.body))
  assert.match(result, /Item\tCost\nSoil\t20/)
  assert.match(result, /Send draft plans and timing/)
  const literal = office({
    'word/document.xml':
      '<w:document><w:p><w:r><w:t># Plain</w:t><w:br/><w:t>[Link](http://example.test)</w:t></w:r><w:del><w:t>secret deletion</w:t></w:del></w:p><w:p><w:t>One &amp; two</w:t></w:p></w:document>',
  })
  const raw = await convert('Literal.docx', literal)
  assert.match(raw.body, /^\\# Plain  \n\\\[Link\\\]/)
  assert.doesNotMatch(raw.body, /secret deletion/)
  assert.match(raw.body, /\n\nOne & two$/)
})

test('PowerPoint imports preserve deck order, titles, escaped delimiters and speaker notes', async () => {
  const source =
    '# Planting workshop\n\nWelcome to the garden\n\n---\n\n# Plan\n\n- Seedlings\n- Supplies\n\n<!-- speaker notes: Ask for questions. -->'
  const copy = await convert('Garden.pptx', await slides('Garden', source))
  assert.equal(copy.kind, 'slides')
  assert.deepEqual(slideParts(copy.body), slideParts(source))
  const again = officeText(await slides(copy.title, copy.body))
  assert.match(again, /Slide 1\nPlanting workshop/)
  assert.match(again, /Slide 2\nPlan\n•  Seedlings\n•  Supplies\nSpeaker notes: Ask for questions\./)
  const parts = {
    'ppt/presentation.xml':
      '<p:presentation><p:sldIdLst><p:sldId r:id="z"/><p:sldId r:id="a"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels':
      '<Relationships><Relationship Id="a" Target="slides/slide1.xml"/><Relationship Id="z" Target="slides/slide3.xml"/></Relationships>',
    'ppt/slides/slide3.xml':
      '<p:sld><p:sp><a:p><a:t>First paragraph</a:t></a:p><a:p><a:t>---</a:t></a:p><a:p><a:t>## Literal</a:t></a:p></p:sp><p:sp><p:ph type="title"/><a:p><a:t>Opening</a:t></a:p></p:sp></p:sld>',
    'ppt/slides/slide1.xml': '<p:sld/>',
    'ppt/slides/_rels/slide3.xml.rels':
      '<Relationships><Relationship Id="notes" Target="../notesSlides/notesSlide4.xml"/></Relationships>',
    'ppt/notesSlides/notesSlide4.xml': '<p:notes><a:p><a:t>Additional remarks</a:t></a:p></p:notes>',
  }
  const deck = await convert('Ordered.pptx', office(parts))
  const ordered = slideParts(deck.body)
  assert.equal(ordered.length, 2)
  assert.equal(ordered[0].title, 'Opening')
  assert.match(ordered[0].body, /First paragraph/)
  assert.match(ordered[0].body, /speaker notes: Additional remarks/)
  assert.equal(ordered[1].title, 'Slide 2')
  const broken: Record<string, string> = { ...parts }
  delete broken['ppt/notesSlides/notesSlide4.xml']
  await assert.rejects(editableFile(original('Missing.pptx', office(broken))), /missing speaker notes/)
  delete broken['ppt/slides/slide1.xml']
  await assert.rejects(editableFile(original('Missing.pptx', office(broken))), /slide is missing/)
  const long = office(
    Object.fromEntries(
      Array.from({ length: 121 }, (_, i) => [
        'ppt/slides/slide' + (i + 1) + '.xml',
        '<sld><p><t>Slide</t></p></sld>',
      ]),
    ),
  )
  await assert.rejects(editableFile(original('Long.pptx', long)), /120 slides/)
})

test('PDF copies identify larger headings, paragraph gaps, lists and every page without selectable text', async () => {
  const pages = [
    'BT /F1 24 Tf 34 720 Td (Project plan) Tj /F1 12 Tf 0 -35 Td (First paragraph.) Tj 0 -28 Td (Second paragraph.) Tj 0 -20 Td (- Supplies) Tj 0 -15 Td (- Timing) Tj ET',
    'q Q',
    'BT /F1 12 Tf 34 720 Td (Last page.) Tj ET',
  ]
  const bytes = pdf(pages)
  const copy = await convert('Plan.pdf', bytes)
  assert.equal(copy.kind, 'document')
  assert.match(copy.body, /^# Project plan\n\nFirst paragraph\.\n\nSecond paragraph\./)
  assert.match(copy.body, /- Supplies\n- Timing/)
  assert.match(copy.body, /Page 2 has no selectable text/)
  assert.match(copy.body, /Last page\.$/)
  assert.match(copy.notes.join(' '), /Affected pages include 2/)
  await assert.rejects(editableFile(original('Blank.pdf', pdf(['q Q']))), /no selectable text/)
  await assert.rejects(editableFile(original('Partial.pdf', bytes.subarray(0, -12))), /complete/)
  await assert.rejects(editableFile(original('Too long.pdf', pdf(Array(121).fill(pages[2])))), /120 pages/)
})
