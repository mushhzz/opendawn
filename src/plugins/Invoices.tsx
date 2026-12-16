import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CloudArrowDown,
  DownloadSimple,
  EnvelopeSimple,
  FileCsv,
  LockSimple,
  Receipt,
  UploadSimple,
  X,
} from '@phosphor-icons/react'
import { mainId, type Approval } from '../../shared/app.ts'
import {
  draftLimit,
  invoiceDate,
  invoiceMoney,
  invoiceState,
  stripeRowLimit,
  type Invoice,
  type InvoiceAccess,
  type InvoiceBatch,
} from '../../shared/invoices.ts'
import { cx, Empty, FilterBox, IconButton, Modal, Segments } from '../ui.tsx'
import { request, useApp } from '../workspace.tsx'
import {
  canDraft,
  dueLabel,
  headings,
  parseInvoices,
  readInvoiceFile,
  reminderDraft,
  sampleInvoices,
} from './invoiceData.ts'
import './invoices.css'

import {
  ReportImport,
  CheckInvoice,
  Agreements,
  agreementRecipients,
  type InvoiceSnapshot,
  type Preview,
  type ReportType,
  type ReportSnapshot,
} from './ReportImport.tsx'

type HeaderProps = {
  title: string
  previous: string
  back: () => void
  close: () => void
  busy?: boolean
  agreements?: boolean
}
function Header({ title, previous, back, close, busy, agreements }: HeaderProps) {
  return (
    <header className="di-header">
      <IconButton icon={ArrowLeft} label={previous} disabled={busy} onClick={back} size={19} />
      <h2>{title}</h2>
      <IconButton
        icon={X}
        label={agreements ? 'Close agreements' : 'Close invoices'}
        disabled={busy}
        onClick={close}
        size={20}
        tip={false}
      />
    </header>
  )
}
function downloadSample(timeZone: string) {
  const url = URL.createObjectURL(new Blob([sampleInvoices(timeZone)], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.download = 'sample-invoices.csv'
  a.href = url
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

function ChooseSource({
  load,
  quickBooks,
}: {
  load: (snapshot: InvoiceSnapshot) => void
  quickBooks: () => void
}) {
  const {
    data: { settings },
  } = useApp()
  const zone = settings.timezone
  const input = useRef<HTMLInputElement>(null)
  const inflight = useRef<AbortController | null>(null)
  const [mode, setMode] = useState<InvoiceAccess['stripe'] | 'checking' | 'offline'>('checking')
  const [busy, setBusy] = useState<'csv' | 'stripe'>()
  const [error, setError] = useState('')
  const [drag, setDrag] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    request<InvoiceAccess>('/invoices', undefined, 'GET', controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setMode(result.stripe)
      })
      .catch(() => {
        if (!controller.signal.aborted) setMode('offline')
      })
    return () => {
      controller.abort()
      inflight.current?.abort()
    }
  }, [])
  async function read(file?: File) {
    if (inflight.current) return
    const controller = new AbortController()
    inflight.current = controller
    setError('')
    setBusy(file ? 'csv' : 'stripe')
    try {
      const batch = file
        ? await readInvoiceFile(file, zone)
        : await request<InvoiceBatch>('/invoices/stripe', { timeZone: zone }, 'POST', controller.signal)
      if (!controller.signal.aborted)
        load({
          batch,
          title: file
            ? file.name.replace(/[\p{Cc}\p{Bidi_Control}]/gu, '')
            : 'Stripe · ' + (batch.mode === 'live' ? 'Live' : 'Test'),
        })
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Unable to load invoices.')
    } finally {
      inflight.current = null
      if (!controller.signal.aborted) setBusy(undefined)
    }
  }
  const ready = mode === 'test' || mode === 'live'
  return (
    <div className="di-choose">
      <div className="di-welcome">
        <span>
          <Receipt size={30} weight="duotone" />
        </span>
        <h3>Follow up on unpaid invoices</h3>
        <p>Find overdue balances and prepare a separate email for each invoice you choose.</p>
      </div>
      <section
        className={cx('di-csv', drag && 'di-drop')}
        onDragOver={(event) => {
          event.preventDefault()
          setDrag(true)
        }}
        onDragLeave={(event) => {
          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget))
            setDrag(false)
        }}
        onDrop={(event) => {
          event.preventDefault()
          setDrag(false)
          if (busy) return
          const files = event.dataTransfer.files
          if (files.length !== 1) setError('Drop one CSV at a time.')
          else void read(files[0])
        }}
      >
        <FileCsv size={29} weight="duotone" aria-hidden />
        <div>
          <h4>Import a CSV</h4>
          <p>Drop one file here. Up to 500 invoices and 1 MiB.</p>
        </div>
        <input
          hidden
          type="file"
          accept=".csv,text/csv"
          aria-label="Invoice CSV"
          ref={input}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file) void read(file)
          }}
        />
        <button className="btn primary" data-autofocus disabled={!!busy} onClick={() => input.current?.click()}>
          <UploadSimple />
          {busy === 'csv' ? 'Reading…' : 'Choose CSV'}
        </button>
      </section>
      <div className="di-examples">
        <button
          disabled={!!busy}
          onClick={() =>
            load({
              batch: parseInvoices(sampleInvoices(zone), zone, Date.now(), 'sample'),
              title: 'Example invoices',
            })
          }
        >
          Try sample data
        </button>
        <button disabled={!!busy} onClick={() => downloadSample(zone)}>
          <DownloadSimple size={15} />
          Download sample CSV
        </button>
      </div>
      <details className="di-help">
        <summary>CSV format</summary>
        <p>{headings.join(', ')}</p>
        <p>
          Use a comma-separated UTF-8 file. Enter the remaining balance in major units, such as 125.50 for USD. Use
          YYYY-MM-DD or a blank due date. Status can be open, unpaid, overdue or partially paid. Paid and closed
          invoices are skipped.
        </p>
      </details>
      <div className="di-stripe">
        <Receipt size={26} aria-hidden />
        <div>
          <h4>QuickBooks Online</h4>
          <p>Import your Open Invoices report privately.</p>
        </div>
        <button className="btn border" disabled={!!busy} onClick={quickBooks}>
          Import report
        </button>
      </div>
      <div className="di-stripe">
        <CloudArrowDown size={26} aria-hidden />
        <div>
          <h4>Stripe {ready && <span className="di-badge">{mode === 'live' ? 'Live' : 'Test'}</span>}</h4>
          <p>
            {mode === 'checking'
              ? 'Checking local setup…'
              : mode === 'disabled'
                ? 'Stripe is off in local-only mode.'
                : mode === 'offline'
                  ? 'Stripe setup is unavailable. You can still import a CSV.'
                  : ready
                    ? 'Read up to ' + stripeRowLimit + ' open invoices once. No changes to Stripe.'
                    : mode === 'invalid'
                      ? 'Use a restricted key with read access to Invoices.'
                      : 'Connect a read-only key to check open invoices.'}
          </p>
          {(mode === 'invalid' || mode === 'missing') && (
            <details className="di-help">
              <summary>Set up Stripe</summary>
              <p>
                In Stripe, create a restricted key with only Invoices set to Read. Set{' '}
                <code>OPENDAWN_STRIPE_READ_KEY</code> in the local server environment and restart OpenDawn. Keep keys
                out of chat.
              </p>
            </details>
          )}
        </div>
        {ready && (
          <button className="btn border" disabled={!!busy} onClick={() => void read()}>
            {busy === 'stripe' ? 'Checking…' : 'Check Stripe'}
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="di-error">
          {error}
        </p>
      )}
      <p className="di-privacy">
        <LockSimple size={15} />
        CSV files stay in this window. Closing it clears the list. Only drafts you save are kept in chat. Nothing
        is sent automatically.
      </p>
    </div>
  )
}

