import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { crc32 } from 'node:zlib'
import { zipSync, strToU8 } from 'fflate'
import sharp from 'sharp'
import { attach, officeText, pdfText, readFile, readPdfPreviews, MAX_FILE } from '../server/files.ts'
import { Store, AppError } from '../server/store.ts'
import { assemble } from '../server/context.ts'
import { enqueue } from '../server/intent.ts'
import { mainId } from '../shared/app.ts'

function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'opendawn-file-tests-'))
  const store = new Store(dir)
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return store
}
function office(entries: Record<string, string>) {
  return Buffer.from(
    zipSync(Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, strToU8(value)]))),
  )
}
function pdf(mode: 'text' | 'image' | 'blank', count = 1) {
  const commands =
    mode === 'text'
      ? 'BT /F1 14 Tf 18 145 Td (Agenda overview) Tj 0 -24 Td (Second line) Tj ET\n'
      : mode === 'blank'
        ? 'q Q\n'
        : 'q 150 0 0 150 15 10 cm /Im0 Do Q\n'
  const pixels = 'ee335511c0ffeebb1111cc33>'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [' +
      Array.from({ length: count }, (_, i) => i + 5 + ' 0 R').join(' ') +
      '] /Count ' +
      count +
      ' >>',
    '<< /Length ' + commands.length + ' >>\nstream\n' + commands + 'endstream',
    mode === 'text'
      ? '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
      : '<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length ' +
        pixels.length +
        ' >>\nstream\n' +
        pixels +
        '\nendstream',
    ...Array(count).fill(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 180 180] /Contents 3 0 R /Resources << ' +
        (mode === 'text' ? '/Font << /F1 4 0 R >>' : '/XObject << /Im0 4 0 R >>') +
        ' >> >>',
    ),
  ]
  let body = '%PDF-1.4\n'
  const offsets: string[] = []
  for (const [i, obj] of objects.entries()) {
    offsets.push(String(body.length).padStart(10, '0'))
    body += i + 1 + ' 0 obj\n' + obj + '\nendobj\n'
  }
  const xref = body.length
  const length = objects.length + 1
  body += 'xref\n0 ' + length + '\n0000000000 65535 f \n' + offsets.map((v) => v + ' 00000 n \n').join('')
  return Buffer.from(body + 'trailer\n<< /Root 1 0 R /Size ' + length + ' >>\nstartxref\n' + xref + '\n%%EOF\n')
}

test('Excel keeps sparse addresses, workbook order, rich shared strings, styles, formulas and blank cells', async (t) => {
  const store = workspace(t)
  const book = office({
    'xl/workbook.xml':
      '<workbook><sheets><sheet name="Dates" r:id="first"/><sheet name="Private" state="hidden" r:id="hidden"/><sheet name="Results" r:id="last"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':
      '<Relationships><Relationship Id="first" Target="/xl/worksheets/sheet7.xml"/><Relationship Id="last" Target="worksheets/sheet1.xml"/><Relationship Id="hidden" Target="worksheets/sheet3.xml"/></Relationships>',
    'xl/styles.xml':
      '<styleSheet><numFmts><numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="165"/></cellXfs></styleSheet>',
    'xl/sharedStrings.xml':
      '<sst><si><r><t>Seed</t></r><r><t xml:space="preserve"> &amp; soil</t></r><rPh><t>omit phonetic</t></rPh></si></sst>',
    'xl/worksheets/sheet7.xml':
      '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="D1" t="inlineStr"><is><t>Plant &#x26; water</t></is></c></row><row r="3"><c r="B3" s="1"><v>45292</v></c><c r="C3" s="2"><v>45293.5</v></c><c r="D3"/></row></sheetData></worksheet>',
    'xl/worksheets/sheet3.xml': '<row><c><v>Hidden content</v></c></row>',
    'xl/worksheets/sheet1.xml':
      '<worksheet><row><c t="b"><v>1</v></c><c><f>SUM(C1:D1)</f><v>115</v></c><c/><c t="inlineStr"><is><r><t>Nice</t></r><r><t> work</t></r></is></c><c><f>A1*2</f></c></row></worksheet>',
  })
  const file = await attach(store, 'workbook.xlsx', book)
  const result = readFile(store, file.id)
  assert.deepEqual(result.bytes, book)
  assert.equal(
    result.text,
    'Sheet: Dates\nSeed & soil\t\t\tPlant & water\n\n\t2024-01-01\t2024-01-02 12:00:00\t\n\nSheet: Results\nTRUE\t115\t\tNice work\t=A1*2\n',
  )
  assert.doesNotMatch(result.text, /Hidden content|phonetic|SUM/)
})

