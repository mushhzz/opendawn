import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { enqueue, makeKind } from '../server/intent.ts'
import { version } from '../server/files.ts'
import { mainId } from '../shared/app.ts'
import { structuredFile, structuredFormat } from '../server/structured.ts'
import { checkWebFile, looping } from '../server/structured/web.ts'
import { streamModel } from '../server/providers/index.ts'
import { appFixture, job, workspace, idle } from './harness.ts'

const poster =
  'Make a portrait event poster for INK & TIDE, an artist print exchange. Include only the title, event description, West Pier Hall, 12 October, 2–5 pm, and Free entry. Use a bold contemporary typographic composition with a large original blue and coral abstract wave print in inline SVG on warm cream paper. No stock images, extra copy or controls.'
const calculator =
  'Create a ticket calculator for the Clay Studio workshop. Number input for attendees (1 to 20, initial 2), a checkbox for an optional $8 materials kit charged once per order, and reset. Tickets cost $12 each. Display the total in dollars and update it immediately. Reset must restore 2 attendees and no kit.'
const webDocument = (body: string) =>
  '<!DOCTYPE html><html><head><title>Example</title></head><body>' + body + '</body></html>'

test('generated HTML is inspected without running it, with structural and script errors caught before saving', (t) => {
  const s = workspace(t),
    j = job(s, 'Build an example page.', 'artifact', { kind: 'page' })
  const sample = webDocument('<h1>Example</h1><script>throw new Error("never run")</script>')
  assert.equal(checkWebFile(j, '```html\n' + sample + '\n```'), sample)
  assert.throws(() => checkWebFile(j, '<html><body>unclosed'), /complete HTML5/)
  assert.throws(() => checkWebFile(j, webDocument('<script>function init( {</script>')), /JavaScript/)
  assert.throws(
    () => checkWebFile(j, webDocument('<script src="https://example.test/chart.js"></script>')),
    /embedded/,
  )
  assert.throws(() => checkWebFile(j, webDocument('<img src="/assets/user.jpg">')), /embedded/)
  const anim = job(s, 'Make an animation.', 'artifact', { kind: 'motion' })
  assert.throws(() => checkWebFile(anim, webDocument('<b>Hey</b>')), /animation/)
  assert.equal(looping('abc'.repeat(22)), false)
  assert.equal(looping((sample + 'z'.repeat(180)).repeat(5)), true)
  assert.equal(looping(Array.from({ length: 510 }, (_, i) => '<b>' + i + '</b>').join('')), false)
})

test('the worker corrects one malformed local page, never replays hosted work or replaces a previous version on failure', async (t) => {
  const page = webDocument('<h1>One repaired file</h1>')
  const { store, worker, calls } = await appFixture(t, async function* (request) {
    if (request.messages.at(-1)?.content.includes('Regenerate the whole file.')) yield page
    else yield '<html><body><h1>At the limit'
  })
  const saved = enqueue(store, { channel: mainId, kind: 'page', text: 'Build a static page.' })
  worker.kick()
  await idle(store)
  assert.equal(calls.length, 2)
  assert.match(calls[1].messages.at(-1)!.content, /complete HTML5/)
  const file = store.need('messages', saved.id).artifact!
  assert.equal(version(store, file).body, page)
  store.meta('preferences', { ...store.settings, model: { provider: 'codex', model: '' } })
  const edit = enqueue(store, { channel: mainId, artifact: file, text: 'Add a header.' })
  worker.kick()
  await idle(store)
  assert.equal(calls.length, 3)
  assert.equal(store.need('messages', edit.id).status, 'error')
  assert.equal(version(store, file).body, page)
  assert.equal(store.need('artifacts', file).version, 1)
})

test('simple event posters check the actual range, keep dates grounded and escape generated copy', (t) => {
  const s = workspace(t)
  const j = job(s, 'Make an event poster for the festival. Text only. 8 June, 5–7 pm.', 'artifact', {
    kind: 'design',
  })
  const data = {
    title: 'Study <script> & sound',
    when: '8 June, 5–7 pm',
    where: 'Upstairs',
    detail: '',
    description: 'Come along.',
  }
  assert.ok(structuredFormat(j, false))
  const file = structuredFile(j, JSON.stringify(data))
  assert.match(file.body, /Study &lt;script&gt; &amp; sound/)
  assert.doesNotMatch(file.body, /<script>/)
  for (const when of ['8 June, 7 pm', '8 June 2027, 5–7 pm', '9 June, 5–7 pm'])
    assert.throws(() => structuredFile(j, JSON.stringify({ ...data, when })), /date|year/)
  const art = job(s, poster, 'artifact', { kind: 'design' })
  assert.throws(
    () =>
      structuredFile(
        art,
        JSON.stringify({
          ...data,
          when: '12 October 2–5 pm',
          artwork: '<svg viewBox="0 0 600 400"><script>bad()</script></svg>',
        }),
      ),
    /shapes/,
  )
  assert.equal(
    structuredFormat(job(s, poster + ' Square, with a photo of my dog.', 'artifact', { kind: 'design' }), false),
    undefined,
  )
  assert.equal(
    structuredFormat(job(s, poster, 'artifact', { kind: 'design', artifact: 'existing' }), false),
    undefined,
  )
})