function InvoiceTable({
  snapshot,
  preview,
  done,
  confirm,
}: {
  confirm: (item: Invoice) => void
  snapshot: InvoiceSnapshot
  preview: (rows: Preview[]) => void
  done: Set<string>
}) {
  const { batch, title } = snapshot
  const [checking, setChecking] = useState<Invoice>()
  const [filter, setFilter] = useState<'all' | 'overdue'>('all')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(new Set<string>())
  const today = invoiceDate(batch.loadedAt, batch.timeZone)
  const sorted = useMemo(
    () =>
      [...batch.items].sort(
        (a, b) =>
          Number(a.automatic) - Number(b.automatic) ||
          (a.due || 'z').localeCompare(b.due || 'z') ||
          a.id.localeCompare(b.id),
      ),
    [batch],
  )
  const overdue = sorted.filter((i) => invoiceState(i, today) === 'Overdue')
  const visible = (filter === 'overdue' ? overdue : sorted).filter((i) =>
    [i.id, i.number, i.customer, i.recipient].some((value) =>
      value?.toLowerCase().includes(query.trim().toLowerCase()),
    ),
  )
  const eligible = visible.filter((i) => canDraft(i) && !done.has(i.id))
  const chosen = eligible.filter((i) => selected.has(i.id))
  const pickable = eligible.slice(0, draftLimit)
  const all = !!chosen.length && chosen.length === pickable.length
  const recorded = new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: batch.timeZone,
  }).format(batch.loadedAt)
  const totals = new Map<string, Pick<Invoice, 'currency' | 'digits' | 'minor'>>()
  for (const item of chosen.length ? chosen : visible) {
    const total = totals.get(item.currency)
    if (total) total.minor += item.minor
    else totals.set(item.currency, { currency: item.currency, digits: item.digits, minor: item.minor })
  }
  function toggle(id: string) {
    const next = new Set(selected)
    if (next.has(id)) next.delete(id)
    else if (chosen.length < draftLimit) next.add(id)
    setSelected(next)
  }
  if (checking)
    return (
      <CheckInvoice
        item={checking}
        cancel={() => setChecking(undefined)}
        confirm={(item) => {
          confirm(item)
          setChecking(undefined)
        }}
      />
    )
  return (
    <>
      <div className="di-info">
        <div className="di-source">
          {batch.source === 'stripe' ? <CloudArrowDown size={22} /> : <FileCsv size={22} />}
          <div>
            <strong>{title}</strong>
            <p>
              {recorded} · {batch.timeZone}
            </p>
          </div>
        </div>
        {batch.source === 'quickbooks' && (
          <p>
            Check details for each invoice before selecting it. Confirm credits, manual collection and the address
            in QuickBooks.
          </p>
        )}
        {!!batch.ignored && batch.source === 'quickbooks' ? (
          <p>{batch.ignored} closed, zero-balance or non-invoice rows skipped.</p>
        ) : (
          !!batch.ignored && (
            <p>
              {batch.ignored} closed, paid or zero-balance {batch.ignored === 1 ? 'invoice was' : 'invoices were'}{' '}
              skipped.
            </p>
          )
        )}
        {batch.truncated && (
          <p role="status">Only the newest open invoices are shown. Import a CSV to check older invoices.</p>
        )}
        {!!batch.invalid && (
          <details className="di-help">
            <summary>
              {batch.invalid} {batch.invalid === 1 ? 'row' : 'rows'} skipped for errors
            </summary>
            {batch.issues.map((issue) => (
              <p key={issue.row}>
                Row {issue.row} · {issue.message}
              </p>
            ))}
            {batch.invalid > batch.issues.length && <p>Showing the first {batch.issues.length} errors.</p>}
          </details>
        )}
      </div>
      {!!sorted.length && (
        <div className="di-tools">
          <Segments<'all' | 'overdue'>
            label="Invoice filter"
            choices={[
              { value: 'all' as const, label: 'All unpaid (' + sorted.length + ')' },
              { value: 'overdue' as const, label: 'Overdue (' + overdue.length + ')' },
            ]}
            value={filter}
            onChange={(value) => {
              if (value !== filter) {
                setFilter(value)
                setSelected(new Set())
              }
            }}
          />
          <FilterBox
            value={query}
            onChange={(text) => {
              setQuery(text)
              setSelected(new Set())
            }}
            placeholder="Find customer or invoice"
          />
        </div>
      )}
      <div className="di-records">
        {!visible.length ? (
          <Empty icon={Receipt} title={!sorted.length ? 'No unpaid invoices found' : 'No matching invoices'}>
            {sorted.length
              ? 'Try a different filter or search.'
              : batch.invalid
                ? 'Check the skipped rows and import the corrected CSV.'
                : 'There are no balances to follow up on in this list.'}
          </Empty>
        ) : (
          <>
            <div className="di-row di-columns">
              <input
                type="checkbox"
                aria-label={'Select up to ' + draftLimit + ' eligible invoices'}
                disabled={!eligible.length}
                checked={all}
                ref={(element) => {
                  if (element) element.indeterminate = !!chosen.length && !all
                }}
                onChange={() => setSelected(new Set(all ? [] : pickable.map((i) => i.id)))}
              />
              <span>Customer</span>
              <span>Invoice</span>
              <span>Status &amp; due date</span>
              <span>Remaining</span>
            </div>
            {visible.map((item) => {
              const state = invoiceState(item, today)
              const checked = chosen.some((i) => i.id === item.id)
              const exists = done.has(item.id)
              const disabled = exists || !canDraft(item) || (!checked && chosen.length >= draftLimit)
              const Row = item.reviewRequired ? 'div' : 'label'
              return (
                <Row
                  key={item.id}
                  className={cx('di-row', 'di-record', disabled && 'di-disabled', checked && 'di-picked')}
                >
                  <input
                    type="checkbox"
                    aria-label={'Select invoice ' + item.id}
                    checked={checked}
                    disabled={disabled}
                    onChange={() => toggle(item.id)}
                  />
                  <span className="di-person">
                    <strong>{item.customer || item.recipient || 'No customer name'}</strong>
                    {exists ? (
                      <small className="di-saved">
                        <Check size={13} />
                        Draft already in chat
                      </small>
                    ) : item.reviewRequired &&
                      !item.automatic &&
                      item.customer &&
                      item.recipientIssue !== 'Invalid email' ? (
                      <button
                        className="di-check-link"
                        aria-label={'Check details for invoice ' + item.id}
                        onClick={() => setChecking(item)}
                      >
                        Check details
                      </button>
                    ) : item.reviewRequired && !item.customer ? (
                      <small>Check the customer in the export.</small>
                    ) : item.recipientIssue ? (
                      <small className="di-error">{item.recipientIssue}</small>
                    ) : item.customer ? (
                      <small>{item.recipient}</small>
                    ) : null}
                  </span>
                  <span className="di-id">
                    <bdi>{item.number || item.id}</bdi>
                    {item.number && item.number !== item.id && (
                      <small>
                        <bdi>{item.id}</bdi>
                      </small>
                    )}
                  </span>
                  <span className="di-state">
                    <span className={cx('di-badge', state === 'Overdue' && 'di-late')}>{state}</span>
                    <small>{item.due ? dueLabel(item.due) : item.automatic ? 'No reminder' : 'No due date'}</small>
                  </span>
                  <strong className="di-money">{invoiceMoney(item)}</strong>
                </Row>
              )
            })}
          </>
        )}
      </div>
      <footer className="di-actions">
        <div>
          {!!totals.size && (
            <strong>
              {chosen.length ? 'Selected' : 'Unpaid'} ·{' '}
              {Array.from(totals.values()).slice(0, 3).map(invoiceMoney).join(' · ')}
              {totals.size > 3 ? ' + ' + (totals.size - 3) + ' more currencies' : ''}
            </strong>
          )}
          <p>
            {chosen.length === draftLimit
              ? 'Selection limit reached.'
              : chosen.length
                ? chosen.length + ' selected. Nothing will be sent.'
                : 'Choose up to ' + draftLimit + ' invoices with valid emails. Automatic payments are excluded.'}
          </p>
        </div>
        <button
          className="btn primary"
          disabled={!chosen.length}
          onClick={() => preview(chosen.map((item) => ({ id: item.id, draft: reminderDraft(item, batch) })))}
        >
          {chosen.length > 1 ? 'Review ' + chosen.length + ' reminders' : 'Review reminder'} <ArrowRight />
        </button>
      </footer>
    </>
  )
}