test('Office import handles list numbering, Word runs, tabs, tracked deletions and table cells', () => {
  const bytes = office({
    'word/numbering.xml':
      '<w:numbering><w:abstractNum w:abstractNumId="8"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:start w:val="3"/></w:lvl></w:abstractNum><w:num w:numId="2"><w:abstractNumId w:val="8"/></w:num></w:numbering>',
    'word/document.xml':
      '<w:document><w:p><w:r><w:t>Ready</w:t></w:r><w:tab/><w:t>&amp; set</w:t><w:del><w:t>no</w:t></w:del><w:br/><w:t>Go</w:t></w:p><w:p><w:pPr><w:numPr><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>Third</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:t>A</w:t></w:p></w:tc><w:tc><w:p><w:t>B</w:t></w:p></w:tc></w:tr></w:tbl></w:document>',
  })
  assert.equal(officeText(bytes), 'Ready\t& set\nGo\n3. Third\nA\tB\n')
})

test('PowerPoint preserves slide order and follows actual notes relationships', () => {
  const bytes = office({
    'ppt/presentation.xml':
      '<p:presentation><p:sldIdLst><p:sldId r:id="z"/><p:sldId r:id="a"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels':
      '<Relationships><Relationship Id="a" Target="slides/slide1.xml"/><Relationship Id="z" Target="slides/slide9.xml"/></Relationships>',
    'ppt/slides/slide9.xml': '<a:p><a:t>Start</a:t><a:br/><a:t>here</a:t></a:p>',
    'ppt/slides/slide1.xml': '<a:p><a:t>Finish</a:t></a:p>',
    'ppt/slides/_rels/slide9.xml.rels':
      '<Relationships><Relationship Id="notes" Target="../notesSlides/notesSlide3.xml"/></Relationships>',
    'ppt/notesSlides/notesSlide3.xml':
      '<p:notes><p:sp><p:ph type="sldNum"/><a:p><a:t>99</a:t></a:p></p:sp><p:sp><a:p><a:t>Introduce the topic</a:t></a:p></p:sp></p:notes>',
  })
  assert.equal(officeText(bytes), 'Slide 1\nStart\nhere\nSpeaker notes: Introduce the topic\n\nSlide 2\nFinish')
})

test('malformed archives, oversized declarations, relationships to outside resources and invalid XML cannot create attachments', async (t) => {
  const store = workspace(t)
  const id = 'word/document.xml'
  const valid = office({ [id]: '<w:p><w:t>Test</w:t></w:p>' })
  const central = valid.indexOf(Buffer.from([0x50, 0x4b, 1, 2]))
  const wrongCrc = Buffer.from(valid)
  wrongCrc.writeUInt32LE(1, central + 16)
  const tooMuch = Buffer.from(valid)
  tooMuch.writeUInt32LE(80_000_000, central + 24)
  const spoofed = Buffer.from(valid)
  spoofed.writeUInt32LE(2, central + 24)
  for (const value of [
    Buffer.from('not a document'),
    valid.subarray(0, -5),
    wrongCrc,
    spoofed,
    tooMuch,
    office({ [id]: '<w:p><w:t>Bad</w:p>' }),
    office({ [id]: '<!DOCTYPE text [<!ENTITY b "untrusted">]><w:t>&b;</w:t>' }),
    office({ 'xl/worksheets/sheet1.xml': '<row><c r="XFE1"><v>99</v></c></row>' }),
    office({ 'word/../document.xml': '<w:p/>' }),
  ])
    assert.throws(() => officeText(value), AppError)
  const external = office({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Outside" r:id="r1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':
      '<Relationships><Relationship Id="r1" TargetMode="External" Target="https://example.invalid/sheet.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<row><c><v>Unrelated cached sheet</v></c></row>',
  })
  assert.equal(officeText(external), '')
  await assert.rejects(attach(store, 'mismatch.xlsx', valid), /matching file extension/)
  assert.equal(store.all('attachments').length, 0)
})

test('PDF text preserves line breaks and a truncated PDF is never cached', async (t) => {
  const store = workspace(t)
  const bytes = pdf('text')
  const file = await attach(store, 'agenda.pdf', bytes)
  assert.match(readFile(store, file.id).text, /Agenda overview\nSecond line/)
  assert.deepEqual(readPdfPreviews(store, file.id), [])
  await assert.rejects(attach(store, 'short.pdf', bytes.subarray(0, -10)), /PDF/)
  await assert.rejects(attach(store, 'bad.pdf', Buffer.from('%PDF-1.4\nbad\n%%EOF\n')), /PDF/)
  await assert.rejects(attach(store, 'blank.pdf', pdf('blank')), /No readable content/)
  assert.equal(store.all('attachments').length, 1)
})

