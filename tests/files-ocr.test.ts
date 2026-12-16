import assert from 'node:assert/strict'
import type { ChildProcess } from 'node:child_process'
import { channel } from 'node:diagnostics_channel'
import { test } from 'node:test'
import sharp from 'sharp'
import { listen } from '../server/app.ts'
import { attach, inspectAttachment, readFile, readPdfPreviews } from '../server/files.ts'
import { copyPdf } from '../server/files/copy-pdf.ts'
import { editableFile } from '../server/files/import.ts'
import { maxScans, recognitionAvailable, type Observation } from '../server/files/recognize.ts'
import { appFixture } from './harness.ts'

// Raster-only text and an independent native text layer. Only synthetic
// content is drawn here so testing never needs files or system permissions.
const poster = sharp(
  Buffer.from(
    [
      '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1550">',
      '<rect width="100%" height="100%" fill="white"/>',
      '<g font-family="Arial, sans-serif" font-size="44">',
      '<text x="90" y="170" font-size="68" font-weight="bold">River Room volunteers</text>',
      '<text x="90" y="265">Doors open at 5:30 pm.</text>',
      '<text x="90" y="332">Noor welcomes our 16 guests.</text>',
      '<text x="90" y="400">Entry is free. Please bring a pen.</text>',
      '</g></svg>',
    ].join(''),
  ),
)
  .jpeg({ quality: 95 })
  .toBuffer()
const scan = 'q 600 0 0 775 0 0 cm /Im Do Q'
const label = (s: string) => 'BT /F1 12 Tf 50 35 Td (' + s + ') Tj ET'
const rich = 'Selectable text '.repeat(7)
async function pdf(...pages: string[]) {
  const jpeg = await poster
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count ' +
      pages.length +
      ' /Kids [' +
      pages.map((_, i) => 5 + 2 * i + ' 0 R').join(' ') +
      '] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /XObject /Subtype /Image /Width 1200 /Height 1550 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' +
      jpeg.length +
      ' >>\nstream\n' +
      jpeg.toString('latin1') +
      '\nendstream',
  ]
  for (const [i, commands] of pages.entries()) {
    objects.push(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 775] /Resources << /Font << /F1 3 0 R >> /XObject << /Im 4 0 R >> >> /Contents ' +
        (6 + 2 * i) +
        ' 0 R >>',
    )
    objects.push('<< /Length ' + commands.length + ' >>\nstream\n' + commands + '\nendstream')
  }
  let source = '%PDF-1.4\n'
  const offsets = objects.map((object, i) => {
    const offset = String(source.length).padStart(10, '0') + ' 00000 n \n'
    source += i + 1 + ' 0 obj\n' + object + '\nendobj\n'
    return offset
  })
  const start = source.length
  return Buffer.from(
    source +
      'xref\n0 ' +
      (objects.length + 1) +
      '\n0000000000 65535 f \n' +
      offsets.join('') +
      'trailer\n<< /Size ' +
      (objects.length + 1) +
      ' /Root 1 0 R >>\nstartxref\n' +
      start +
      '\n%%EOF\n',
    'latin1',
  )
}

const observed = (text: string, y = 0.75, confidence = 1): Observation => ({
  text,
  x: 0.1,
  y,
  height: 0.017,
  confidence,
})

test('editable PDF detection skips selectable pages and merges a scan with a native footer exactly once', async () => {
  const bytes = await pdf(
    label('Cover'),
    scan + ' ' + label(rich),
    scan + ' ' + label('Archive copy'),
    'q Q',
    label('Last page'),
  )
  let calls = 0
  const copy = await copyPdf(bytes, async (image) => {
    assert.deepEqual([...image.slice(0, 2)], [255, 216])
    calls++
    return [
      observed('[Open](https://example.invalid/)', 0.5, 0.4),
      observed('River Room'),
      observed('Archive copy', 35 / 775),
    ]
  })
  assert.equal(calls, 1)
  assert.match(
    copy.body,
    /Cover.*Selectable text.*River Room.*Open.*Archive copy.*Page 4 has no selectable text.*Last page/s,
  )
  assert.equal(copy.body.match(/Archive copy/g)?.length, 1)
  assert.ok(copy.body.includes('\\[Open\\](https://example.invalid/)'))
  assert.match(copy.notes.join(' '), /recognized text locally on page 3.*Check the text.*inaccurate on page 3/)
})

test('unsupported and unreadable scans lead to explicit errors or page-specific warnings', async () => {
  const only = await pdf(scan)
  const mixed = await pdf(label('Cover'), scan)
  await assert.rejects(copyPdf(only, null), /recognition needs Apple Vision.*macOS/)
  await assert.rejects(
    copyPdf(only, async () => []),
    /No readable text was recognized/,
  )
  const fallback = await copyPdf(mixed, null)
  assert.match(fallback.body, /Cover.*Page 2 has no selectable text/s)
  assert.match(fallback.notes.join(' '), /page 2 was omitted.*Apple Vision/)
  const missed = await copyPdf(mixed, async () => [])
  assert.match(missed.notes.join(' '), /No additional text was recognized on page 2/)
})

