import type { ReviewAction } from '../../shared/app.ts'
import type { Connector, GmailReply } from '../../shared/connectors.ts'

export type MailDraft = {
  type: 'send_email'
  connectorId: string
  to: string
  cc: string
  subject: string
  body: string
  reply?: GmailReply
  replyBlocked?: string
}

export function replyWarning(draft: MailDraft, connectors: Connector[]) {
  if (draft.replyBlocked) return draft.replyBlocked
  if (!draft.reply) return
  const account = connectors.find((c) => c.id === draft.connectorId)
  if (
    account?.kind !== 'google' ||
    account.name !== draft.reply.account ||
    !account.actions.includes('send_email') ||
    !account.sources.includes('mail') ||
    !account.google?.services.includes('gmail') ||
    !account.google.sendMail
  )
    return 'The original Gmail account is unavailable. Save a local copy or start a new reply from the latest message.'
}

export function addresses(value: string, label: string) {
  const emails = [
    ...new Set(
      value
        .split(/[;,\n]/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ]
  if (
    emails.some(
      (s) =>
        !/^([^@\s<>]+)@([^@\s<>]+)\.([^@\s<>]+)$/.test(s) || s.length > 254 || /[\p{Cc}\p{Bidi_Control}]/u.test(s),
    )
  )
    throw new Error('Enter plain email addresses separated by commas in ' + label + '.')
  if (emails.length > 32) throw new Error('Use at most 32 addresses in ' + label + '.')
  return emails
}

export function mailFields(draft: MailDraft) {
  const to = addresses(draft.to, 'To'),
    cc = addresses(draft.cc, 'Cc')
  const subject = draft.subject.trim()
  if (/[\p{Cc}\p{Bidi_Control}]/u.test(subject)) throw new Error('Enter the subject on a single line.')
  if (!draft.body.trim()) throw new Error('Write a message before saving the draft.')
  return { to, cc: cc.length ? cc : undefined, subject, body: draft.body }
}

function base64(text: string) {
  const data = new TextEncoder().encode(text)
  let binary = ''
  for (let i = 0; i < data.length; i += 8192) binary += String.fromCharCode(...data.subarray(i, i + 8192))
  return btoa(binary)
}

/** A local .eml download never touches a connected mailbox. Fold long encoded headers at code point boundaries. */
export function localMessage(draft: MailDraft) {
  const { to, cc, subject, body } = mailFields(draft)
  const words: string[] = []
  let word = ''
  for (const char of subject) {
    if (new TextEncoder().encode(word + char).length > 42) {
      words.push(word)
      word = ''
    }
    word += char
  }
  if (word) words.push(word)
  const headers = [
    'X-Unsent: 1',
    ...(to.length ? ['To: ' + to.join(',\r\n ')] : []),
    ...(cc?.length ? ['Cc: ' + cc.join(',\r\n ')] : []),
    'Subject: ' + words.map((w) => '=?UTF-8?B?' + base64(w) + '?=').join('\r\n '),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
  ]
  return [...headers, '', ...(base64(body.replace(/\r\n?|\n/g, '\r\n')).match(/.{1,76}/g) || []), ''].join('\r\n')
}

export function downloadDraft(action: Extract<ReviewAction, { type: 'send_email' | 'draft_email' }> | MailDraft) {
  const message = localMessage({
    type: 'send_email',
    connectorId: '',
    to: typeof action.to === 'string' ? action.to : action.to.join(', '),
    cc: typeof action.cc === 'string' ? action.cc : action.cc?.join(', ') || '',
    body: action.body,
    subject: action.subject,
  })
  const href = URL.createObjectURL(new Blob([message], { type: 'message/rfc822' }))
  const link = document.createElement('a')
  link.href = href
  link.download =
    (action.subject
      .replace(/[\\/:*?"<>|\p{Cc}\p{Bidi_Control}]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 64) || 'Draft') + '.eml'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(href), 30_000)
}