test('scanned previews are bounded, local-only, retained with the original and cascade on deletion', async (t) => {
  const store = workspace(t)
  const bytes = pdf('image', 4)
  assert.equal((await pdfText(bytes)).trim(), '')
  const file = await attach(store, 'plans.pdf', bytes)
  assert.ok(!file.image)
  assert.match(file.warning || '', /first 3 of 4 pages/)
  const result = readFile(store, file.id)
  assert.deepEqual(result.bytes, bytes)
  assert.equal(result.text, '')
  const previews = readPdfPreviews(store, file.id)
  assert.equal(previews.length, 3)
  for (const url of previews) {
    assert.match(url, /^data:image\/jpeg;base64,/)
    const image = sharp(Buffer.from(url.split(',')[1], 'base64'))
    const { width, height } = await image.metadata()
    assert.ok(width <= 1440 && height <= 1440)
    assert.ok((await image.stats()).channels[0].stdev > 1)
  }
  const response = enqueue(store, { channel: mainId, text: 'What is visible?', attachments: [file.id] })
  const job = store.all('jobs').find((j) => j.output === response.id)!
  const sources = { items: [], errors: [], truncated: false }
  assert.deepEqual(assemble(store, job, sources).messages.at(-1)?.images, previews)
  const one = await attach(store, 'one.pdf', pdf('image'))
  assert.match(one.warning || '', /One page is available as an image/)
  assert.throws(
    () => assemble(store, { ...job, compose: { ...job.compose, attachments: [file.id, one.id] } }, sources),
    /three preview pages/,
  )
  for (const provider of ['codex', 'claude'] as const)
    assert.throws(() => assemble(store, { ...job, model: { provider, model: '' } }, sources), /local/)
  store.remove('attachments', file.id)
  assert.deepEqual(readPdfPreviews(store, file.id), [])
  assert.throws(() => readFile(store, file.id))
  assert.throws(() => assemble(store, job, sources))
})

test('text supports UTF-16 BOM, rejects embedded binary and clips the index only', async (t) => {
  const store = workspace(t)
  const data = Buffer.from('\ufeffGood morning 世界', 'utf16le')
  const file = await attach(store, 'notes.txt', data)
  assert.equal(readFile(store, file.id).text, 'Good morning 世界')
  const long = Buffer.from('A'.repeat(100_500))
  const clipped = await attach(store, 'long.md', long)
  assert.match(clipped.warning || '', /100,000/)
  const value = readFile(store, clipped.id)
  assert.equal(value.text.length, 100_000)
  assert.deepEqual(value.bytes, long)
  await assert.rejects(attach(store, 'bad.txt', Buffer.concat([long, Buffer.from([0])])), /UTF/)
  await assert.rejects(attach(store, 'empty.md', Buffer.alloc(0)), /non-empty/)
  await assert.rejects(attach(store, 'large.md', Buffer.alloc(MAX_FILE + 1)), /15 MB/)
})

test('PNG, JPEG, WebP and common lossless and progressive variants retain exact bytes, malformed images fail', async (t) => {
  const store = workspace(t)
  const base = sharp({ create: { width: 80, height: 40, channels: 4, background: '#cdf8' } })
  const images = [
    ['.png', await base.clone().png().toBuffer()],
    ['.jpeg', await base.clone().jpeg({ progressive: true }).toBuffer()],
    ['.webp', await base.clone().webp().toBuffer()],
    ['.webp', await base.clone().webp({ lossless: true }).toBuffer()],
  ] as const
  for (const [ext, img] of images) {
    const file = await attach(store, 'image' + ext, img)
    assert.ok(file.image)
    assert.deepEqual(readFile(store, file.id).bytes, img)
    await assert.rejects(attach(store, 'image' + ext, img.subarray(0, -5)), /image/)
  }
  const large = Buffer.from(images[0][1])
  large.writeUInt32BE(25000, 16)
  large.writeUInt32BE(crc32(large.subarray(12, 29)), 29)
  await assert.rejects(attach(store, 'large.png', large), /megapixels/)
  await assert.rejects(attach(store, 'other.png', images[1][1]), /PNG/)
  await assert.rejects(attach(store, 'corrupt.jpg', Buffer.from([255, 216, 255])), /JPEG/)
  assert.equal(store.all('attachments').length, images.length)
})
