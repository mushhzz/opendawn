import { z } from 'zod'
import type { Approval, ReviewAction } from '../shared/app.ts'
import type { Connector, SourceItem } from '../shared/connectors.ts'
import type { Connectors } from './connectors/index.ts'
import { singleSender } from './connectors/mail.ts'
import {
  bindReply,
  canReply,
  disconnectedReply,
  gmailOriginal,
  issuedReply,
  unavailableReply,
} from './connectors/gmail-reply.ts'
import { emailRouting } from './recipients.ts'
import { AppError, type Job, type Store } from './store.ts'

export const email = z.string().trim().email().max(254)

type LocalMail = Extract<ReviewAction, { type: 'draft_email' }>
type SendMail = Extract<ReviewAction, { type: 'send_email' }>

export function draftReview(action: LocalMail) {
  return {
    action,
    title: action.replyBlocked ? 'Local reply draft' : 'Email draft',
    preview: [
      'To: ' + action.to.join(', '),
      ...(action.cc?.length ? ['Cc: ' + action.cc.join(', ')] : []),
      'Subject: ' + action.subject,
      '',
      action.body,
    ].join('\n'),
  }
}

export function localReply(action: LocalMail | SendMail, replyBlocked: string): LocalMail {
  const { to, cc, subject, body } = action
  return { type: 'draft_email', to, ...(cc?.length && { cc }), subject, body, replyBlocked }
}

const lockedReply = () =>
  new AppError(
    'Only the message body can change on a Gmail reply. Start a fresh review to change the destination.',
    409,
  )

export function reviewMail(
  kit: Connectors,
  action: LocalMail | SendMail,
  raw: ReviewAction,
  prior?: ReviewAction,
) {
  if ((prior?.type === 'send_email' && prior.reply) || (prior?.type === 'draft_email' && prior.replyBlocked)) {
    if (
      action.subject !== prior.subject ||
      JSON.stringify(action.to) !== JSON.stringify(prior.to) ||
      JSON.stringify(action.cc || []) !== JSON.stringify(prior.cc || [])
    )
      throw lockedReply()
    if (prior.type === 'draft_email') {
      if (action.type !== 'draft_email') throw lockedReply()
      return localReply(action, prior.replyBlocked!)
    }
    const reply = prior.reply!
    const account = kit.list().find((c) => c.id === prior.connectorId)
    if (!canReply(account, reply.account)) return localReply(action, disconnectedReply)
    if (
      action.type !== 'send_email' ||
      action.connectorId !== prior.connectorId ||
      (action.reply && JSON.stringify(action.reply) !== JSON.stringify(reply))
    )
      throw lockedReply()
    return { ...action, reply }
  }
  if (action.type === 'send_email' && action.reply) {
    if (prior || raw.type !== 'send_email' || !raw.reply || !issuedReply(raw))
      throw new AppError('Start a reply from the original Gmail message.', 409)
    return { ...action, reply: raw.reply }
  }
  if (!prior && action.type === 'draft_email' && raw.type === 'draft_email' && raw.replyBlocked)
    return localReply(action, raw.replyBlocked)
  return action
}

/** Only the explicit server-side evidence review can advance to a newer Gmail message.
 * Preserve the provider's new subject verbatim, allowing one conventional reply prefix. */
export function rebindReply(previous: Approval | undefined, raw: ReviewAction, action: ReviewAction): SendMail {
  const prior = previous?.action
  const subject = (value: string) => value.replace(/^re:[ \t]*/i, '')
  if (
    !previous?.evidenceChange ||
    prior?.type !== 'send_email' ||
    !prior.reply ||
    raw.type !== 'send_email' ||
    !raw.reply ||
    !issuedReply(raw) ||
    action.type !== 'send_email' ||
    action.connectorId !== prior.connectorId ||
    raw.reply.threadId !== prior.reply.threadId ||
    raw.reply.account !== prior.reply.account ||
    raw.reply.sourceId === prior.reply.sourceId ||
    !(Date.parse(raw.reply.receivedAt) > Date.parse(prior.reply.receivedAt)) ||
    subject(action.subject) !== subject(prior.subject) ||
    JSON.stringify(action.to) !== JSON.stringify(prior.to) ||
    prior.cc?.length ||
    action.cc?.length
  )
    throw new AppError(
      'Review a newer message from the same Gmail sender and conversation, or start a fresh reply.',
      409,
    )
  return { ...action, reply: raw.reply }
}