test('over-limit and corrupt scans are rejected before starting recognition', async () => {
  let calls = 0
  const recognize = async () => {
    calls++
    return []
  }
  const bytes = await pdf(...Array(maxScans + 1).fill(scan))
  await assert.rejects(copyPdf(bytes, recognize), /more than 12 pages.*Split/)
  await assert.rejects(copyPdf(bytes.subarray(0, -20), recognize), /complete, unencrypted PDF/)
  assert.equal(calls, 0)
})

const mac = { skip: !recognitionAvailable(), timeout: 30_000 }
test(
  'actual macOS Vision reads a mixed upload and an attached scan without changing chat content or calling a model',
  mac,
  async (t) => {
    const app = await appFixture(t)
    const url = await listen(app.server)
    const preview = async (path: string, bytes?: Buffer) => {
      const response = await fetch(url + '/api/' + path, {
        method: 'POST',
        headers: {
          'X-OpenDawn': '1',
          Origin: url,
          'Content-Type': bytes ? 'application/octet-stream' : 'application/json',
        },
        body: bytes ? new Uint8Array(bytes) : '{}',
      })
      const content = (await response.json()) as Awaited<ReturnType<typeof editableFile>>
      assert.equal(response.status, 200, JSON.stringify(content))
      assert.equal(content.kind, 'document')
      assert.match(content.body, /river room volunteers/i)
      assert.match(content.body, /5:30.*16 guests/is)
      assert.match(content.notes.join(' '), /Apple Vision.*Check the text/)
      return content
    }
    const mixed = await preview(
      'import-preview?name=Poster.pdf',
      await pdf(label('Welcome'), scan + ' ' + label('Archive copy'), label('Goodbye')),
    )
    assert.match(mixed.body, /Welcome.*River Room.*Archive copy.*Goodbye/is)
    assert.equal(mixed.body.match(/Archive copy/gi)?.length, 1)
    // A Make import should not depend on the three-page chat preview.
    const later = await preview('import-preview?name=Book.pdf', await pdf('q Q', 'q Q', 'q Q', scan, scan))
    assert.match(later.notes.join(' '), /locally on pages 4, 5/)
    assert.equal(later.body.match(/river room volunteers/gi)?.length, 2)
    assert.equal(app.store.all('attachments').length, 0)
    const original = await pdf(scan)
    const file = await attach(app.store, 'Notice.pdf', original)
    assert.equal(readFile(app.store, file.id).text, '')
    const images = readPdfPreviews(app.store, file.id)
    assert.equal(images.length, 1)
    await preview('attachments/' + file.id + '/import-preview')
    assert.equal(readFile(app.store, file.id).text, '')
    assert.deepEqual(readFile(app.store, file.id).bytes, original)
    assert.deepEqual(readPdfPreviews(app.store, file.id), images)
    assert.equal(app.store.all('artifacts').length, 0)
    assert.deepEqual(app.calls, [])
  },
)

test('closing an import preview kills its running Vision process and releases the parser', mac, async (t) => {
  const app = await appFixture(t)
  const url = await listen(app.server)
  const ctl = new AbortController()
  const bytes = await pdf(scan, scan)
  const children: ChildProcess[] = []
  const stopped = Promise.withResolvers<void>()
  const events = channel('child_process')
  const handle = (event: unknown) => {
    const child = (event as { process: ChildProcess }).process
    child.once('spawn', () => {
      if (child.spawnfile === '/usr/bin/osascript' && child.spawnargs.at(-1)?.endsWith('/ocr/recognize.js')) {
        children.push(child)
        child.once('close', () => stopped.resolve())
        ctl.abort()
      }
    })
  }
  events.subscribe(handle)
  try {
    const request = fetch(url + '/api/import-preview?name=Poster.pdf', {
      method: 'POST',
      headers: { 'X-OpenDawn': '1', Origin: url, 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array(bytes),
      signal: ctl.signal,
    })
    await assert.rejects(request, { name: 'AbortError' })
    await stopped.promise
    assert.equal(children.length, 1)
    assert.equal(children[0].signalCode, 'SIGKILL')
  } finally {
    events.unsubscribe(handle)
  }
  const title = await inspectAttachment('Simple.pdf', await pdf(label('Title')))
  assert.equal((await editableFile(title)).body, 'Title')
})

test('aborted queued imports leave no waiting entries, even under load', async () => {
  const file = await inspectAttachment('Short.txt', Buffer.from('Local note'))
  const active = [editableFile(file), editableFile(file)]
  const controller = new AbortController()
  const queued = Array.from({ length: 8 }, () =>
    assert.rejects(editableFile(file, 0, controller.signal), { name: 'AbortError' }),
  )
  const full = assert.rejects(editableFile(file), /Other documents are still being read/)
  controller.abort()
  const next = editableFile(file)
  await Promise.all([...active, ...queued, full])
  assert.equal((await next).body, 'Local note')
})
