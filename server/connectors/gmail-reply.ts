import { createHash } from 'node:crypto'
import type { Connector, ConnectorAction, GmailReply, SourceItem } from '../../shared/connectors.ts'
import { check, ConnectorError } from './common.ts'
import { parseMessage, replyHeaders } from './mail.ts'
import type { DisplayMail } from './mail-view.ts'

export const unavailableReply =
  'Open the latest message in Gmail and request a fresh reply. This draft stays local.'
export const changedReply =
  'The original Gmail message or conversation changed. Nothing was sent. ' + unavailableReply
export const disconnectedReply =
  'The original Gmail account needs read and send access. Nothing was sent. ' + unavailableReply

/** Only raised while no send request has been issued. Never use it for an uncertain POST. */
export class GmailReplyBlocked extends ConnectorError {}

export function canReply(connector: Connector | undefined, account: string) {
  return !!(
    connector?.kind === 'google' &&
    connector.name === account &&
    connector.sources.includes('mail') &&
    connector.actions.includes('send_email') &&
    connector.google?.services.includes('gmail') &&
    connector.google.sendMail === true
  )
}

// Enumerable symbols survive Connectors.detail's object spread, but never cross JSON, model
// or workspace boundaries. A snippet, local .eml or caller-supplied header cannot grant a reply.
const original = Symbol('Gmail original')
type Original = {
  key: string
  account: string
  connectorId: string
  threadId: string
  receivedAt: string
  revision: string
  headers: ReturnType<typeof replyHeaders>
}
type GmailItem = SourceItem & { [original]?: Original | null }

export async function gmailDetail(
  item: SourceItem,
  raw: Buffer,
  eligible: boolean,
  display?: DisplayMail,
): Promise<GmailItem> {
  let origin: Original | null = null
  const mail = await parseMessage(raw, item.date, {
    display,
    readHeaders(headers) {
      if (!eligible || !item.threadId || item.sentByMe) return
      try {
        const parsed = replyHeaders(headers)
        if (parsed.sender.toLowerCase() === item.source.toLowerCase()) return
        origin = {
          key: item.id,
          account: item.source,
          connectorId: item.connectorId,
          threadId: item.threadId,
          receivedAt: item.date,
          revision: createHash('sha256').update(raw).digest('base64url'),
          headers: parsed,
        }
      } catch {
        // Safe to read and write a local draft, even when an RFC header is absent or ambiguous.
      }
    },
  })
  return { ...item, ...mail, date: item.date, [original]: origin }
}

export function gmailOriginal(item: GmailItem) {
  return item[original]
}

// Pair the short-lived server object with the provider key, before Connectors replaces it
// with a signed source ID. A cloned JSON object can never acquire this authority.
const issued = new WeakMap<GmailReply, Original>()

export function bindReply(item: GmailItem): GmailReply {
  const origin = gmailOriginal(item)
  check(
    origin &&
      origin.connectorId === item.connectorId &&
      origin.account === item.source &&
      origin.threadId === item.threadId &&
      origin.receivedAt === item.date,
    changedReply,
    'denied',
  )
  const { account, threadId, receivedAt, revision } = origin
  const binding = Object.freeze({ sourceId: item.id, account, threadId, receivedAt, revision })
  issued.set(binding, origin)
  return binding
}

export function issuedReply(action: Extract<ConnectorAction, { type: 'send_email' }>, key?: string) {
  const source = action.reply && issued.get(action.reply)
  return (
    !!source &&
    (key === undefined || key === source.key) &&
    action.connectorId === source.connectorId &&
    action.subject === source.headers.subject &&
    action.to.length === 1 &&
    action.to[0] === source.headers.sender &&
    !action.cc?.length
  )
}