// A pending review created before Gmail threading was available must never silently
// turn into a new conversation. Prefer the actual drafting request over a later task edit.
export function legacyReply(store: Store, a: Approval) {
  if (!a.task || a.action.type !== 'send_email' || a.action.reply) return false
  const card = store.db
    .prepare(
      "SELECT id, json_array_length(value,'$.sources') AS refs FROM items WHERE kind='messages' AND json_extract(value,'$.approval')=? LIMIT 1",
    )
    .get(a.id)
  const request = card && store.jobForMessage(String(card.id))?.compose
  const task = store.need('tasks', a.task)
  if (!request?.sourceId && !task.sourceId && !card?.refs) return false
  const text = request?.text || task.prompt
  return emailRouting(text).reply || responseRequest(text)
}

function responseRequest(text: string) {
  const heading = text.split(/["“\n]|\b(?:body|subject|say|saying|about|asking|mention)\b/i, 1)[0]
  return /\b(?:answer (?:this|the|that)|response to|(?:draft|prepare|write) (?:an? )?response|replying|responding|(?:write|email|get) back to)\b/i.test(
    heading,
  )
}

export function planMail(
  j: Pick<Job, 'compose'>,
  result: { body?: string; subject?: string },
  list: Connector[],
  items: SourceItem[],
): LocalMail | SendMail {
  const text = j.compose.text
  const messages = items.filter((s) => s.kind === 'mail')
  const source = j.compose.sourceId
    ? messages.find((s) => s.id === j.compose.sourceId)
    : messages.length === 1
      ? messages[0]
      : undefined
  const origin = source && gmailOriginal(source)
  const { recipients, senders, reply } = emailRouting(text, origin ? undefined : source?.from)
  const requestedSubject = text.match(/\bsubject\s*(?:is |: ?|of )?[“"]([^”"]+)[”"]/i)?.[1]
  const body =
    text.match(/\b(?:body|message|saying|says|say)\s*(?:is |: ?|of )?[“"]([^”"]+)[”"]/i)?.[1] || result.body
  if (!body) throw new AppError('No email was generated. Try adding more details.')
  const responds = reply || responseRequest(text)
  const gmail = (item: SourceItem) =>
    gmailOriginal(item) !== undefined ||
    list.some(
      (c) =>
        c.id === item.connectorId &&
        c.kind === 'google' &&
        (c.google?.services.includes('gmail') || item.threadId),
    )
  const gmailReply = source
    ? gmail(source)
    : messages.some(gmail) || (!!j.compose.sourceId && list.some((c) => c.google?.services.includes('gmail')))
  if (responds && gmailReply) {
    const sender = origin?.headers.sender ?? (origin === undefined ? singleSender(source?.from) : undefined)
    const subject = origin?.headers.subject || (source?.title === '(no subject)' ? '' : source?.title || '')
    const to = sender && email.safeParse(sender).success ? [sender] : []
    const blocked = (replyBlocked: string): LocalMail => ({
      type: 'draft_email',
      replyBlocked,
      to,
      subject,
      body,
    })
    if (!source || !origin || !sender || !to.length)
      return blocked('Gmail could not verify one original sender and the reply headers. ' + unavailableReply)
    const account = list.find((c) => c.id === source.connectorId)
    if (!canReply(account, origin.account)) return blocked(disconnectedReply)
    if (
      (senders.size && (senders.size !== 1 || !senders.has(origin.account.toLowerCase()))) ||
      (recipients.to.length &&
        (recipients.to.length !== 1 || recipients.to[0].toLowerCase() !== sender.toLowerCase())) ||
      recipients.cc?.length ||
      /\breply[ -]all\b/i.test(text) ||
      (requestedSubject && requestedSubject !== subject)
    )
      return blocked('A Gmail reply keeps the original account, sender and subject. This draft stays local.')
    return { type: 'send_email', connectorId: source.connectorId, to, subject, body, reply: bindReply(source) }
  }
  // A local or non-Gmail source must not select a different sender.
  const candidates = list.filter(
    (c) =>
      c.kind === 'google' &&
      c.actions.includes('send_email') &&
      (source ? c.id === source.connectorId : !responds && !messages.length && !j.compose.sourceId) &&
      (!senders.size || (senders.size === 1 && senders.has(c.name.toLowerCase()))),
  )
  const provider = candidates.length === 1 ? candidates[0] : undefined
  const subject = requestedSubject || result.subject || source?.title || ''
  return provider && recipients.to.length && subject
    ? { type: 'send_email', connectorId: provider.id, ...recipients, subject, body }
    : { type: 'draft_email', ...recipients, subject, body }
}
