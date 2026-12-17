import { mock } from 'node:test'
import { join } from 'node:path'
import { test, expect, button, item } from './fixture.ts'
import { checkWatches } from '../server/watches/index.ts'
import { watches } from '../server/watches/state.ts'
import { gmailInStore, rawMessage, sender, threadRow } from '../tests/gmail-reply-fixture.ts'

for (const width of [1280, 375]) {
  test(
    'a watched reply goes from chat to a verified, unsent Gmail review at ' + width,
    async ({ page, opendawn }) => {
      const { store: s, worker: w } = opendawn.instance
      const signal = new AbortController().signal
      const body = 'Thanks for the update. Could you clarify the options?'
      await page.setViewportSize({ width, height: 840 })
      await page.emulateMedia({ reducedMotion: 'reduce' })
      s.meta('preferences', { ...s.settings, timezone: 'UTC', quietStart: '00:00', quietEnd: '00:00' })
      try {
        const { state, sourceId, signed, sends, calls } = gmailInStore(s, mock)
        state.original.internalDate = state.rows[0].internalDate = String(Date.now() - 60_000)
        w.kit.recent = async () => w.kit.watchThread(sourceId, signal)
        w.stream = async function* () {
          yield JSON.stringify({
            operation: 'create',
            condition: 'reply',
            trigger: 'When the supplier replies',
            target: 'supplier',
            deadline: '',
            output: 'draft',
          })
        }
        await page.reload()
        const composer = page.locator('.chat .composer textarea')
        const request = 'When the supplier replies, prepare a reply.'
        if (width === 1280) await composer.pressSequentially(request)
        await button(page, 'Add to chat').click()
        await item(page, 'Add from connected apps').click()
        const sources = page.getByRole('dialog', { name: 'Sources' })
        await sources.getByText('Original topic', { exact: true }).click()
        await expect(button(sources, 'Summarize')).toBeVisible()
        await button(sources, 'Use in chat').click()
        await expect(sources).toHaveCount(0)
        await expect(button(page, 'Connected source')).toBeVisible()
        await expect(composer).toHaveValue(width === 1280 ? request : '')
        if (width === 375) await composer.pressSequentially(request)
        // Opening the selected source was deliberate. The watch itself needs metadata only.
        calls.length = 0
        await button(page.locator('.chat'), 'Send message').click()
        await expect(page.locator('.chat')).toContainText('Manage in Tasks')
        await expect(page.getByRole('dialog')).toHaveCount(0)
        expect(watches(s)).toMatchObject([{ status: 'watching', sourceId }])
        const at = Date.now()
        const answer = { ...threadRow('answer', 5000), internalDate: String(at) }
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
