import { useMemo, useState, type FormEvent } from 'react'
import { CircleNotch, Copy, DownloadSimple, WarningCircle } from '@phosphor-icons/react'
import type { Approval } from '../../shared/app.ts'
import type { Connector } from '../../shared/connectors.ts'
import { copyText, Empty, IconButton, Modal, Segments, Switch } from '../ui.tsx'
import { useApp } from '../workspace.tsx'
import { downloadDraft, replyWarning, type MailDraft } from './mailDraft.ts'
import {
  initialDraft,
  reviewAction,
  timeChoices,
  toggleAllDay,
  toolArgs,
  type CalendarDraft,
  type ReminderDraft,
  type Draft,
  type ReviewProps,
  type ToolDraft,
} from './reviewForm.ts'
import './review.css'

const labels = {
  send_slack_message: 'Draft Slack message',
  send_email: 'Draft email',
  create_file: 'Create file',
  create_event: 'Calendar event',
  create_reminder: 'Apple reminder',
  call_tool: 'Review tool call',
  open_browser: 'Open in browser',
}

type Destination = Exclude<Draft, { type: 'open_browser' }>
type Change = (draft: Draft) => void

function DestinationPicker({ draft, change }: { draft: Destination; change: Change }) {
  const {
    data: { connectors },
  } = useApp()
  const labels = {
    send_slack_message: 'Slack channel',
    send_email: 'From',
    create_file: 'Folder',
    create_event: 'Calendar',
    create_reminder: 'Reminder list',
    call_tool: 'Tool server',
  }
  const available = connectors.filter((c) => c.actions.includes(draft.type))
  const current = available.find((c) => c.id === draft.connectorId)
  const mail = draft.type === 'send_email'
  if (mail && (draft.reply || draft.replyBlocked)) {
    const reason = replyWarning(draft, connectors)
    return (
      <div className="dp-destination">
        <label className="field">
          From
          <input readOnly value={draft.reply?.account || 'Local draft'} />
        </label>
        {reason && (
          <p className="form-note danger" role="status">
            {reason}
          </p>
        )}
      </div>
    )
  }
  function choose(connectorId: string) {
    if (draft.type === 'call_tool') change({ ...draft, connectorId, tool: '', args: '{}' })
    else change({ ...draft, connectorId })
  }
  return (
    <div className="dp-destination">
      <label className="field">
        {labels[draft.type]}
        <select value={draft.connectorId} onChange={(e) => choose(e.target.value)} aria-label={labels[draft.type]}>
          <option value="" disabled={!mail}>
            {mail ? 'Local draft' : 'Choose a connection'}
          </option>
          {draft.connectorId && !current && (
            <option disabled value={draft.connectorId}>
              Disconnected
            </option>
          )}
          {available.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
              {c.appleDestination ? ' · ' + c.appleDestination : ''}
              {c.kind === 'folder' && !c.builtin ? ' · ' + c.path : ''}
            </option>
          ))}
        </select>
      </label>
      {draft.connectorId && !current ? (
        <p className="form-note danger">
          This connection is no longer available.{' '}
          {mail ? 'Choose another account or save a local draft.' : 'Choose another connection.'}
        </p>
      ) : !available.length && !mail ? (
        <p className="form-note">
          Connect{' '}
          {draft.type === 'create_file'
            ? 'a folder'
            : draft.type === 'send_slack_message'
              ? 'a Slack channel with sending enabled'
              : draft.type === 'create_event'
                ? 'a calendar with event creation enabled'
                : draft.type === 'create_reminder'
                  ? 'Apple Reminders with creation enabled'
                  : 'a tool server'}{' '}
          in Plugins to continue.
        </p>
      ) : draft.type === 'send_slack_message' && current?.work?.slackPosting ? (
        <p className="form-note">
          Sending as {current.work.slackPosting.sender}. {current.work.slackPosting.visibility} channel
          {current.work.slackPosting.shared ? ' shared with other teams or organizations.' : '.'}
        </p>
      ) : current?.appleDestination ? (
        <p className="form-note">
          Approve in the OpenDawn Mac window, then confirm the details there. This item may sync to your other
          devices or to people sharing this {current.apple === 'calendar' ? 'calendar' : 'list'}.
        </p>
      ) : current?.path || current?.origin ? (
        <p className="form-note selectable">{current.path || current.origin}</p>
      ) : null}
    </div>
  )
}

