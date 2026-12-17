import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { application, listen } from '../server/app.ts'
import { folder, idle } from './harness.ts'
import { version } from '../server/files.ts'
import { liveStream, useLiveModel } from './live-model.ts'
import { mainId } from '../shared/app.ts'
import { slideParts } from '../shared/formats.ts'
import { inboxExamples } from '../server/workspace.ts'

// This exercises the real built UI, SQLite, loopback model and disposable file
// connector. It never switches providers, selects user data or approves actions.
test(
  'installed local model, from composer through follow-ups, reviews and sources',
  {
    skip: process.env.OPENDAWN_TEST_ASSISTANT !== '1',
    timeout: 360000,
  },
  async (t) => {
    const dir = folder(t)
    const debug = Boolean(process.env.OPENDAWN_TEST_ASSISTANT_DEBUG)
    const app = await application({ dir, worker: false, stream: liveStream })
    t.after(() => app.close())
    useLiveModel(app.store)
    const origin = await listen(app.server)
    const browser = await chromium.launch({ headless: true })
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1440, height: 810 } })
    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(err.message))
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (!['http:', 'https:'].includes(url.protocol) || url.origin === origin) return route.continue()
      errors.push('Off-device request ' + url.origin)
      return route.abort()
    })
    await page.goto(origin)
    await page.locator('.workspace').waitFor()
    const s = app.store
    const send = async (text: string) => {
      const form = page.locator('.chat .composer')
      await form.locator('textarea').fill(text)
      const next = page.waitForResponse(
        (res) => res.url() === origin + '/api/messages' && res.request().method() === 'POST',
      )
      await form.getByRole('button', { name: 'Send message', exact: true }).click()
      const response = await next
      assert.equal(response.ok(), true, await response.text())
      const { id } = await response.json()
      await idle(s, 120000)
      const result = s.need('messages', id)
      assert.equal(result.status, 'done', result.error)
      await page
        .locator('[data-message="' + id + '"]')
        .first()
        .waitFor()
      if (debug) console.log(text, result.text, result.artifact && version(s, result.artifact).body.slice(0, 500))
      return result
    }
    await t.test('recall and a short factual answer', async () => {
      await send('Remember that the venue for our pottery class is Violet Hall.')
      const answer = await send('What is the name of the venue for our pottery class? Reply with just its name.')
      assert.match(answer.text, /Violet Hall/i)
    })
    await t.test('original document, read-only question, edit and conversion preserve all versions', async () => {
      const file = await send(
        'Write a short project proposal for a short film called Moonbeam. Use a fixed budget of $715. Include the amount and a short title. Keep it under 70 words.',
      )
      assert.ok(file.artifact)
      const original = version(s, file.artifact)
      assert.match(original.body, /715/)
      assert.doesNotMatch(original.body, /Violet Hall|pottery class/i)
      const answer = await send('What is the budget in that proposal? Give only the amount.')
      assert.match(answer.text, /715/)
      assert.equal(s.need('artifacts', file.artifact).version, 1)
      const revised = await send('Change the budget in that proposal to $895 and preserve the rest.')
      assert.equal(revised.artifact, file.artifact)
      assert.match(version(s, file.artifact).body, /895/)
      const deck = await send('Turn that proposal into a 3-slide deck. Include the updated budget number.')
      assert.equal(deck.goal, undefined)
      assert.deepEqual(s.jobForMessage(deck.id)?.reference, { id: file.artifact, version: 2 })
      assert.ok(deck.artifact)
      assert.notEqual(deck.artifact, file.artifact)
      const body = version(s, deck.artifact).body
      assert.equal(slideParts(body).length, 3)
      assert.match(body, /895/)
      assert.equal(s.need('artifacts', file.artifact).version, 2)
      assert.equal(version(s, file.artifact, 1).body, original.body)
    })
    await t.test('two linked deliverables end with a review, leaving the local draft unsent', async () => {
      const result = await send(
        'Write a short memo on the benefits of urban gardens, then draft an email to priya@example.org summarizing it.',
      )
      assert.equal(result.plan?.length, 2)
      const [a, b] = result.plan!.map((id) => s.need('tasks', id))
      assert.ok(a.artifact, a.summary)
      assert.match(version(s, a.artifact).body, /garden/i)
      const review = s.all('approvals').find((a) => a.task === b.id)
      assert.equal(review?.state, 'pending', b.summary)
      assert.equal(review?.action.type, 'draft_email')
      assert.deepEqual(review.action.to, ['priya@example.org'])
      assert.match(review.action.body, /garden/i)
      await page.locator('.approval-card').last().waitFor()
    })
    await t.test('source-aware brief with task links and persistence after reload', async () => {
      inboxExamples(app.worker)
      const brief = await send('Give me my morning brief.')
      assert.ok(brief.sources?.some((i) => i.kind === 'mail'))
      assert.match(brief.text, /Workshop planning with Priya/)
      assert.doesNotMatch(brief.text, /connect gmail|via gmail|send access/i)
      // A suggested task has an action title. Check the underlying email
      // and linked task independently of the generated wording.
      const venue = brief.brief?.items.find((i) => {
        const source = i.source && brief.sources?.[i.source - 1]
        return source && source.kind === 'mail' && source.title === 'Venue quote needs approval today'
      })
      assert.ok(venue?.source && venue.task)
      for (const item of brief.brief?.items || []) {
        const task = item.task && s.need('tasks', item.task)
        if (task) assert.equal(task.status, item.status)
        if (!item.source) continue
        const cited = brief.sources?.[item.source - 1]
        assert.ok(cited)
        if (task) {
          assert.equal(task.sourceId, cited.id)
          assert.deepEqual(task.finding?.sources[0], cited)
          assert.equal(task.title, item.title)
        } else assert.ok(cited.title.includes(item.title))
      }
      const id = brief.id
      await page.reload()
      const card = page.locator('[data-message="' + id + '"]').first()
      await card.locator('.sources-row').waitFor()
      assert.equal(s.need('messages', id).channel, mainId)
      assert.equal(
        s.all('approvals').some((a) => a.state === 'running' || a.state === 'approved'),
        false,
      )
    })
    assert.deepEqual(errors, [])
  },
)
