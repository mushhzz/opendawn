import { invoiceCustomer, recipientFields } from '../../shared/invoices.ts'
import type { ReminderEmail } from './invoiceData.ts'
import { reportKey, reportRows } from './reportCsv.ts'

const columns = {
  id: ['envelope id'],
  title: ['subject', 'envelope subject'],
  status: ['status', 'envelope status'],
  sender: ['sender name'],
  name: ['recipient name'],
  order: ['routing order'],
  action: ['action', 'recipient status'],
  sent: ['sent on', 'envelope sent date'],
  completed: ['completed on', 'envelope completion date'],
  signed: ['sign date'],
  role: ['recipient type'],
  address: ['recipient email', 'recipient email address'],
  account: ['sender account id'],
  owner: ['sender email'],
  delivery: ['delivery method'],
  declined: ['declined date'],
  voided: ['envelope voided reason'],
}
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const closed = new Set([
  'completed',
  'signed',
  'declined',
  'voided',
  'deleted',
  'expired',
  'timed out',
  'draft',
  'created',
])
const active = new Set(['sent', 'delivered'])
const finished = new Set(['completed', 'signed'])
const plain = (value: string) => invoiceCustomer(value)?.replace(/\s+/g, ' ')
export interface EnvelopeRecipient {
  name: string
  stage: 'Sent' | 'Viewed'
  signer: boolean
  email?: string
  reason?: string
}
export interface EnvelopeReview {
  id: string
  title: string
  sender: string
  sent?: string
  order: number
  recipients: EnvelopeRecipient[]
}
export interface EnvelopeSnapshot {
  items: EnvelopeReview[]
  ignored: number
  issues: { row: number; message: string }[]
  invalid: number
  owner?: string
  account?: string
}

function distinct(values: string[]) {
  return Array.from(new Set(values.map((v) => v.trim()).filter(Boolean)))
}

