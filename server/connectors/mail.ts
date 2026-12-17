import PostalMime, { addressParser, decodeWords, type Address, type Header } from 'postal-mime'
import type { ConnectorAction, SourceItem } from '../../shared/connectors.ts'
import type { DisplayMail } from './mail-view.ts'
import { check, clip, compact, plain, singleLine, snippet } from './common.ts'

function address(value: Address): string {
  if (value.group) return clip(value.group.slice(0, 32).map(address).join(', '), 500)
  return clip(compact(value.name ? value.name + ' <' + value.address + '>' : value.address), 500)
}

export async function parseMessage(
  data: Buffer,
  fallback: string,
  { readHeaders, display }: { readHeaders?: (headers: Header[]) => void; display?: DisplayMail } = {},
): Promise<Pick<SourceItem, 'title' | 'body' | 'snippet' | 'date' | 'from' | 'to'>> {
  const mail = await PostalMime.parse(data, {
    maxNestingDepth: 24,
    maxHeadersSize: 128 * 1024,
    maxPartCount: 256,
    maxRfc822NestingDepth: 3,
    maxForwardedAddresses: 128,
  })
  readHeaders?.(mail.headers)
  if (mail.html) display?.(mail.html, mail.attachments)
  const body = (mail.text || plain(mail.html || '')).replace(/\r\n?/g, '\n').trim()
  const date = Date.parse(mail.date || '')
  return {
    title: clip(compact(mail.subject || ''), 512) || '(no subject)',
    body: clip(body, 128 * 1024),
    snippet: snippet(body),
    date: Number.isFinite(date) ? new Date(date).toISOString() : fallback,
    from: mail.from ? address(mail.from) : undefined,
    to: mail.to?.slice(0, 32).map(address),
  }
}

export function validMailbox(value: unknown): string {
  check(
    typeof value === 'string' && value.length <= 254 && !/[\r\n]/.test(value),
    'Use plain email addresses, one address per recipient.',
  )
  const email = value.trim()
  const [local, domain, extra] = email.split('@')
  check(
    local &&
      local.length <= 64 &&
      !local.startsWith('.') &&
      !local.endsWith('.') &&
      !local.includes('..') &&
      /^[a-zA-Z0-9.!#$%&'*+/=?^_\x60{|}~-]+$/.test(local) &&
      extra === undefined &&
      domain &&
      domain.includes('.') &&
      domain.split('.').every((part) => /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(part)),
    'Use plain email addresses, one address per recipient.',
  )
  return email
}

/** RFC 2047 folds at Unicode code point boundaries and never emits raw subject input as a header. */
function subjectHeader(subject: string): string {
  const words: string[] = []
  let word = ''
  for (const char of subject) {
    if (Buffer.byteLength(word + char) > 42) {
      words.push(word)
      word = ''
    }
    word += char
  }
  words.push(word)
  return words.map((part) => '=?UTF-8?B?' + Buffer.from(part).toString('base64') + '?=').join('\r\n ')
}

const badHeader = 'Gmail could not verify the original message headers.'

// Accept only complete RFC 5322 dot-atom IDs. Never interpolate an arbitrary header value
// or synthesize a Message-ID from a Gmail message key.
function messageId(value: string) {
  const [left, right, extra] = value.slice(1, -1).split('@')
  const dotAtom = (s: string) =>
    s && s.split('.').every((atom) => /^[a-zA-Z0-9!#$%&'*+/=?^_\x60{|}~-]+$/.test(atom))
  check(
    value.length <= 980 &&
      value.startsWith('<') &&
      value.endsWith('>') &&
      extra === undefined &&
      dotAtom(left) &&
      dotAtom(right),
    badHeader,
    'denied',
  )
  return value
}

export function singleSender(value: string | undefined) {
  if (!value) return
  const addresses = addressParser(value)
  if (addresses.length === 1 && !addresses[0].group) return addresses[0].address
}

export function replyHeaders(headers: Pick<Header, 'key' | 'value'>[]) {
  const header = (key: string) => {
    const found = headers.filter((h) => h.key === key)
    check(found.length <= 1, badHeader, 'denied')
    return found[0]?.value.trim()
  }
  const sender = validMailbox(singleSender(header('from')))
  const replyTo = header('reply-to')
  check(
    replyTo === undefined || singleSender(replyTo)?.toLowerCase() === sender.toLowerCase(),
    badHeader,
    'denied',
  )
  const subject = singleLine(decodeWords(header('subject') || ''), 512, 'subject')
  const parent = messageId(header('message-id') || '')
  const references = header('references')
  const prior = header('in-reply-to')
  // RFC 5322 §3.6.4. A single In-Reply-To can start the chain if References is absent.
  const chain = references === undefined ? (prior === undefined ? [] : [prior]) : references.split(/[ \t]+/)
  check(chain.length <= 200 && !chain.includes(parent), badHeader, 'denied')
  return { sender, subject, parent, references: [...chain.map(messageId), parent] }
}

export function encodeMessage(
  from: string,
  action: Extract<ConnectorAction, { type: 'send_email' }>,
  original?: ReturnType<typeof replyHeaders>,
): string {
  check(!!action.reply === !!original, badHeader, 'denied')
  if (original) {
    check(
      action.reply?.account === from &&
        action.to.length === 1 &&
        action.to[0] === original.sender &&
        !action.cc?.length &&
        action.subject === original.subject &&
        original.references.at(-1) === original.parent,
      badHeader,
      'denied',
    )
  }
  const encoded = Buffer.from(action.body.replace(/\r\n?|\n/g, '\r\n'), 'utf8').toString('base64')
  const headers = [
    'From: ' + validMailbox(from),
    'To: ' + action.to.map(validMailbox).join(',\r\n '),
    ...(action.cc?.length ? ['Cc: ' + action.cc.map(validMailbox).join(',\r\n ')] : []),
    'Subject: ' + subjectHeader(action.subject),
    ...(original
      ? [
          'In-Reply-To: ' + messageId(original.parent),
          'References: ' + original.references.map(messageId).join('\r\n '),
        ]
      : []),
    'Date: ' + new Date().toUTCString(),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
  ]
  return Buffer.from([...headers, '', ...(encoded.match(/.{1,76}/g) || []), ''].join('\r\n')).toString('base64url')
}
