import assert from 'node:assert/strict'
import { test } from 'node:test'
import { strFromU8, unzipSync } from 'fflate'
import { type Artifact, type ArtifactKind, mainId } from '../shared/app.ts'
import { entity } from '../server/store.ts'
import { exportFile, officeText } from '../server/files.ts'

function item(kind: ArtifactKind, title = 'Garden workshop'): Artifact {
  return { ...entity(), channel: mainId, kind, title, version: 1, pinned: false, preview: '' }
}
async function output(kind: ArtifactKind, source: string, format: string) {
  const file = await exportFile(item(kind), source, format)
  const data = unzipSync(file.content)
  assert.equal(file.name, 'Garden workshop.' + format)
  assert.match(file.type, /openxmlformats/)
  return { text: officeText(file.content), xml: (key: string) => strFromU8(data[key]) }
}

test('Word produces native headings, nested lists, styled paragraphs, links, quote, code and a table', async () => {
  const source = [
    '# Planting guide',
    '',
    'Light **morning** sun and *loose* soil.',
    'This continues the paragraph.  ',
    'A forced break follows the paragraph.',
    '',
    '## Materials',
    '',
    '- Seedlings',
    '  - Mint',
    '  - Parsley',
    '- Pots',
    '',
    '3. Fill each pot',
    '4. Water the soil',
    '',
    '- [x] Prepare the site',
    '- [ ] Invite guests',
    '',
    '> Work in pairs.',
    '',
    '| Item | Count |',
    '| :--- | ---: |',
    '| Plants | **18** |',
    '| Pots | 20 |',
    '',
    '~~~js',
    'const count = 18',
    'console.log(count)',
    '~~~',
    '',
    'For details see [the fixture](https://example.test/plan).',
  ].join('\n')
  const { text, xml } = await output('document', source, 'docx')
  assert.match(text, /Light morning sun and loose soil\. This continues the paragraph\.\nA forced break/)
  assert.match(text, /• Seedlings\n  • Mint\n  • Parsley\n• Pots/)
  assert.match(text, /3\. Fill each pot\n4\. Water the soil/)
  assert.match(text, /☑ Prepare the site\n☐ Invite guests/)
  assert.match(text, /Item\tCount\nPlants\t18\nPots\t20/)
  assert.match(text, /const count = 18\nconsole.log\(count\)/)
  assert.match(text, /For details see the fixture\./)
  assert.doesNotMatch(text, /\*\*|~~~|^# /m)
  const doc = xml('word/document.xml')
  assert.match(doc, /w:pStyle w:val="Heading1"/)
  assert.match(doc, /w:pStyle w:val="Heading2"/)
  assert.match(doc, /<w:numPr>/)
  assert.match(doc, /<w:tbl>/)
  assert.match(doc, /<w:tblHeader/)
  assert.match(doc, /Consolas/)
  assert.match(doc, /<w:hyperlink/)
  assert.match(doc, /<w:b\/>/)
  assert.match(doc, /<w:i\/>/)
  assert.match(xml('word/_rels/document.xml.rels'), /https:\/\/example.test\/plan/)
})

test('Word block content never fetches or embeds remote assets or unsafe URLs', async () => {
  const { text, xml } = await output(
    'whiteboard',
    '## Ideas\n\n![Plan photo](https://example.test/secret.jpg)\n\n[Unsafe](javascript:noop)\n\nOne &amp; two',
    'docx',
  )
  assert.match(text, /Plan photo/)
  assert.match(text, /One & two/)
  assert.match(text, /Unsafe/)
  assert.doesNotMatch(xml('word/_rels/document.xml.rels'), /javascript:|secret\.jpg/)
})

test('Excel exports computed values, numeric amounts, string identifiers, wrapped text, filters and frozen header', async () => {
  const source =
    'Month,Amount,Code,Note\nJanuary,12,00123,Confirmed\nFebruary,-5,00124,"Two lines\nof notes"\nTotal,=SUM(B2:B3),,'
  const { text, xml } = await output('sheet', source, 'xlsx')
  assert.match(text, /January\t12\t00123\tConfirmed/)
  assert.match(text, /February\t-5\t00124\t"Two lines\nof notes"/)
  assert.match(text, /Total\t7/)
  const sheet = xml('xl/worksheets/sheet1.xml')
  assert.match(sheet, /state="frozen"/)
  assert.match(sheet, /<autoFilter/)
  assert.match(sheet, /<c r="B2"><v>12<\/v>/)
  assert.match(sheet, /<c r="B4"><f>SUM\(B2:B3\)<\/f><v>7<\/v>/)
  assert.match(sheet, /<c r="C2" t="s">/)
  assert.equal(sheet.match(/<f[ >]/g)?.length, 1)
  assert.match(xml('xl/styles.xml'), /rgb="FFFFFFFF"/)
  assert.match(xml('xl/styles.xml'), /wrapText="1"/)
  const csv = await exportFile(item('data'), 'ID,Amount\n@external,-10\n+unsafe,=B2*2', 'csv')
  assert.equal(csv.content.toString(), "ID,Amount\n'@external,-10\n'+unsafe,-20")
})

test('PowerPoint keeps slide count on ordinary decks and separates notes from editable content', async () => {
  const source =
    '# Workshop outline\n\nPlanting with friends\n\n---\n\n# Materials\n\n- **Two** pots\n- Seeds\n\n<!-- speaker notes: Bring a spare tray. -->\n\n---\n\n# Registration\n\nMeet at the door.'
  const { text, xml } = await output('slides', source, 'pptx')
  assert.equal(text.match(/^Slide \d+$/gm)?.length, 3)
  assert.match(text, /Slide 2\nMaterials\n•  Two pots\n•  Seeds\nSpeaker notes: Bring a spare tray\./)
  assert.doesNotMatch(text, /GARDEN WORKSHOP|1 \/ 3/)
  const slide = xml('ppt/slides/slide2.xml')
  assert.match(slide, /OpenDawn slide number/)
  assert.match(slide, /<a:normAutofit\/>/)
  assert.doesNotMatch(slide, /spare tray|\*\*|<!--/)
  assert.match(xml('ppt/notesSlides/notesSlide2.xml'), /Bring a spare tray/)
})

test('long slide bodies continue across pages and preserve all points without duplicating notes', async () => {
  const points = Array.from({ length: 33 }, (_, i) => '- Unique item ' + (i + 1) + '.')
  const { text } = await output(
    'slides',
    '# Full agenda\n\n' + points.join('\n') + '\n\n<!-- notes: One note. -->',
    'pptx',
  )
  assert.equal(text.match(/^Slide \d+$/gm)?.length, 3)
  assert.equal(text.match(/\(continued\)/g)?.length, 2)
  assert.equal(text.match(/One note\./g)?.length, 1)
  assert.deepEqual(
    text.match(/Unique item \d+\./g),
    points.map((line) => line.slice(2)),
  )
})

test('export limits produce actionable errors and raw Markdown remains byte-for-byte editable', async () => {
  const body = '# Title\n\n**Markdown** and [links](https://example.test).\n'
  const source = await exportFile(item('document', '../../A : B'), body)
  assert.equal(source.content.toString(), body)
  assert.equal(source.type, 'text/markdown')
  assert.doesNotMatch(source.name, /[/\\:]/)
  await assert.rejects(exportFile(item('slides'), '# Deck', 'docx'), /not supported/)
  await assert.rejects(exportFile(item('data'), 'Name\n' + 'x'.repeat(33000), 'xlsx'), /32,767/)
  await assert.rejects(
    exportFile(item('slides'), Array(121).fill('# A\n\nDetails').join('\n\n---\n\n'), 'pptx'),
    /120/,
  )
})