/** Envelope Recipient Report repeats envelope IDs. Other fields may be blank on parallel recipient rows. */
export function docusignReport(text: string, senderEmail = ''): EnvelopeSnapshot {
  const owner = recipientFields(senderEmail.trim()).recipient?.toLowerCase()
  if (senderEmail.trim() && !owner)
    throw new Error('Use your Docusign sender email or leave it blank for review only.')
  const { rows } = reportRows(
    text,
    columns,
    ['id', 'title', 'status', 'sender', 'name', 'order', 'action', 'sent'],
    'Docusign Envelope Recipient Report',
  )
  const groups = new Map<string, typeof rows>()
  const accounts = distinct(rows.map((row) => row.get('account').toLowerCase()))
  if (accounts.length > 1)
    throw new Error('This file contains several sender accounts. Export one Docusign sender account at a time.')
  const account = accounts[0]
  if (account && !uuid.test(account) && !/^[1-9]\d{0,19}$/.test(account))
    throw new Error('Check the Sender Account ID column.')
  for (const row of rows) {
    const id = row.get('id').trim().toLowerCase()
    if (!uuid.test(id)) throw new Error('Check row ' + row.row + '. Every recipient needs a complete Envelope ID.')
    const group = groups.get(id) ?? []
    group.push(row)
    groups.set(id, group)
  }
  const snapshot: EnvelopeSnapshot = { items: [], ignored: 0, issues: [], invalid: 0, owner, account }
  for (const [id, group] of groups) {
    const skip = (message: string) => {
      snapshot.invalid++
      if (snapshot.issues.length < 10) snapshot.issues.push({ row: group[0].row, message })
    }
    if (group.some((row) => !row.valid)) {
      skip('Mismatched columns. Check every recipient for this envelope.')
      continue
    }
    const statuses = distinct(group.map((row) => reportKey(row.get('status'))))
    if (statuses.length === 1 && closed.has(statuses[0])) {
      snapshot.ignored++
      continue
    }
    if (
      statuses.length !== 1 ||
      !active.has(statuses[0]) ||
      group.some((row) => row.get('completed').trim() || row.get('declined').trim() || row.get('voided').trim())
    ) {
      skip('The envelope status is missing, conflicting or no longer active.')
      continue
    }
    const titles = distinct(group.map((row) => row.get('title')))
    const senders = distinct(group.map((row) => row.get('sender')))
    const emails = distinct(group.map((row) => row.get('owner').toLowerCase()))
    const sent = distinct(group.map((row) => row.get('sent')))
    const title = plain(titles[0] ?? '')
    const sender = plain(senders[0] ?? '')
    if (!title || !sender || titles.length !== 1 || senders.length !== 1 || emails.length > 1 || sent.length > 1) {
      skip('The envelope subject, sender or sent dates are inconsistent.')
      continue
    }
    const entries = group.map((row) => ({
      order: Number(row.get('order').trim()),
      action: reportKey(row.get('action')),
      row,
    }))
    if (
      entries.some(
        ({ row, action }) =>
          !/^[1-9]\d{0,4}$/.test(row.get('order').trim()) ||
          (!finished.has(action) && !active.has(action) && action !== 'created') ||
          (row.get('signed').trim() && !finished.has(action)),
      )
    ) {
      skip('Verify the recipient status and routing order in Docusign.')
      continue
    }
    const pending = entries.filter((e) => active.has(e.action))
    if (!pending.length) {
      snapshot.ignored++
      continue
    }
    const order = pending[0].order
    if (
      pending.some((e) => e.order !== order) ||
      entries.some((e) => e.order < order && !finished.has(e.action)) ||
      entries.some((e) => e.order > order && e.action !== 'created')
    ) {
      skip('Check the active step and the order of completed recipients.')
      continue
    }
    // Only parallel rows may share metadata. Never borrow identity from another routing step.
    const step = entries.filter((e) => e.order === order)
    const identified = step.filter(
      ({ row }) =>
        row.get('title').trim() && row.get('sender').trim() && reportKey(row.get('status')) === statuses[0],
    )
    if (!identified.length) {
      skip('Verify the active step and sender for this envelope.')
      continue
    }
    const verified =
      !!owner &&
      !!account &&
      identified.some(
        ({ row }) =>
          row.get('account').trim().toLowerCase() === account && row.get('owner').trim().toLowerCase() === owner,
      )
    const recipients: EnvelopeRecipient[] = []
    const seen = new Set<string>()
    for (const { row, action } of pending) {
      const email = recipientFields(row.get('address')).recipient
      const name = plain(row.get('name'))
      const key = email?.toLowerCase() ?? name?.toLowerCase()
      if (!name || !key || seen.has(key)) break
      seen.add(key)
      const role = reportKey(row.get('role'))
      if (role && !['signer', 'needs to sign'].includes(role)) continue
      const signer = !!role
      const reason = !signer
        ? 'Add Recipient Type to verify who signs.'
        : !owner
          ? 'Review only. Enter your sender email at import to prepare drafts.'
          : !verified
            ? 'Verify Sender Email and Sender Account ID in this export.'
            : !email || email.toLowerCase() === owner
              ? 'Check Recipient Email in Docusign.'
              : reportKey(row.get('delivery')) !== 'email'
                ? 'Only email delivery supports a follow-up draft.'
                : undefined
      recipients.push({
        name,
        stage: action === 'sent' ? 'Sent' : 'Viewed',
        signer,
        email: reason ? undefined : email,
        reason,
      })
    }
    if (seen.size !== pending.length) {
      skip('One or more pending recipients are missing or duplicated.')
      continue
    }
    if (!recipients.length) {
      snapshot.ignored++
      continue
    }
    // A report timestamp may be localized. Preserve the printed value rather than guessing its zone.
    const date =
      sent[0] && /^[A-Za-z0-9.,:/+\- ]{1,60}$/.test(sent[0]) && /\d{4}/.test(sent[0]) ? sent[0] : undefined
    snapshot.items.push({ id, title, sender, sent: date, order, recipients })
  }
  return snapshot
}

export const agreementSubject = (envelope: EnvelopeReview) =>
  'Following up on Docusign request ending in ' + envelope.id.slice(-8)

/** No signing URL, customer-entered subject, document text, other recipients or full envelope ID. */
export function agreementFollowUp(envelope: EnvelopeReview, recipient: EnvelopeRecipient): ReminderEmail {
  const email = recipientFields(recipient.email).recipient
  if (
    !uuid.test(envelope.id) ||
    !envelope.recipients.includes(recipient) ||
    !recipient.signer ||
    recipient.reason ||
    !email
  )
    throw new Error('Check the sender and the active signer in Docusign.')
  const ref = envelope.id.slice(-8)
  return {
    type: 'draft_email',
    to: [email],
    subject: agreementSubject(envelope),
    body: [
      'Hello,',
      'Could you check the original Docusign request with an envelope ID ending in ' +
        ref +
        ' and let me know if you have any questions?',
      'If you’ve already completed it, please disregard this note.',
      'Thank you.',
    ].join('\n\n'),
  }
}