export function Invoices({ back, report }: { back: () => void; report?: ReportType }) {
  const { open, channel, data, go, refresh, notice } = useApp()
  const [snapshot, load] = useState<ReportSnapshot>()
  const [source, setSource] = useState(report)
  const agreements = source === 'docusign'
  const [review, setReview] = useState<Preview[]>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  const target =
    channel.kind === 'group' || channel.kind === 'session' ? data.channels.find((c) => c.id === mainId)! : channel
  const done = useMemo(() => {
    const identity = (to: string[], subject: string) =>
      JSON.stringify([to, subject]).normalize('NFKC').toLowerCase()
    const existing = new Set(
      data.approvals.flatMap((a) =>
        ['pending', 'later', 'running'].includes(a.state) &&
        (a.action.type === 'draft_email' || a.action.type === 'send_email')
          ? [identity(a.action.to, a.action.subject)]
          : [],
      ),
    )
    const ids = new Set<string>()
    if (snapshot && 'envelopes' in snapshot) {
      for (const { to, subject, id } of agreementRecipients(snapshot.envelopes)) {
        if (existing.has(identity(to, subject))) ids.add(id)
      }
    } else if (snapshot)
      for (const item of snapshot.batch.items)
        if (canDraft(item)) {
          const email = reminderDraft(item, snapshot.batch)
          if (existing.has(identity(email.to, email.subject))) ids.add(item.id)
        }
    return ids
  }, [snapshot, data.approvals])
  async function save() {
    if (lock.current || !review?.length || error) return
    lock.current = true
    setSaving(true)
    let count = 0
    try {
      for (const { draft, id } of review) {
        if (done.has(id)) continue
        const result = await request<Approval>('/approvals', { channel: target.id, action: draft })
        if (result.action.type !== 'draft_email') throw new Error()
        count++
      }
      await refresh()
      go({ view: 'chat', channel: target.id })
      notice(
        count === 1 ? 'Saved a local draft. Nothing was sent.' : count + ' local drafts saved. Nothing was sent.',
      )
    } catch {
      setError('Couldn’t confirm every draft. Check chat before trying again. Nothing was sent.')
      await refresh().catch(() => {})
    } finally {
      lock.current = false
      setSaving(false)
    }
  }
  const close = () => {
    if (!lock.current) open(null)
  }
  const previous = error
    ? 'Return to chat'
    : review
      ? agreements
        ? 'Back to agreements'
        : 'Back to invoices'
      : snapshot
        ? 'Choose another source'
        : source && !report
          ? 'Back to invoice sources'
          : 'Back to plugins'
  function goBack() {
    if (lock.current) return
    if (error) go({ view: 'chat', channel: target.id })
    else if (review) setReview(undefined)
    else if (snapshot) load(undefined)
    else if (source && !report) setSource(undefined)
    else back()
  }
  const title = review
    ? agreements
      ? 'Review follow-up'
      : 'Review reminders'
    : agreements
      ? 'Docusign'
      : source === 'quickbooks'
        ? 'QuickBooks Online'
        : 'Unpaid invoices'
  return (
    <Modal title={title} noHeader close={close} className={cx('dp-modal', 'di-modal', !snapshot && 'di-start')}>
      <Header {...{ title, previous, close, agreements }} back={goBack} busy={saving} />
      {!snapshot ? (
        source ? (
          <ReportImport report={source} load={load} />
        ) : (
          <ChooseSource load={load} quickBooks={() => setSource('quickbooks')} />
        )
      ) : (
        <div className="di-snapshot" hidden={!!review}>
          {'envelopes' in snapshot ? (
            <Agreements snapshot={snapshot} done={done} preview={setReview} />
          ) : (
            <InvoiceTable
              snapshot={snapshot}
              preview={setReview}
              done={done}
              confirm={(item) =>
                load({
                  ...snapshot,
                  batch: {
                    ...snapshot.batch,
                    items: snapshot.batch.items.map((row) => (row.id === item.id ? item : row)),
                  },
                })
              }
            />
          )}
        </div>
      )}
      {snapshot && review && (
        <>
          <div className="di-review">
            <p className="di-caption">
              {snapshot.title} ·{' '}
              {agreements ? 'One signer' : review.length + (review.length === 1 ? ' invoice' : ' invoices')}
            </p>
            {review.map(({ id, draft }) => (
              <article key={id}>
                <p>
                  To <strong>{draft.to[0]}</strong>
                </p>
                <h3>{draft.subject}</h3>
                <div>{draft.body}</div>
              </article>
            ))}
          </div>
          <footer className="di-actions">
            <div>
              {error ? (
                <p className="di-error" role="alert">
                  {error}
                </p>
              ) : (
                <>
                  <strong>Save in {target.title}</strong>
                  <p>
                    {agreements
                      ? 'Verify the signer and current status in Docusign before saving.'
                      : 'Check balances and addresses before saving.'}{' '}
                    You can edit each local draft in chat. Sending requires separate approval for each email.
                  </p>
                </>
              )}
            </div>
            {error ? (
              <button className="btn primary" onClick={() => go({ view: 'chat', channel: target.id })}>
                Check chat
              </button>
            ) : (
              <button className="btn primary" disabled={saving} onClick={() => void save()}>
                <EnvelopeSimple />
                {saving
                  ? 'Saving…'
                  : review.length === 1
                    ? 'Save draft in chat'
                    : 'Save ' + review.length + ' drafts in chat'}
              </button>
            )}
          </footer>
        </>
      )}
    </Modal>
  )
}