function EmailFields({ draft, change }: { draft: MailDraft; change: Change }) {
  const [cc, showCc] = useState(!!draft.cc)
  const reply = !!(draft.reply || draft.replyBlocked)
  return (
    <>
      <div className="dp-mail-address">
        <label className="field">
          To
          <input
            readOnly={reply}
            data-autofocus={!reply || undefined}
            autoCapitalize="none"
            spellCheck={false}
            placeholder={reply ? 'Sender unavailable' : 'name@example.com'}
            maxLength={8300}
            value={draft.to}
            onChange={(e) => change({ ...draft, to: e.target.value })}
          />
        </label>
        {!cc && !reply && (
          <button type="button" className="text-btn" onClick={() => showCc(true)}>
            Cc
          </button>
        )}
      </div>
      {cc && (
        <label className="field">
          Cc
          <input
            readOnly={reply}
            spellCheck={false}
            autoCapitalize="none"
            placeholder="Separate addresses with commas"
            maxLength={8300}
            value={draft.cc}
            onChange={(e) => change({ ...draft, cc: e.target.value })}
          />
        </label>
      )}
      <label className="field">
        Subject
        <input
          maxLength={512}
          readOnly={reply}
          placeholder={reply ? 'No subject' : undefined}
          value={draft.subject}
          onChange={(e) => change({ ...draft, subject: e.target.value })}
        />
      </label>
      <label className="field">
        Message
        <textarea
          aria-label="Message"
          data-autofocus={reply || undefined}
          rows={8}
          maxLength={90000}
          placeholder="Write your message…"
          value={draft.body}
          onChange={(e) => change({ ...draft, body: e.target.value })}
        />
      </label>
      <p className="form-note">
        {reply
          ? 'You can edit the message. The original sender, recipient and subject stay fixed.'
          : draft.connectorId
            ? 'Review the sender and recipients in chat before sending.'
            : 'This draft stays in OpenDawn. Select a Gmail account with send access to prepare it for sending.'}
      </p>
    </>
  )
}

function ZonePicker({ timeZone, change }: { timeZone: string; change: (zone: string) => void }) {
  const zones = useMemo(
    () => [...new Set([timeZone, 'UTC', ...Intl.supportedValuesOf('timeZone')])].sort(),
    [timeZone],
  )
  return (
    <label className="field">
      Time zone
      <select aria-label="Time zone" value={timeZone} onChange={(e) => change(e.target.value)}>
        {zones.map((zone) => (
          <option value={zone} key={zone}>
            {zone.replaceAll('_', ' ')}
          </option>
        ))}
      </select>
    </label>
  )
}

