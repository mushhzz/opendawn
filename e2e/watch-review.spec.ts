import { mock } from 'node:test'
import { join } from 'node:path'
import { test, expect, button } from './fixture.ts'
import { checkWatches, watchTurn } from '../server/watches/index.ts'
import { gmailInStore, rawMessage, received, sender, threadRow } from '../tests/gmail-reply-fixture.ts'
import { job } from '../tests/harness.ts'

for (const width of [1280, 375]) {
  test(
    'a watched reply goes from chat to a verified, unsent Gmail review at ' + width,
    async ({ page, opendawn }) => {
      const { store: s, worker: w } = opendawn.instance
      const signal = new AbortController().signal
      const at = Number(received) + 1000
      const body = 'Thanks for the update. Could you clarify the options?'
      await page.setViewportSize({ width, height: 840 })
      await page.emulateMedia({ reducedMotion: 'reduce' })
      s.meta('preferences', { ...s.settings, timezone: 'UTC', quietStart: '00:00', quietEnd: '00:00' })
      try {
        const { state, sourceId, signed, sends, calls } = gmailInStore(s, mock)
        const j = {
          ...job(s, 'When the supplier replies, prepare a reply.', 'answer', { sourceId }),
          watchRequest: true,
        }
        const create = await watchTurn(
          s,
          w.kit,
          j,
          async function* () {
            yield JSON.stringify({
              operation: 'create',
              condition: 'reply',
              trigger: 'When the supplier replies',
              target: 'supplier',
              deadline: '',
              output: 'draft',
            })
          },
          signal,
          at,
        )
        s.atomic(() => s.patch('messages', j.output, { ...create!(), status: 'done' }))
        const answer = threadRow('answer', 5000)
        state.rows.push(answer)
        state.otherMessages.set(state.original.id, state.original)
        state.original = { ...answer, raw: rawMessage() }
        await checkWatches(
          s,
          w.kit,
          async function* () {
            yield JSON.stringify({ quote: 'Short & clear', text: body })
          },
          signal,
          at + 16 * 60_000,
        )
        const draft = s.all('messages').find((m) => m.watchDraft)
        expect(draft?.watchDraft).toBe(body)
        const list = w.kit.list.bind(w.kit)
        const review = page.getByRole('button', { name: /^Review Gmail reply/ })
        if (width === 375) {
          w.kit.list = () => list().map((account) => ({ ...account, actions: [] }))
          await page.reload()
          await expect(page.getByText(body, { exact: false }).first()).toBeVisible()
          await expect(review).toHaveCount(0)
          w.kit.list = list
        }
        await page.reload()
        await expect(review).toBeVisible()
        await expect(review).toBeInViewport()
        const proposal = page.locator('.watch-draft pre')
        await expect(proposal).toContainText(body)
        expect(await proposal.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
        await expect(page.getByRole('dialog')).toHaveCount(0)
        expect(
          await review.evaluate(
            (b) => b.scrollWidth <= b.clientWidth + 1 && b.getBoundingClientRect().right <= innerWidth,
          ),
        ).toBe(true)
        expect(calls.every((c) => c.url.searchParams.get('format') === 'metadata')).toBe(true)
        expect(s.all('approvals')).toHaveLength(0)
        if (process.env.OPENDAWN_WATCH_SHOTS)
          await page.screenshot({ path: join(process.env.OPENDAWN_WATCH_SHOTS, 'draft-' + width + '.png') })
        const requested = page.waitForRequest('**/api/messages/*/review-reply')
        await review.click()
        expect((await requested).postDataJSON()).toEqual({ updatedAt: draft!.updatedAt })
        const card = page.locator('.chat .approval-card')
        await expect(card).toContainText('Gmail reply')
        await expect(card).toContainText(sender)
        await expect(card).toContainText(body)
        await expect(button(card, 'Send')).toBeEnabled()
        await expect(review).toHaveCount(0)
        await expect(page.getByRole('dialog')).toHaveCount(0)
        expect(s.all('approvals')).toMatchObject([
          {
            state: 'pending',
            action: {
              type: 'send_email',
              to: [sender],
              body,
              reply: { sourceId: signed('answer') },
            },
          },
        ])
        expect(sends).toEqual([])
        if (process.env.OPENDAWN_WATCH_SHOTS)
          await page.screenshot({ path: join(process.env.OPENDAWN_WATCH_SHOTS, 'review-' + width + '.png') })
      } finally {
        mock.restoreAll()
      }
    },
  )
}
