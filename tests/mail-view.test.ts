import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { crc32 } from 'node:zlib'
import { mailView } from '../server/connectors/mail-view.ts'
import { asContext, citation } from '../server/context.ts'
import { gmailFixture, headers, rawMessage } from './gmail-reply-fixture.ts'
import { appFixture } from './harness.ts'
import { multipart, pixel, plainPart } from './mail-view-fixture.ts'
import { microsoftFixture } from './microsoft-fixture.ts'

const signal = new AbortController().signal

test('Gmail source display reads the original once, preserving the text and verified reply headers separately', async (t) => {
  const { kit, sourceId, state, calls, sends, plan } = gmailFixture(t)
  state.original.raw = Buffer.from(headers.join('\r\n') + '\r\n' + multipart()).toString('base64url')
  const { item, mailView: view } = await kit.displayDetail(sourceId, signal)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url.search, '?format=raw')
  assert.equal(item.body, plainPart.replaceAll('\r', ''))
  assert.equal(item.id, sourceId)
  assert.equal(view?.blockedImages, true)
  const display = JSON.stringify(view)
  assert.match(display, /Quantities & delivery/)
  assert.ok(display.includes('data:image/png;base64,' + pixel))
  assert.doesNotMatch(display, /remote\.example|<img|dot@fixture|Message-ID|\*1\. Print schedule\*/)
  assert.doesNotMatch(
    JSON.stringify([item, citation(item), asContext([item], 'UTC')]),
    /Quantities|data:image|mailView/,
  )
  const reply = plan(item)
  assert.ok(reply.type === 'send_email' && reply.reply?.sourceId === sourceId)
  assert.deepEqual(await kit.detail(sourceId), item)
  assert.deepEqual(sends, [])
  state.original.raw = rawMessage(headers, '<strong>Literal plain text</strong>')
  const plain = await kit.displayDetail(sourceId, signal)
  assert.equal(plain.mailView, undefined)
  assert.equal(plain.item.body, '<strong>Literal plain text</strong>')
})

test('local searches, background reads, citations and saved state never carry formatted mail', async (t) => {
  const {
    worker: { kit },
    store,
  } = await appFixture(t)
  const path = join(kit.inboxPath, 'sample.eml')
  const write = (body: string) =>
    writeFileSync(path, ['Subject: Printing', 'Date: ' + new Date().toUTCString(), body].join('\r\n'))
  write(multipart())
  const result = await kit.recent({ kind: 'mail' })
  assert.equal(result.items.length, 1)
  const [row] = result.items
  const live = await kit.detail(row.id, signal, true)
  const display = await kit.displayDetail(row.id, signal)
  assert.deepEqual(display.item, live)
  assert.match(JSON.stringify(display.mailView), /Quantities/)
  assert.equal(row.body, undefined)
  assert.doesNotMatch(
    JSON.stringify([result, live, store.all('messages'), store.all('tasks')]),
    /mailView|Quantities|data:image/,
  )
  write('Content-Type: text/html; charset=UTF-8\r\n\r\n<p>Updated <b>message</b></p>')
  const next = await kit.displayDetail(row.id, signal)
  assert.equal(next.item.body, 'Updated message')
  assert.deepEqual(next.mailView?.content, [
    { tag: 'p', children: ['Updated ', { tag: 'b', children: ['message'] }] },
  ])
  await assert.rejects(kit.displayDetail(row.id + 'x', signal))
  await assert.rejects(kit.displayDetail(row.id, AbortSignal.abort()))
})

test('only a selected Outlook mail item requests HTML, never searches, model reads or calendar details', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const provider = microsoftFixture(t)
  const account = await provider.connect(kit)
  const [event, mail] = (await kit.search('Jacaranda', { connectorId: account.id })).items
  assert.equal((await kit.detail(mail.id)).body, 'Meet at the dock.')
  const selected = await kit.displayDetail(mail.id, signal)
  assert.deepEqual(selected.mailView?.content, [{ tag: 'p', children: ['Meet at the dock.'] }])
  assert.equal(selected.item.body, 'Meet at the dock.')
  assert.equal((await kit.displayDetail(event.id, signal)).mailView, undefined)
  assert.deepEqual(provider.bodyPreferences, ['text', 'text', 'text', 'html', 'text'])
  provider.spoofed = true
  await assert.rejects(kit.displayDetail(mail.id, signal), /no longer available/)
})

