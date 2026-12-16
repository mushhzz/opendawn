import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Check, Copy, FileCsv, LockSimple, Receipt, Signature, UploadSimple } from '@phosphor-icons/react'
import {
  currencyUnit,
  invoiceMoney,
  recipientFields,
  type Invoice,
  type InvoiceBatch,
} from '../../shared/invoices.ts'
import { copyText, Empty, FilterBox, IconButton, Segments } from '../ui.tsx'
import { useApp } from '../workspace.tsx'
import { displayFileName, readReport } from './reportCsv.ts'
import { agreementFollowUp, agreementSubject, docusignReport, type EnvelopeSnapshot } from './docusignReport.ts'
import { confirmInvoice, quickBooksInvoices, type DateOrder } from './quickBooks.ts'
import { dueLabel, type ReminderEmail } from './invoiceData.ts'

export type ReportType = 'quickbooks' | 'docusign'
export type InvoiceSnapshot = { title: string; batch: InvoiceBatch }
export type AgreementSnapshot = { title: string; envelopes: EnvelopeSnapshot }
export type ReportSnapshot = InvoiceSnapshot | AgreementSnapshot
export type Preview = { id: string; draft: ReminderEmail }

// Fictional, local demonstrations. Never read live accounts or save a sample automatically.
const sampleBooks = [
  'Open Invoices',
  'Example studio',
  'Date,Transaction Type,Num,Terms,Due Date,Open Balance',
  'Bluebell Books,,,,,',
  '01/02/2021,Invoice,Q-108,Net 30,02/01/2021,"1,350.20"',
  'Total for Bluebell Books,,,,,"$1,350.20"',
  'Fern Studio,,,,,',
  '03/02/2021,Invoice,Q-113,Net 30,04/01/2021,215.00',
  'Total for Fern Studio,,,,,$215.00',
].join('\r\n')
const sampleEnvelopes = [
  'Envelope ID,Subject,Status,Sender Name,Recipient Name,Routing Order,Action,Sent On,Recipient Type',
  '4503ba4b-8452-4b98-a4ea-3fe8a32c0971,Studio lease,Sent,Alex,Jamie,1,Delivered,10/15/2026 9:12 AM,Signer',
  '4503ba4b-8452-4b98-a4ea-3fe8a32c0971,,,,Morgan,1,Sent,,Signer',
  '4503ba4b-8452-4b98-a4ea-3fe8a32c0971,Studio lease,Sent,Alex,Riley,2,Created,10/15/2026 9:12 AM,Signer',
  'e26c36cc-c66b-4984-8ce8-fb70153bdb95,Catering terms,Sent,Alex,Casey,1,Sent,11/02/2026 1:32 PM,',
].join('\r\n')