test('price tools keep money in cents, support multiple rates and reject invented amounts', async (t) => {
  const s = workspace(t)
  const prompt =
    'Build a cost estimator for the studio. €11.50 each, 1–25 people. Two optional checkboxes. €2.35 per person for clay and €10 for delivery once. Add a reset.'
  assert.equal(makeKind(prompt), 'page')
  const j = job(s, prompt, 'artifact', { kind: 'page' })
  const data = {
    title: 'Class',
    quantity: 'Seats',
    unitPrice: '€11.50',
    extra1: 'Clay | €2.35 | each',
    extra2: 'Delivery | €10 | once',
  }
  const file = structuredFile(j, JSON.stringify(data))
  assert.match(file.body, /n \* 1150/)
  assert.match(file.body, /data-price="235" data-each="1"/)
  assert.match(file.body, /data-price="1000" data-each="0"/)
  assert.throws(() => structuredFile(j, JSON.stringify({ ...data, unitPrice: '€12' })), /supplied price/)
  assert.throws(() => structuredFile(j, JSON.stringify({ ...data, unitPrice: '$11.50' })), /supplied price/)
  for (const text of [
    prompt + ' Offer a 15% discount.',
    prompt + ' Add tax.',
    prompt + ' Use radio buttons.',
    prompt + ' Include a slider.',
  ]) {
    assert.equal(structuredFormat(job(s, text, 'artifact', { kind: 'page' }), false), undefined)
  }
  const escaped = structuredFile(j, JSON.stringify({ ...data, quantity: '</label><script>alert(1)</script>' }))
  assert.doesNotMatch(escaped.body, /<script>alert/)
  assert.equal(checkWebFile(j, file.body), file.body)
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const tab = await browser.newPage({ offline: true, viewport: { width: 320, height: 540 } })
  await tab.setContent(file.body)
  await tab.getByRole('spinbutton').fill('3')
  await tab.getByRole('checkbox', { name: /Clay/ }).check()
  await tab.getByRole('checkbox', { name: /Delivery/ }).check()
  assert.equal(await tab.locator('output').textContent(), '€51.55')
  await tab.getByRole('button', { name: 'Reset' }).click()
  assert.equal(await tab.locator('output').textContent(), '€11.50')
})

test(
  'live local Make produces a working calculator and an event poster that fits both preview sizes',
  {
    skip: process.env.OPENDAWN_TEST_WEB_FILES !== '1',
    timeout: 240000,
  },
  async (t) => {
    const { store, worker } = await appFixture(t, async function* (request) {
      assert.equal(request.config.provider, 'ollama')
      assert.equal(request.responseFormat, 'json')
      yield* streamModel(request)
    })
    async function make(text: string) {
      const sent = enqueue(store, { channel: mainId, text })
      worker.kick()
      await idle(store, 115000)
      const response = store.need('messages', sent.id)
      assert.equal(response.status, 'done', response.error)
      return version(store, response.artifact!).body
    }
    const price = await make(calculator)
    const event = await make(poster)
    // Only execute the app's own calculator script built from typed prices. The
    // model supplies labels and vector paths, never executable code here.
    assert.match(price, /const quantity = document\.querySelector\('#quantity'\)/)
    assert.doesNotMatch(event, /<script/i)
    const browser = await chromium.launch({ headless: true })
    t.after(() => browser.close())
    for (const [width, height] of [
      [390, 585],
      [1024, 768],
    ]) {
      for (const html of [price, event]) {
        const tab = await browser.newPage({
          offline: true,
          javaScriptEnabled: html === price,
          viewport: { width, height },
        })
        tab.setDefaultTimeout(3500)
        await tab.setContent(html)
        assert.deepEqual(
          await tab.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight]),
          [width, height],
        )
        if (html === event) {
          const text = await tab.locator('body').innerText()
          assert.match(text, /West Pier Hall/i)
          assert.match(text, /12 October/i)
          assert.match(text, /2\s*[–—-]\s*5\s*pm/i)
          assert.match(text, /free entry/i)
          assert.ok((await tab.locator('svg').boundingBox())!.height > 100)
        } else {
          const qty = tab.getByRole('spinbutton'),
            opt = tab.getByRole('checkbox')
          const total = () => tab.locator('output').textContent()
          assert.equal(await total(), '$24.00')
          await qty.fill('5')
          assert.equal(await total(), '$60.00')
          await opt.check()
          assert.equal(await total(), '$68.00')
          await tab.getByRole('button', { name: 'Reset' }).click()
          assert.equal(await total(), '$24.00')
          assert.equal(await opt.isChecked(), false)
          for (const value of ['0', '21', '']) {
            await qty.fill(value)
            assert.match((await total())!, /1–20/)
          }
          await qty.fill('20')
          assert.equal(await total(), '$240.00')
        }
        await tab.close()
      }
    }
  },
)
