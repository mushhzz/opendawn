import { useState, useEffect, useRef } from 'react'
import {
  Archive,
  ArrowClockwise,
  ArrowCounterClockwise,
  ArrowSquareOut,
  CaretDown,
  CaretRight,
  Check,
  CircleNotch,
  Envelope,
  EnvelopeOpen,
  PaperPlaneTilt,
  Tray,
} from '@phosphor-icons/react'
import type { InboxRow, InboxView, InboxReview } from '../shared/inbox.ts'
import { Modal, Empty, FilterBox, IconButton, cx } from './ui.tsx'
import { useApp, request } from './workspace.tsx'
import './inbox.css'

const groups = [
  { key: 'all', label: 'All' },
  { key: 'attention', label: 'Attention' },
  { key: 'updates', label: 'Updates' },
  { key: 'done', label: 'Done' },
] as const
type Group = (typeof groups)[number]['key']
const sender = (row: InboxRow) =>
  row.from
    .replace(/\s*<[^>]*>\s*$/, '')
    .replace(/^["']|["']$/g, '')
    .trim() ||
  row.from ||
  row.source
const errorMessage = (e: unknown) => (e instanceof Error ? e.message : 'Check your connection and try again.')

export function InboxDialog({ target }: { target?: string }) {
  const { open, channel, data, notice, send, go, mutate, small } = useApp()
  const [view, setView] = useState<InboxView>()
  const [group, setGroup] = useState<Group>('all')
  const [query, setQuery] = useState('')
  const [selected, select] = useState(new Set<string>())
  const [active, expand] = useState<string>()
  const [review, setReview] = useState<InboxReview>()
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const [version, change] = useState(0)
  const pending = useRef<InboxReview | undefined>(undefined)
  const alive = useRef(true)
  const list = useRef<HTMLDivElement>(null)
  const date = new Intl.DateTimeFormat('en-AU', {
    timeZone: data.settings.timezone,
    day: 'numeric',
    month: 'short',
  })
  const clear = () => {
    select(new Set())
    expand(undefined)
    list.current?.scrollTo(0, 0)
  }
  const refresh = () => {
    clear()
    setView(undefined)
    change((n) => n + 1)
  }
  function cancel() {
    const prior = pending.current
    pending.current = undefined
    if (prior) void request('/inbox/decide', { id: prior.id, approve: false }).catch(() => {})
    setReview(undefined)
    setError('')
  }
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      const prior = pending.current
      if (prior) void request('/inbox/decide', { id: prior.id, approve: false }).catch(() => {})
    }
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    request<InboxView>('/inbox', {}, 'POST', controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setView(result)
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(errorMessage(e))
      })
    return () => controller.abort()
  }, [version])
  const rows = view?.rows || []
  const inGroup = (r: InboxRow, key: Group) =>
    key === 'done' ? r.done : !r.done && (key === 'all' || r.group === key)
  const search = query.toLocaleLowerCase().trim()
  const visible = rows.filter(
    (r) =>
      inGroup(r, group) && [r.from, r.title, r.snippet, r.source].join(' ').toLocaleLowerCase().includes(search),
  )
  const check = (key: string) =>
    select((before) => {
      const keys = new Set(before)
      if (keys.has(key)) keys.delete(key)
      else keys.add(key)
      return keys
    })
  async function perform(fn: () => Promise<void>) {
    if (working) return
    setWorking(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setWorking(false)
    }
  }
  const mark = (keys: string[], done: boolean) =>
    perform(async () => {
      const { keysByPrevious } = await request<{ keysByPrevious: Record<string, string> }>('/inbox/mark', {
        keys,
        done,
      })
      if (!alive.current) return
      setView(
        (view) =>
          view && {
            ...view,
            rows: view.rows.map((row) =>
              keysByPrevious[row.key] ? { ...row, key: keysByPrevious[row.key], done } : row,
            ),
          },
      )
      select(new Set())
      if (active && keys.includes(active)) expand(undefined)
      notice(done ? 'Marked done in OpenDawn. Your mailbox is unchanged.' : 'Returned to your OpenDawn inbox.')
    })
  const prepare = (item: InboxRow) =>
    perform(async () => {
      const next = await request<InboxReview>('/inbox/review', { key: item.key, operation: item.gmail })
      if (!alive.current) {
        void request('/inbox/decide', { id: next.id, approve: false }).catch(() => {})
        return
      }
      pending.current = next
      setReview(next)
    })
  const approve = () =>
    perform(async () => {
      if (!review) return
      pending.current = undefined
      try {
        const result = await request<{ message: string }>('/inbox/decide', { id: review.id, approve: true })
        notice(result.message)
        setReview(undefined)
        refresh()
      } catch (e) {
        // A network error cannot establish whether Gmail already accepted a change.
        setReview(undefined)
        setView(undefined)
        clear()
        setError(errorMessage(e) + ' Check Gmail before requesting a new change.')
      }
    })
  const draft = (item: InboxRow) =>
    perform(async () => {
      const result = await send({
        channel: target || channel.id,
        sourceId: item.sourceId,
        text: 'Draft a reply to this email for me to review.',
        intent: 'email',
      })
      if (result && alive.current)
        go({ view: result.task && !small ? 'task' : 'chat', channel: result.channel, id: result.task })
    })
  const examples = () =>
    perform(async () => {
      if (await mutate('/connectors/folder', { builtin: 'examples' })) refresh()
    })
  const selectable = visible.filter((r) => r.gmail !== 'restore')
  const all = selectable.length > 0 && selectable.every((r) => selected.has(r.key))
  const close = () => {
    if (!working) open(null)
  }
  if (review) {
    const archive = review.operation === 'archive'
    return (
      <Modal
        title={archive ? 'Archive in Gmail?' : 'Restore to Gmail inbox?'}
        className="inbox-confirm"
        close={close}
        footer={
          <>
            <button className="btn" disabled={working} onClick={cancel}>
              Cancel
            </button>
            <button className="btn primary" disabled={working} onClick={approve}>
              {archive ? 'Archive in Gmail' : 'Restore in Gmail'}
            </button>
          </>
        }
      >
        <div className="modal-body stack">
          <strong>{review.title}</strong>
          <div className="inbox-text selectable">{review.preview}</div>
          <p className="form-note">
            This changes the Inbox label on one message. Other messages in the thread stay as they are.
          </p>
          {error && (
            <p role="alert" className="danger">
              {error}
            </p>
          )}
        </div>
      </Modal>
    )
  }
  return (
    <Modal title="Review inbox" className="inbox-dialog" close={close}>
      <div className="inbox-filter">
        <div className="row">
          <FilterBox
            placeholder="Find recent mail"
            value={query}
            onChange={(v) => {
              clear()
              setQuery(v)
            }}
          />
          <IconButton label="Refresh inbox" icon={ArrowClockwise} disabled={working} onClick={refresh} />
        </div>
        <div role="group" aria-label="Inbox filters" className="inbox-groups">
          {groups.map(({ key, label }) => (
            <button
              type="button"
              key={key}
              aria-pressed={group === key}
              disabled={working}
              onClick={() => {
                setGroup(key)
                clear()
              }}
            >
              {label}
              <span>{rows.filter((r) => inGroup(r, key)).length}</span>
            </button>
          ))}
        </div>
      </div>
      {error && (
        <p className="inbox-feedback danger" role="alert">
          {error}
        </p>
      )}
      {view?.errors.length || view?.partial ? (
        <p className="inbox-feedback" role="status">
          {view.partial ? 'Only a selection of recent mail is shown. ' : ''}
          {view.errors.join(' ')}
        </p>
      ) : null}
      <div className="inbox-list" ref={list}>
        {!view && !error && (
          <span className="inbox-busy row" role="status">
            <CircleNotch className="spinning" size={17} />
            Checking recent mail…
          </span>
        )}
        {view && !rows.length && (
          <Empty icon={Tray} title="No recent mail">
            <p>
              Connect Gmail or put .eml messages in your local inbox. You can also try a separate example inbox.
            </p>
            <button className="btn" onClick={() => open({ name: 'plugins' })}>
              Plugins
            </button>
            {!data.connectors.some((c) => c.builtin === 'examples') && (
              <button className="text-btn" onClick={examples} disabled={working}>
                Try examples
              </button>
            )}
          </Empty>
        )}
        {view && !!rows.length && !visible.length && (
          <Empty icon={EnvelopeOpen} title={query ? 'No matches' : 'Nothing here'}>
            <p>
              {group === 'done'
                ? 'Mail you mark done or archive here will appear in this view.'
                : 'Try a different filter.'}
            </p>
          </Empty>
        )}
        {visible.map((r) => {
          const shown = r.key === active
          const archived = r.gmail === 'restore'
          const Chevron = shown ? CaretDown : CaretRight
          return (
            <article className={cx('inbox-line', shown && 'expanded', r.group)} key={r.key}>
              <div className="inbox-row">
                {!archived ? (
                  <input
                    type="checkbox"
                    disabled={working}
                    aria-label={'Select ' + r.title}
                    checked={selected.has(r.key)}
                    onChange={() => check(r.key)}
                  />
                ) : (
                  <Archive size={16} />
                )}
                <button type="button" aria-expanded={shown} onClick={() => expand(shown ? undefined : r.key)}>
                  <span className="inbox-name truncate">{sender(r)}</span>
                  <time dateTime={r.date}>{date.format(new Date(r.date))}</time>
                  <strong className="truncate">{r.title}</strong>
                  <small className="truncate">{shown ? r.reason : r.snippet || r.reason}</small>
                  <Chevron size={15} />
                </button>
              </div>
              {shown && (
                <div className="inbox-detail">
                  <div className="inbox-text selectable">
                    <strong>{r.title}</strong>
                    <small>{r.from || r.source}</small>
                    {r.snippet && <p>{r.snippet}</p>}
                  </div>
                  <div className="inbox-tools">
                    <button className="btn small" onClick={() => open({ name: 'source', id: r.sourceId })}>
                      <ArrowSquareOut />
                      Open email
                    </button>
                    {!archived && (
                      <button className="btn small" disabled={working} onClick={() => draft(r)}>
                        <PaperPlaneTilt />
                        Draft reply
                      </button>
                    )}
                    {!archived && (
                      <button className="btn small" disabled={working} onClick={() => mark([r.key], !r.done)}>
                        {r.done ? <ArrowCounterClockwise /> : <Check />}
                        {r.done ? 'Reopen' : 'Done'}
                      </button>
                    )}
                    {r.gmail && (
                      <button className="btn small" disabled={working} onClick={() => prepare(r)}>
                        <Envelope />
                        {archived ? 'Restore in Gmail…' : 'Archive in Gmail…'}
                      </button>
                    )}
                  </div>
                </div>
              )}
            </article>
          )
        })}
      </div>
      <footer className="inbox-footer">
        <p>Done hides this version from briefs and check-ins. It leaves your mailbox unchanged.</p>
        {selectable.length > 0 && (
          <div className="row">
            <label>
              <input
                type="checkbox"
                checked={all}
                disabled={working}
                onChange={() => select(new Set(all ? [] : selectable.map((v) => v.key)))}
              />
              Select all shown
            </label>
            <span className="spacer" />
            {working && <CircleNotch className="spinning" />}
            <button
              className="btn primary"
              disabled={working || !selected.size}
              onClick={() => mark([...selected], group !== 'done')}
            >
              {group === 'done' ? 'Reopen' : 'Mark done'}
              {selected.size ? ' (' + selected.size + ')' : ''}
            </button>
          </div>
        )}
      </footer>
    </Modal>
  )
}