export function ReportImport({ report, load }: { report: ReportType; load: (value: ReportSnapshot) => void }) {
  const {
    data: { settings },
  } = useApp()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [currency, setCurrency] = useState('')
  const [order, setOrder] = useState<DateOrder>('iso')
  const [owner, setOwner] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const inflight = useRef<AbortController | null>(null)
  useEffect(() => () => inflight.current?.abort(), [])
  const books = report === 'quickbooks'
  const valid = books ? !!currencyUnit(currency) : !owner.trim() || !!recipientFields(owner).recipient
  function example() {
    if (books) {
      const batch = quickBooksInvoices(sampleBooks, { order: 'mdy', currency: 'USD' }, settings.timezone)
      load({ title: 'Example · QuickBooks Online', batch: { ...batch, source: 'sample' } })
    } else load({ title: 'Example · Docusign', envelopes: docusignReport(sampleEnvelopes) })
  }
  async function read(file: File) {
    if (inflight.current || !valid) return
    const controller = new AbortController()
    inflight.current = controller
    setBusy(true)
    setError('')
    try {
      const text = await readReport(file)
      if (controller.signal.aborted) return
      const name = displayFileName(file)
      load(
        books
          ? {
              title: 'QuickBooks Online · ' + name,
              batch: quickBooksInvoices(text, { order, currency }, settings.timezone),
            }
          : { title: 'Docusign · ' + name, envelopes: docusignReport(text, owner) },
      )
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(cause instanceof Error ? cause.message : 'Couldn’t read this report.')
    } finally {
      inflight.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  return (
    <div className="di-choose">
      <div className="di-welcome">
        <span>{books ? <Receipt size={30} weight="duotone" /> : <Signature size={30} weight="duotone" />}</span>
        <h3>{books ? 'Review open invoices' : 'Who still needs to sign?'}</h3>
        <p>
          {books
            ? 'Check balances from a QuickBooks Online report and prepare individual reminders.'
            : 'Review current recipients from a Docusign report and prepare a private follow-up.'}
        </p>
      </div>
      {books ? (
        <div className="di-fields">
          <label className="field">
            Report currency
            <input
              autoCapitalize="characters"
              autoComplete="off"
              disabled={busy}
              maxLength={3}
              placeholder="AUD or USD"
              value={currency}
              onChange={(e) => setCurrency(e.target.value.trim().toUpperCase())}
            />
          </label>
          <label className="field">
            Report dates
            <select disabled={busy} value={order} onChange={(e) => setOrder(e.target.value as DateOrder)}>
              <option value="iso">YYYY-MM-DD</option>
              <option value="mdy">MM/DD/YYYY</option>
              <option value="dmy">DD/MM/YYYY</option>
            </select>
          </label>
        </div>
      ) : (
        <label className="field">
          Your Docusign sender email (optional)
          <input
            type="email"
            autoCapitalize="none"
            spellCheck={false}
            disabled={busy}
            placeholder="Leave blank for review only"
            autoComplete="off"
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
          />
        </label>
      )}
      <section className="di-csv">
        <FileCsv size={28} weight="duotone" aria-hidden />
        <div>
          <h4>{books ? 'Open Invoices' : 'Envelope Recipient Report'}</h4>
          <p>One UTF-8 CSV, up to 500 rows and 1 MiB.</p>
        </div>
        <input
          hidden
          type="file"
          accept=".csv,text/csv"
          aria-label={books ? 'QuickBooks report CSV' : 'Docusign report CSV'}
          ref={input}
          onChange={(e) => {
            const file = e.currentTarget.files?.[0]
            e.currentTarget.value = ''
            if (file) void read(file)
          }}
        />
        <button className="btn primary" disabled={busy || !valid} onClick={() => input.current?.click()}>
          <UploadSimple />
          {busy ? 'Reading…' : 'Choose report'}
        </button>
      </section>
      {error ? (
        <p role="alert" className="di-error">
          {error}
        </p>
      ) : (
        !valid && (
          <p className="di-report-hint">
            {books
              ? 'Enter the three-letter currency of this report.'
              : 'Enter a valid email or clear the field to review only.'}
          </p>
        )
      )}
      <div className="di-examples">
        <button disabled={busy} onClick={example}>
          Try example report
        </button>
      </div>
      <details className="di-help">
        <summary>How to export from {books ? 'QuickBooks Online' : 'Docusign'}</summary>
        {books ? (
          <>
            <p>
              In Reports, run Open Invoices for one company and currency. Choose Export/Print and export as CSV.
              Use Transaction Type, Num, Due Date and Open Balance, with customer groups or a Customer column.
            </p>
            <p>
              Use decimal points. Include customer emails if available. You can enter missing addresses during
              review.
            </p>
          </>
        ) : (
          <>
            <p>
              In Reports, run the Envelope Recipient Report for one sender account and include all routing steps.
              Download the report and choose the extracted CSV.
            </p>
            <p>
              Add Recipient Type to identify signers. To prepare a follow-up, include Sender Email, Sender Account
              ID, Recipient Email and Delivery Method. Use your own sender address above.
            </p>
          </>
        )}
      </details>
      <p className="di-privacy">
        <LockSimple size={15} />
        The file stays in this window. Closing it clears the report. Only drafts you save are kept in chat.
      </p>
    </div>
  )
}

export function CheckInvoice({
  item,
  confirm,
  cancel,
}: {
  item: Invoice
  confirm: (value: Invoice) => void
  cancel: () => void
}) {
  const [address, setAddress] = useState(item.recipient ?? '')
  const [manual, setManual] = useState(false)
  const valid = !!recipientFields(address).recipient
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (manual && valid) confirm(confirmInvoice(item, address, manual))
  }
  return (
    <form onSubmit={submit} className="di-review di-check" autoComplete="off">
      <article>
        <p>
          Invoice <strong>{item.id}</strong>
        </p>
        <h3>
          {item.customer} · {invoiceMoney(item)}
        </h3>
        <p>
          {item.due ? 'Due ' + dueLabel(item.due) : 'No due date'}. Check for credits, payments and any automatic
          collection in QuickBooks before preparing a reminder.
        </p>
        <label className="field">
          Billing email
          <input
            type="email"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            readOnly={!!item.recipient}
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder="billing@example.com"
            maxLength={254}
          />
        </label>
        <label className="di-confirm">
          <input type="checkbox" checked={manual} onChange={(e) => setManual(e.target.checked)} />I checked the
          address and balance. This invoice is collected manually.
        </label>
        <footer>
          <button type="button" className="btn" onClick={cancel}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!manual || !valid}>
            Confirm details
          </button>
        </footer>
      </article>
    </form>
  )
}