test('mail presentation permits only inert structure, safe styles and explicit public HTTPS links', () => {
  const view = mailView(`<!doctype html><head><link rel="stylesheet" href="https://remote.test">
    <meta http-equiv="refresh" content="0; URL=https://remote.test"><title>secret</title></head><body>
    <script>alert('secret')</script><style>@import 'secret'</style>
    <div style="display: none !important">secret</div><p hidden>secret</p><span style="visibility:hidden">secret</span>
    <iframe srcdoc="secret"></iframe><svg onload="secret"><text>secret</text></svg>
    <form action="/api/messages"><input value="secret"><button>secret</button></form>
    <table role="presentation" background="secret"><tr><td colspan="2"><span style="font-size:99px; font-weight:700; background:url(secret); position:fixed; z-index:100; color:rgb(4, 90, 112);" id="secret" onclick="secret">Keep &amp; show</span></td></tr></table>
    <a href="https://example.org/open?a=1&amp;b=2" ping="secret" download="secret" target="_self">Read</a>
    <a href="java&#x73;cript:secret">unsafe</a><a href="/api/secret">relative</a>
    <a href="https://secret@site.org">userinfo</a><a href="https://127.0.0.1/secret">local</a>
    <img src="data:image/svg+xml;base64,AAAA" alt="Vector"><img src="https://remote.test/secret" srcset="secret" alt="Logo" onerror="secret">
    <img src="cid:secret" alt="Other"><img width="1" height="1" src="//remote.test/track" alt="secret">
    &lt;img onerror=literal&gt;</body>`)
  assert.ok(view?.blockedImages)
  const doc = JSON.stringify(view)
  assert.doesNotMatch(
    doc,
    /secret|remote\.test|image\/svg|position|onclick|srcset|download|iframe|script|form|input|button|z-index|target/,
  )
  for (const value of [
    'Keep & show',
    'fontWeight',
    '34px',
    '#045a70',
    'colSpan',
    'presentation',
    'Logo',
    'Vector',
    'Other',
    '<img onerror=literal>',
    'https://example.org/open?a=1&b=2',
  ])
    assert.ok(doc.includes(value), value)
  assert.equal(doc.match(/"href"/g)?.length, 1)
})

test('only referenced, unambiguous inline images with valid containers reach the reader', () => {
  const file = {
    filename: 'ignored.png',
    disposition: 'inline',
    related: true,
    contentId: '<one>',
    content: Buffer.from(pixel, 'base64'),
    mimeType: 'image/png',
  }
  const ref = '<img alt="Logo" src="cid:one">'
  const inline = '<img src="data:image/png;base64,' + pixel + '">'
  assert.equal(mailView(ref + inline, [file])?.content.length, 2)
  assert.equal(mailView(ref, [{ ...file, disposition: null }])?.blockedImages, false)
  assert.equal(mailView(ref, [file, file]), undefined)
  assert.equal(mailView(ref, [{ ...file, disposition: 'attachment' }]), undefined)
  assert.equal(mailView(ref, [{ ...file, contentId: 'other' }]), undefined)
  assert.equal(mailView(ref, [{ ...file, mimeType: 'image/jpeg' }]), undefined)
  assert.equal(mailView(ref, [{ ...file, content: Buffer.alloc(1024 * 1024 + 1) }]), undefined)
  const fake = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString('base64')
  const output = mailView('<img src="data:image/png;base64,' + fake + '" alt="Logo"><b>Valid</b>' + inline)
  assert.ok(output)
  const doc = JSON.stringify(output)
  assert.ok(!doc.includes(fake) && doc.includes('Logo') && doc.includes('Valid') && doc.includes(pixel))
})

test('inline image limits account for decoded pixels across all images', () => {
  const data = Buffer.from(pixel, 'base64')
  // Adjust the header only. No browser decodes this fixture.
  const png = (width: number, height: number) => {
    data.writeUInt32BE(width, 16)
    data.writeUInt32BE(height, 20)
    data.writeUInt32BE(crc32(data.subarray(12, 29)), 29)
    return '<img src="data:image/png;base64,' + data.toString('base64') + '">'
  }
  assert.equal(mailView(png(8193, 1)), undefined)
  assert.equal(mailView(png(5000, 5000)), undefined)
  assert.equal(mailView(png(4000, 3000).repeat(3))?.content.length, 2)
  assert.equal(mailView(png(1, 1).repeat(50))?.content.length, 24)
})

test('empty, oversized and excessively nested alternatives fall back to plain text', () => {
  for (const html of [
    '',
    '<br> <script>nothing</script>',
    '<img src="https://example.org/track">',
    '<div>'.repeat(100) + 'Deep',
    'a'.repeat(1024 * 1024 + 1),
    '<span>x</span>'.repeat(13000),
  ])
    assert.equal(mailView(html), undefined)
  assert.ok(mailView('<p>still works</p>'))
})