function TimeField({
  allDay,
  timeZone,
  label,
  value,
  offset,
  update,
}: {
  allDay: boolean
  timeZone: string
  label: string
  value: string
  offset?: string
  update: (value: string, offset?: string) => void
}) {
  const choices = allDay ? [] : timeChoices(value, timeZone)
  return (
    <div className="dp-time">
      <label className="field">
        {label}
        <input
          type={allDay ? 'date' : 'datetime-local'}
          step="any"
          value={value}
          onChange={(e) => update(e.target.value)}
        />
      </label>
      {!allDay && value && choices.length === 0 && (
        <p className="form-note danger">This local time doesn’t exist.</p>
      )}
      {choices.length > 1 && (
        <label className="field">
          {label} occurs twice
          <select value={offset || ''} onChange={(e) => update(value, e.target.value)}>
            <option value="" disabled>
              Choose an offset
            </option>
            {choices.map((choice, i) => (
              <option key={choice.offset} value={choice.offset}>
                {i === 0 ? 'First' : 'Second'} · UTC{choice.offset}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  )
}

function ReminderFields({ draft, change }: { draft: ReminderDraft; change: Change }) {
  const schedule = (value: ReminderDraft['schedule']) => {
    if (value === draft.schedule) return
    const day = draft.due.slice(0, 10)
    change({
      ...draft,
      schedule: value,
      due: value === 'none' ? '' : day && value === 'time' ? day + 'T09:00' : day,
      dueOffset: undefined,
    })
  }
  return (
    <>
      <label className="field">
        Reminder title
        <input
          data-autofocus
          maxLength={500}
          placeholder="What do you want to remember?"
          value={draft.title}
          onChange={(e) => change({ ...draft, title: e.target.value })}
        />
      </label>
      <Segments<ReminderDraft['schedule']>
        label="Due date options"
        value={draft.schedule}
        onChange={schedule}
        choices={[
          { value: 'none', label: 'No date' },
          { value: 'day', label: 'Date only' },
          { value: 'time', label: 'Date and time' },
        ]}
      />
      {draft.schedule !== 'none' && (
        <TimeField
          label={draft.schedule === 'day' ? 'Due date' : 'Due date and time'}
          allDay={draft.schedule === 'day'}
          timeZone={draft.timeZone}
          value={draft.due}
          offset={draft.dueOffset}
          update={(due, dueOffset) => change({ ...draft, due, dueOffset })}
        />
      )}
      {draft.schedule === 'time' && (
        <ZonePicker
          timeZone={draft.timeZone}
          change={(timeZone) => change({ ...draft, timeZone, dueOffset: undefined })}
        />
      )}
      <label className="field">
        Notes
        <textarea
          aria-label="Notes"
          rows={4}
          maxLength={4096}
          value={draft.notes}
          onChange={(e) => change({ ...draft, notes: e.target.value })}
        />
      </label>
    </>
  )
}

function CalendarFields({ draft, change }: { draft: CalendarDraft; change: Change }) {
  const { allDay, timeZone } = draft
  const apple = useApp().data.connectors.some((c) => c.id === draft.connectorId && c.apple === 'calendar')
  const time = (name: 'start' | 'end') => {
    const label = allDay ? (name === 'start' ? 'First day' : 'Last day') : name === 'start' ? 'Starts' : 'Ends'
    const offset = name === 'start' ? 'startOffset' : 'endOffset'
    return (
      <TimeField
        allDay={allDay}
        timeZone={timeZone}
        value={draft[name]}
        offset={draft[offset]}
        label={label}
        update={(value, zoneOffset) => change({ ...draft, [name]: value, [offset]: zoneOffset })}
      />
    )
  }
  return (
    <>
      <label className="field">
        Event title
        <input
          data-autofocus
          maxLength={500}
          placeholder="Add a title"
          value={draft.title}
          onChange={(e) => change({ ...draft, title: e.target.value })}
        />
      </label>
      <div className="dp-all-day">
        <span>All day</span>
        <Switch value={allDay} onChange={() => change(toggleAllDay(draft))} label="All day" />
      </div>
      <div className="dp-time-pair">
        {time('start')}
        {time('end')}
      </div>
      <ZonePicker
        timeZone={timeZone}
        change={(zone) => change({ ...draft, timeZone: zone, startOffset: undefined, endOffset: undefined })}
      />
      {apple ? (
        <div className="form-note">
          Apple Calendar events can’t include guests.
          {draft.attendees.trim() && (
            <>
              {' '}
              <button type="button" className="text-btn" onClick={() => change({ ...draft, attendees: '' })}>
                Remove guests
              </button>
            </>
          )}
        </div>
      ) : (
        <label className="field">
          Guests
          <input
            aria-label="Guests"
            spellCheck={false}
            autoCapitalize="none"
            maxLength={8300}
            placeholder="Separate email addresses with commas"
            value={draft.attendees}
            onChange={(e) => change({ ...draft, attendees: e.target.value })}
          />
          <small>
            {draft.attendees.trim()
              ? 'Google will email invitations to these guests after approval.'
              : 'Leave blank to keep this event on your calendar only.'}
          </small>
        </label>
      )}
      <label className="field">
        Location
        <input
          maxLength={500}
          value={draft.location}
          onChange={(e) => change({ ...draft, location: e.target.value })}
        />
      </label>
      <label className="field">
        Description
        <textarea
          aria-label="Description"
          rows={3}
          maxLength={apple ? 4096 : 120000}
          value={draft.description}
          onChange={(e) => change({ ...draft, description: e.target.value })}
        />
      </label>
    </>
  )
}

function ToolFields({ draft, change, connectors }: { draft: ToolDraft; change: Change; connectors: Connector[] }) {
  const tools = connectors.find((c) => c.id === draft.connectorId)?.tools || []
  const tool = tools.find((t) => t.name === draft.tool)
  const required = Array.isArray(tool?.inputSchema.required)
    ? tool.inputSchema.required.filter((s): s is string => typeof s === 'string')
    : []
  const [error, setError] = useState('')
  function update(args: string) {
    setError('')
    change({ ...draft, args })
  }
  function format() {
    try {
      update(JSON.stringify(toolArgs(draft.args), null, 2))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Check the JSON.')
    }
  }
  return (
    <>
      <label className="field">
        Tool
        <select
          aria-label="Tool"
          value={draft.tool}
          disabled={!tools.length}
          onChange={(e) => {
            setError('')
            change({ ...draft, tool: e.target.value, args: '{}' })
          }}
        >
          <option disabled value="">
            Choose a tool
          </option>
          {tools.map((t) => (
            <option key={t.name} value={t.name}>
              {t.name}
            </option>
          ))}
        </select>
      </label>
      {tool && (
        <>
          {tool.description && <p className="form-note selectable">{tool.description}</p>}
          <details className="dp-tool-schema">
            <summary>Input schema</summary>
            <pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre>
          </details>
          <div>
            <label className="field">
              Arguments
              <textarea
                aria-label="Arguments"
                className="dp-json"
                data-autofocus
                rows={7}
                spellCheck={false}
                autoCapitalize="none"
                maxLength={131072}
                value={draft.args}
                onChange={(e) => update(e.target.value)}
              />
            </label>
            <div className="dp-json-actions">
              <p className="form-note">
                {required.length ? 'Required fields include ' + required.join(', ') + '.' : 'Enter a JSON object.'}
              </p>
              <button type="button" className="text-btn" onClick={format}>
                Format JSON
              </button>
            </div>
            {error && (
              <p className="form-note danger" role="alert">
                {error}
              </p>
            )}
          </div>
          <p className="form-note">
            The server receives these arguments only after you approve the call. Avoid putting passwords or tokens
            in the review.
          </p>
        </>
      )}
    </>
  )
}

function Fields({ draft, change }: { draft: Draft; change: Change }) {
  const {
    data: { connectors, options },
  } = useApp()
  switch (draft.type) {
    case 'send_slack_message':
      return (
        <>
          <label className="field">
            Slack message
            <textarea
              data-autofocus
              rows={7}
              maxLength={4000}
              value={draft.body}
              onChange={(e) => change({ ...draft, body: e.target.value })}
            />
          </label>
          <p className="form-note">
            Review the sender, channel and text in chat. OpenDawn posts once after approval, with formatting,
            automatic mentions and link previews off.
          </p>
        </>
      )
    case 'send_email':
      return <EmailFields draft={draft} change={change} />
    case 'create_event':
      return <CalendarFields draft={draft} change={change} />
    case 'create_reminder':
      return <ReminderFields draft={draft} change={change} />
    case 'call_tool':
      return <ToolFields draft={draft} change={change} connectors={connectors} />
    case 'create_file':
      return (
        <>
          <label className="field">
            File name
            <input
              aria-label="File name"
              data-autofocus
              placeholder="Notes.md"
              maxLength={180}
              autoCapitalize="none"
              spellCheck={false}
              value={draft.filename}
              onChange={(e) => change({ ...draft, filename: e.target.value })}
            />
            <small>Supported formats include {options.writableExtensions.join(', ')}.</small>
          </label>
          <label className="field">
            Contents
            <textarea
              aria-label="Contents"
              rows={10}
              maxLength={120000}
              value={draft.content}
              onChange={(e) => change({ ...draft, content: e.target.value })}
            />
          </label>
          <p className="form-note">OpenDawn creates a new file after approval. Existing files stay untouched.</p>
        </>
      )
    case 'open_browser':
      return (
        <>
          <label className="field">
            Website address
            <input
              data-autofocus
              type="text"
              inputMode="url"
              maxLength={4096}
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://example.com"
              value={draft.url}
              onChange={(e) => change({ ...draft, url: e.target.value })}
            />
          </label>
          <p className="form-note">
            Check the full address in chat before allowing OpenDawn to open this public page. The page can make
            requests to other websites.
          </p>
        </>
      )
  }
}

function Editor({ props, approval }: { props: ReviewProps; approval?: Approval }) {
  const { channel, data, mutate, go, open, notice } = useApp()
  const [version] = useState(approval?.updatedAt)
  const [initial] = useState(() => initialDraft(props, data.settings.timezone, approval?.action))
  const [draft, setDraft] = useState(initial)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [discard, setDiscard] = useState(false)
  const stale = version !== approval?.updatedAt
  const local = draft.type === 'send_email' && !draft.connectorId
  const reply = draft.type === 'send_email' && !!(draft.reply || draft.replyBlocked)
  const saveLocal = draft.type === 'send_email' && !!draft.reply && !!replyWarning(draft, data.connectors)
  const label = saveLocal
    ? 'Save local draft'
    : approval
      ? 'Save changes'
      : local
        ? 'Save draft'
        : 'Review in chat'
  const close = () => {
    if (busy) return
    if ((!stale || reply) && JSON.stringify(draft) !== JSON.stringify(initial)) setDiscard(true)
    else open(null)
  }
  function change(next: Draft) {
    setDraft(next)
    setError('')
    setDiscard(false)
  }
  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy || stale || discard) return
    setError('')
    try {
      const action = reviewAction(draft, data.connectors, data.options.writableExtensions)
      setBusy(true)
      const result = approval
        ? await mutate<Approval>(
            '/approvals/' + encodeURIComponent(approval.id),
            { action, updatedAt: version },
            'PUT',
          )
        : await mutate<Approval>('/approvals', { action, channel: channel.id })
      if (!result) return
      if (approval) open(null)
      else go({ view: 'chat', channel: result.channel })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Check your changes.')
    } finally {
      setBusy(false)
    }
  }
  function download() {
    if (draft.type !== 'send_email') return
    try {
      downloadDraft(draft)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t download this draft.')
    }
  }
  const warning = stale
    ? reply
      ? 'This reply changed. Copy or download your edits before reopening the latest review.'
      : 'This request changed in another window. Reopen the latest review to continue.'
    : error
  return (
    <Modal
      title={reply ? 'Edit reply' : labels[draft.type]}
      close={close}
      className="dp-review"
      footer={
        discard ? (
          <div className="dp-confirm-discard">
            <p>Discard your changes?</p>
            <button className="btn" onClick={() => setDiscard(false)}>
              {stale ? 'Back to draft' : 'Keep editing'}
            </button>
            <button className="btn destructive" onClick={() => open(null)}>
              Discard
            </button>
          </div>
        ) : (
          <>
            {warning && (
              <div className="dp-review-error" role="alert">
                <WarningCircle size={16} />
                {warning}
              </div>
            )}
            <div className="dp-review-buttons">
              {reply && (
                <IconButton
                  icon={Copy}
                  label="Copy reply text"
                  onClick={() => copyText(draft.body, notice)}
                  disabled={busy || !draft.body}
                />
              )}
              {draft.type === 'send_email' && (
                <IconButton
                  icon={DownloadSimple}
                  label="Download draft (.eml)"
                  onClick={download}
                  disabled={busy}
                />
              )}
              <span className="spacer" />
              <button className="btn" type="button" disabled={busy} onClick={close}>
                {stale ? 'Close' : 'Cancel'}
              </button>
              <button
                className="btn primary"
                type="submit"
                form="dp-review"
                aria-busy={busy}
                disabled={busy || stale}
              >
                {busy && <CircleNotch className="spinning" />}
                {label}
              </button>
            </div>
          </>
        )
      }
    >
      <form className="modal-body" id="dp-review" autoComplete="off" onSubmit={save}>
        <fieldset disabled={busy || discard || stale}>
          {draft.type !== 'open_browser' && <DestinationPicker draft={draft} change={change} />}
          <Fields draft={draft} change={change} />
        </fieldset>
      </form>
    </Modal>
  )
}

export function Review(props: ReviewProps) {
  const { data, open } = useApp()
  const approval = data.approvals.find((a) => a.id === props.id)
  if (props.id && (!approval || !['pending', 'later'].includes(approval.state))) {
    return (
      <Modal title="Review" close={() => open(null)}>
        <Empty title="This request is no longer editable">
          <button className="btn" onClick={() => open(null)}>
            Close
          </button>
        </Empty>
      </Modal>
    )
  }
  return <Editor key={props.id || props.type} props={props} approval={approval} />
}