export function agreementRecipients(data: EnvelopeSnapshot) {
  return data.items.flatMap((item) =>
    item.recipients.flatMap((recipient, index) =>
      recipient.email
        ? [
            {
              id: item.id + ':' + index,
              to: [recipient.email],
              subject: agreementSubject(item),
            },
          ]
        : [],
    ),
  )
}

export function Agreements({
  snapshot,
  done,
  preview,
}: {
  snapshot: AgreementSnapshot
  done: Set<string>
  preview: (rows: Preview[]) => void
}) {
  const { notice } = useApp()
  const { envelopes: data, title } = snapshot
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'signers'>('all')
  const search = query.trim().toLowerCase()
  const matches = (value: string) => value.toLowerCase().includes(search)
  const envelopes = data.items.flatMap((item) => {
    const whole = [item.title, item.sender, item.id].some(matches)
    const recipients = item.recipients.flatMap((person, index) => {
      if (filter === 'signers' && !person.signer) return []
      if (!whole && !matches(person.name) && !matches(person.email ?? '')) return []
      return [{ person, id: item.id + ':' + index }]
    })
    return recipients.length ? [{ item, recipients }] : []
  })
  return (
    <>
      <div className="di-info">
        <div className="di-source">
          <FileCsv size={22} />
          <div>
            <strong>{title}</strong>
            <p>
              {data.account ? 'Sender account ' + data.account : 'Export snapshot'} · {data.ignored} closed or
              inactive · {data.owner ? 'Sender check · ' + data.owner : 'Review only'}
            </p>
          </div>
        </div>
        {!!data.invalid && (
          <details className="di-help">
            <summary>
              {data.invalid} {data.invalid === 1 ? 'envelope needs' : 'envelopes need'} review in Docusign
            </summary>
            {data.issues.map((issue) => (
              <p key={issue.row}>
                Row {issue.row} · {issue.message}
              </p>
            ))}
          </details>
        )}
      </div>
      <div className="di-tools">
        <Segments<'all' | 'signers'>
          label="Envelope filter"
          value={filter}
          choices={[
            { value: 'all', label: 'All open (' + data.items.length + ')' },
            { value: 'signers', label: 'Awaiting signature' },
          ]}
          onChange={setFilter}
        />
        <FilterBox placeholder="Find agreement or recipient" value={query} onChange={setQuery} />
      </div>
      <div className="di-records di-envelopes">
        {!envelopes.length && (
          <Empty
            icon={Signature}
            title={data.items.length ? 'No matching envelopes' : 'No open recipient requests'}
          >
            {data.invalid
              ? 'Check the report warnings before relying on these results.'
              : 'Check the export period, recipient roles and filters.'}
          </Empty>
        )}
        {envelopes.map(({ item, recipients }) => (
          <article key={item.id}>
            <header>
              <div>
                <h3>{item.title}</h3>
                <p>
                  {item.sender} · Step {item.order}
                  {item.sent ? ' · Sent ' + item.sent : ''}
                </p>
              </div>
              <IconButton
                icon={Copy}
                size={16}
                label={'Copy envelope ID for ' + item.title}
                onClick={() => copyText(item.id, notice)}
              />
            </header>
            <small className="selectable">{item.id}</small>
            {recipients.map(({ person, id }) => (
              <div key={id} className="di-recipient">
                <div>
                  <strong>{person.name}</strong>{' '}
                  <span className="di-badge">
                    {person.signer ? 'Signer' : 'Check role'} · {person.stage}
                  </span>
                  {done.has(id) ? (
                    <small className="di-saved">
                      <Check size={13} />
                      Draft already in chat
                    </small>
                  ) : (
                    <p>{person.reason || person.email}</p>
                  )}
                </div>
                {person.email && !done.has(id) && (
                  <button
                    className="btn border"
                    onClick={() => preview([{ id, draft: agreementFollowUp(item, person) }])}
                  >
                    Review follow-up
                  </button>
                )}
              </div>
            ))}
          </article>
        ))}
      </div>
      <footer className="di-actions">
        <p>
          Only the current routing step is shown. Check the latest status in Docusign before following up. No
          documents or signing links are imported.
        </p>
      </footer>
    </>
  )
}
