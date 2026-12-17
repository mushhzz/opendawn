import { z } from 'zod'
import type { SourceItem } from '../../shared/connectors.ts'
import type { Connectors } from '../connectors/index.ts'
import { canReply, gmailOriginal } from '../connectors/gmail-reply.ts'
import { singleSender } from '../connectors/mail.ts'
import { planMail } from '../mail-review.ts'
import { prepare } from '../reviews.ts'
import { revision } from '../schema.ts'
import { AppError, type Store } from '../store.ts'
import { authorized, Incomplete, readThread, replies, replyHash, superseded } from './sources.ts'
import { visible, watches } from './state.ts'

const request = z.strictObject({ updatedAt: revision })
const stale = () => new AppError('This conversation or draft changed. Open the latest email to reply.', 409)

/** The watch itself can only read metadata and post text. A deliberate click
 * on that result allows one live original-message read to prepare its review.
 * The browser never supplies a recipient, source, subject or draft body. */
export async function reviewWatchDraft(
  s: Store,
  kit: Connectors,
  id: string,
  input: unknown,
  cancel: AbortSignal,
) {
  const { updatedAt } = request.parse(input)
  const workspace = s.workspaceId
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(30_000)])
  function current() {
    signal.throwIfAborted()
    const m = s.need('messages', id)
    const w = watches(s).find((row) => row.result === m.id)
    const ref = m.sources?.[0]
    if (
      workspace !== s.workspaceId ||
      !w ||
      !visible(s, w) ||
      w.status !== 'completed' ||
      w.diagnostic !== 'reply' ||
      w.output !== 'draft' ||
      w.baseline.kind !== 'gmail' ||
      !w.replyHash ||
      m.channel !== w.channel ||
      m.role !== 'assistant' ||
      m.status !== 'done' ||
      m.quote !== w.origin ||
      !m.command ||
      m.internal ||
      m.approval ||
      m.task ||
      m.edited ||
      m.updatedAt !== updatedAt ||
      !m.watchDraft ||
      m.sources?.length !== 1 ||
      ref?.kind !== 'mail' ||
      ref.connectorId !== w.connector
    )
      throw stale()
    const list = kit.list()
    const account = list.find((c) => c.id === w.connector)
    if (!account || !authorized(list, w) || !canReply(account, account.name))
      throw new AppError('The original Gmail account needs read and send access to prepare a reply.', 409)
    if (
      s
        .all('approvals')
        .some(
          (a) => a.state !== 'declined' && a.action.type === 'send_email' && a.action.reply?.sourceId === ref.id,
        )
    )
      throw new AppError(
        'There is already a review or receipt for this message. Check it before replying again.',
        409,
      )
    return { w, ref, text: m.text, body: m.watchDraft, baseline: w.baseline }
  }
  const { w, ref, text, body, baseline } = current()
  let latest: SourceItem
  try {
    const { items } = await readThread(kit, w.sourceId, signal, baseline.requireSent)
    current()
    latest = replies(w, baseline, items, Date.now())[0]
    if (
      !latest ||
      latest.id !== ref.id ||
      latest.date !== ref.date ||
      replyHash(latest, text, body) !== w.replyHash ||
      superseded(latest, items)
    )
      throw stale()
  } catch (error) {
    if (error instanceof Incomplete)
      throw new AppError('Gmail could not verify the entire thread. Check the latest email before replying.', 409)
    throw error
  }
  const item = await kit.detail(ref.id, signal, false, 'mail')
  return s.atomic(() => {
    const live = current()
    const original = gmailOriginal(item)
    if (
      live.w.revision !== w.revision ||
      live.text !== text ||
      live.body !== body ||
      item.id !== ref.id ||
      item.connectorId !== w.connector ||
      item.kind !== 'mail' ||
      item.threadId !== latest.threadId ||
      item.date !== latest.date ||
      item.sentByMe ||
      !original ||
      original.headers.sender.toLowerCase() !== singleSender(latest.from)?.toLowerCase()
    )
      throw stale()
    const action = planMail(
      {
        compose: { channel: w.channel, text: 'Draft a reply to this email.', intent: 'email', sourceId: item.id },
      },
      { body },
      kit.list(),
      [item],
    )
    if (action.type !== 'send_email' || action.reply?.sourceId !== ref.id || action.connectorId !== w.connector)
      throw stale()
    const review = prepare(s, kit, w.channel, undefined, action)
    return s.patch('messages', id, {
      text: 'I’ve prepared a Gmail reply for your review. [1] Nothing was sent.',
      watchDraft: undefined,
      approval: review.id,
    })
  })
}
