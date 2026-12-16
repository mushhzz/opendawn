import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { type Artifact, type ArtifactKind, mainId } from '../shared/app.ts'
import { withSpeakerNotes } from '../shared/formats.ts'
import { exportFile, pdfText, writeArtifact } from '../server/files.ts'
import { withPdf } from '../server/files/pdf.ts'
import { entity } from '../server/store.ts'
import { listen } from '../server/app.ts'
import { appFixture } from './harness.ts'

const local = { skip: process.getuid?.() === 0, timeout: 35_000 }
const file = (kind: ArtifactKind, title = 'River Room'): Artifact => ({
  ...entity(),
  channel: mainId,
  kind,
  title,
  version: 1,
  pinned: false,
  preview: '',
})
const output = async (kind: ArtifactKind, body: string, title?: string) => {
  const pdf = await exportFile(file(kind, title), body, 'pdf')
  assert.equal(pdf.type, 'application/pdf')
  assert.match(pdf.name, /\.pdf$/)
  assert.equal(pdf.content.subarray(0, 5).toString(), '%PDF-')
  return pdf.content
}

async function read(bytes: Buffer) {
  return withPdf(bytes, async (doc) => {
    const pages: { width: number; height: number; text: string }[] = []
    const js = await doc.hasJSActions()
    const files = await doc.getAttachments()
    let annotations = 0
    let inBounds = true
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i)
      const { width, height } = page.getViewport({ scale: 1 })
      const content = await page.getTextContent()
      const lines: string[] = []
      for (const item of content.items) {
        if (!('str' in item)) continue
        if (item.str.trim()) {
          const [, , , , x, y] = item.transform
          inBounds &&= x >= -1 && y >= 0 && x + item.width <= width + 2 && y <= height + 1
        }
        lines.push(item.str + (item.hasEOL ? '\n' : ''))
      }
      annotations += (await page.getAnnotations()).length
      pages.push({ width, height, text: lines.join('') })
      page.cleanup()
    }
    return {
      js,
      attachments: files?.size ?? 0,
      annotations,
      pages,
      inBounds,
      text: pages.map((p) => p.text).join('\n'),
    }
  })
}

test('PDF is restricted to printable formats and rejects excessive structure before launching a browser', async () => {
  for (const kind of ['sheet', 'data', 'page', 'motion', 'design'] as const)
    await assert.rejects(output(kind, 'Some content'), /not supported/)
  await assert.rejects(output('document', 'x'.repeat(300_001)), /300,000/)
  await assert.rejects(output('document', '   '), /some text/)
  await assert.rejects(
    output('slides', Array.from({ length: 121 }, (_, i) => '# Page ' + i).join('\n---\n')),
    /120 slides/,
  )
  await assert.rejects(output('slides', '# Title\n\n<!-- speaker notes: secret'), /unfinished speaker note/)
  await assert.rejects(output('whiteboard', '# A\n' + '## Topic\n'.repeat(61)), /complex/)
  await assert.rejects(output('document', '| A '.repeat(11) + '|\n' + '|---'.repeat(11) + '|\n'), /10 columns/)
})

test('a document PDF paginates tables, preserves Unicode, lists, code and selectable text', local, async () => {
  const rows = Array.from({ length: 84 }, (_, i) => '| Venue ' + String(i + 1).padStart(3, '0') + ' | ' + i + ' |')
  const body = [
    '# A workshop guide',
    'François, Łódź, Αθήνα, Привет.',
    '## On arrival',
    '- **Find** your name tag\n- Look for the printing tables\n  - Ask for help if needed',
    '> Please share the rollers.',
    '~~~js\nconst seats = 16\n~~~',
    '| Location | Guests |\n|---|---:|\n' + rows.join('\n'),
    '## Closing',
    'Collect the final prints.',
  ].join('\n\n')
  const bytes = await output('document', body)
  const { pages, text, inBounds } = await read(bytes)
  assert.ok(pages.length >= 3)
  assert.ok(pages.every((p) => p.height > p.width && p.text.trim()))
  assert.ok(inBounds)
  assert.match(text, /A workshop guide/)
  assert.match(text.replaceAll(/\s/g, ''), /François,Łódź,Αθήνα,Привет/)
  assert.match(text, /Ask for help if needed/)
  assert.match(text, /share the rollers/)
  assert.match(text, /const seats = 16/)
  assert.equal((text.match(/Venue \d{3}/g) ?? []).length, 84)
  assert.ok(pages.filter((p) => p.text.includes('Venue ')).every((p) => p.text.includes('Location')))
  assert.match(pages.at(-1)!.text, /Collect the final prints/)
  assert.match(await pdfText(bytes), /Venue 084/)
})

test(
  'PDF input is inert with no external requests, link actions, scripts or embedded content',
  local,
  async (t) => {
    const requests: string[] = []
    const probe = createServer((req, res) => {
      requests.push(req.url || '')
      res.end('no')
    })
    probe.listen(0, '127.0.0.1')
    await once(probe, 'listening')
    t.after(() => {
      probe.closeAllConnections()
      probe.close()
    })
    const address = probe.address()
    assert.ok(address && typeof address === 'object')
    const url = 'http://127.0.0.1:' + address.port
    const bytes = await output(
      'document',
      [
        '# Plain information',
        '![Photo description](' + url + '/remote.png)',
        '[Useful label](' + url + '/page) and [Other label](javascript:alert(1))',
        '<script>fetch("' + url + '/script"); document.body.textContent="script-ran"</script>',
        '<img src="' + url + '/image" onerror="fetch(\'/error\')">',
        '<style>@import "' + url + '/style";</style>',
        '<iframe src="' + url + '/frame"></iframe>',
        'Still here.',
      ].join('\n\n'),
      'Title </style><img src="' + url + '/inject">',
    )
    const result = await read(bytes)
    assert.deepEqual(requests, [])
    assert.equal(result.js, false)
    assert.equal(result.attachments, 0)
    assert.equal(result.annotations, 0)
    assert.match(result.text, /Photo description/)
    assert.match(result.text, /Useful label/)
    assert.match(result.text, /Still here/)
    assert.doesNotMatch(result.text, /script-ran|javascript:|remote\.png/)
  },
)

test('a landscape whiteboard carries all cards and later columns onto continuation pages', local, async () => {
  const cards = Array.from(
    { length: 36 },
    (_, i) => '- Ticket ' + String(i + 1).padStart(2, '0') + ' for the workshop team',
  )
  const result = await read(
    await output(
      'whiteboard',
      [
        '# Print night',
        '## Ready',
        '- **Check paper** (Bo)',
        '## Next',
        ...cards,
        '## Blocked',
        '- Final print quote (Ana)',
        '## Later',
        '- Contact the venue',
        '## Finished',
        '- Returned the keys',
      ].join('\n'),
    ),
  )
  assert.ok(result.pages.length >= 3)
  assert.ok(result.pages.every((p) => p.width > p.height && p.text.includes('Print night')))
  assert.ok(result.inBounds)
  assert.match(result.pages[0].text, /Check paper/)
  assert.match(result.pages.at(-1)!.text, /Returned the keys/)
  assert.equal((result.text.match(/Ticket \d{2}/g) ?? []).length, 36)
  assert.match(result.text, /Final print quote/)
})

test('slides print as widescreen pages, continue long copy and never reveal speaker notes', local, async () => {
  const points = Array.from(
    { length: 35 },
    (_, i) => '- Item ' + String(i + 1).padStart(2, '0') + ' for this presentation.',
  )
  const body = [
    withSpeakerNotes('# Volunteer briefing\n\n16 guests at four tables', 'Private cue\n---\n# Unpublished detail'),
    '# Doors open\n\n- 5:30 pm\n- Welcome and check-in\n\n<!-- Notes: Hidden\n---\n# Private example\n-->',
    '# Printing\n\n' + points.join('\n'),
    '# Cleanup\n\nClose the event at 7:30 pm.',
  ].join('\n\n---\n\n')
  const result = await read(await output('slides', body))
  assert.ok(result.pages.length > 4)
  assert.ok(result.pages.every((p) => Math.abs(p.width / p.height - 16 / 9) < 0.005 && p.text.trim()))
  assert.ok(result.inBounds)
  assert.doesNotMatch(result.text, /Private|Unpublished|Hidden|speaker notes/i)
  assert.match(result.pages[0].text, /16 guests/)
  assert.match(result.pages[1].text, /5:30 pm/)
  assert.match(result.pages.at(-1)!.text, /7:30 pm/)
  assert.equal((result.text.match(/Item \d{2}/g) ?? []).length, 35)
})

test(
  'an oversized single card or paragraph splits instead of clipping or dropping its ending',
  local,
  async () => {
    const text = 'Opening ' + 'paper '.repeat(1300) + 'Final sentinel'
    for (const kind of ['whiteboard', 'slides'] as const) {
      const result = await read(
        await output(kind, (kind === 'slides' ? '# Long slide\n\n' : '# Board\n## Tasks\n- ') + text),
      )
      assert.ok(result.inBounds)
      assert.ok(result.pages.length > 1)
      assert.equal((result.text.match(/paper/g) ?? []).length, 1300)
      assert.match(result.pages.at(-1)!.text, /Final\s+sentinel/)
    }
  },
)

test(
  'local download API exports the selected version and cannot fall back from a missing revision',
  local,
  async (t) => {
    const app = await appFixture(t)
    const url = await listen(app.server)
    const original = writeArtifact(
      app.store,
      { title: 'Atelier / soirée', kind: 'document', channel: mainId },
      '# First edition\n\nApple trees',
      'you',
    )
    writeArtifact(app.store, original, '# Current edition\n\nPear trees', 'you')
    const get = (revision = '') =>
      fetch(url + '/api/artifacts/' + original.id + '/download?format=pdf' + revision, {
        headers: { 'X-OpenDawn': '1' },
      })
    const old = await get('&version=1')
    assert.equal(old.status, 200)
    assert.equal(old.headers.get('content-type'), 'application/pdf')
    assert.match(old.headers.get('content-disposition') || '', /^attachment; filename\*=UTF-8''Atelier.+\.pdf$/)
    const before = await pdfText(Buffer.from(await old.arrayBuffer()))
    assert.match(before, /Apple trees/)
    assert.doesNotMatch(before, /Pear trees/)
    const current = await get()
    assert.equal(current.status, 200)
    assert.match(await pdfText(Buffer.from(await current.arrayBuffer())), /Pear trees/)
    assert.equal((await get('&version=3')).status, 404)
    assert.equal(app.store.need('artifacts', original.id).version, 2)
  },
)
