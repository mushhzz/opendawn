import { CaretDown, CaretRight, Envelope, GitPullRequest, Pause, Play } from '@phosphor-icons/react'
import { useEffect, useId, useState } from 'react'
import {
  watchDiagnostics,
  watchStatus,
  watchTime,
  type WatchControl,
  type WatchView,
} from '../../shared/watches.ts'
import { request, useApp } from '../workspace.tsx'
import './watches.css'

const live = (w: WatchView) => w.status === 'watching' || w.status === 'paused'

function WatchRow({ watch, reload }: { watch: WatchView; reload: () => void }) {
  const { data, go, open, mutate, notice, confirm } = useApp()
  const [busy, setBusy] = useState(false)
  const [expanded, toggle] = useState(false)
  const details = useId()
  const zone = data.settings.timezone
  const when = (at: number) => watchTime(at, zone)
  const channel = data.channels.find((c) => c.id === watch.channel)
  const original = data.messages.find((m) => m.id === watch.origin && m.channel === watch.channel)
  if (!channel || channel.archived || !original || original.internal) return null
  const Mark = watch.condition === 'change' ? GitPullRequest : Envelope
  const issue = ['access', 'incomplete', 'unavailable'].includes(watch.diagnostic)
  const action =
    watch.output === 'draft'
      ? 'Draft a reply for review'
      : watch.output === 'summary'
        ? 'Summarize the update'
        : watch.condition === 'silence'
          ? 'Notify only if there’s no reply'
          : 'Notify me in chat'
  const change = async (action: WatchControl) => {
    if (busy) return
    setBusy(true)
    try {
      const saved = await mutate<WatchView>('/watches/' + watch.id, { action, revision: watch.revision })
      if (saved)
        notice(action === 'resume' ? 'Watch resumed' : action === 'pause' ? 'Watch paused' : 'Watch cancelled')
    } finally {
      setBusy(false)
      reload()
    }
  }
  const show = (anchor: string) => go({ view: 'chat', channel: watch.channel, anchor })
  const cancel = () =>
    confirm(
      'Cancel this watch?',
      'Checks will stop. Previous updates stay in the conversation.',
      'Cancel watch',
      () => change('cancel'),
    )
  return (
    <div className="conditional-watch">
      <button
        type="button"
        className="task-body"
        aria-expanded={expanded}
        aria-controls={details}
        onClick={() => toggle(!expanded)}
      >
        <Mark size={18} />
        <span className="task-copy">
          <strong className="truncate">{watch.title}</strong>
          <span className="task-excerpt truncate">{original.text.slice(0, 160)}</span>
          <span className="task-next">
            {watchStatus[watch.status]}
            {watch.deadline && live(watch) ? ' · By ' + when(watch.deadline) : ''}
          </span>
          {!expanded && issue && <span className="watch-warning">{watchDiagnostics[watch.diagnostic]}</span>}
        </span>
        {expanded ? <CaretDown size={13} /> : <CaretRight size={13} />}
      </button>
      <div className="watch-details" id={details} hidden={!expanded}>
        <strong>{action}</strong>
        <span className={issue ? 'watch-warning' : undefined}>{watchDiagnostics[watch.diagnostic]}</span>
        {watch.deferred && <span>{watchDiagnostics[watch.deferred]}</span>}
        <dl>
          <dt>Started</dt>
          <dd>{when(watch.createdAt)}</dd>
          {watch.deadline && (
            <>
              <dt>Deadline</dt>
              <dd>{when(watch.deadline)}</dd>
            </>
          )}
          {watch.checkedAt && (
            <>
              <dt>Last verified</dt>
              <dd>{when(watch.checkedAt)}</dd>
            </>
          )}
          {watch.nextCheck && (
            <>
              <dt>Next check</dt>
              <dd>{when(watch.nextCheck)}</dd>
            </>
          )}
        </dl>
        <small>
          {channel.title} · {zone} · <code>{watch.id.slice(0, 8)}</code>
        </small>
        <div className="watch-actions">
          {watch.result && (
            <button type="button" className="text-btn" onClick={() => show(watch.result!)}>
              View update
            </button>
          )}
          <button type="button" className="text-btn" onClick={() => show(watch.origin)}>
            Request
          </button>
          {watch.sourceId && (
            <button
              type="button"
              className="text-btn"
              onClick={() => open({ name: 'source', id: watch.sourceId! })}
            >
              Source
            </button>
          )}
          {watch.diagnostic === 'access' && (
            <button type="button" className="text-btn" onClick={() => open({ name: 'plugins' })}>
              Connections
            </button>
          )}
        </div>
        {live(watch) && (
          <div className="watch-actions">
            {watch.status === 'watching' ? (
              <button type="button" className="btn small" disabled={busy} onClick={() => change('pause')}>
                <Pause size={14} />
                Pause
              </button>
            ) : (
              <button
                type="button"
                className="btn small"
                disabled={busy || !watch.sourceId}
                onClick={() => change('resume')}
              >
                <Play size={14} />
                Resume
              </button>
            )}
            <button type="button" className="btn small" disabled={busy} onClick={cancel}>
              Cancel watch
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

export function WatchesPanel({
  query = '',
  current = false,
  unresolved = false,
}: {
  query?: string
  current?: boolean
  unresolved?: boolean
}) {
  const { data, channel } = useApp()
  const [open, toggle] = useState(true)
  const [history, showHistory] = useState(false)
  const [attempt, refresh] = useState(0)
  const [snapshot, setSnapshot] = useState<{ scope: string; rows?: WatchView[] }>()
  const scope = current || !data.settings.history ? '?channel=' + encodeURIComponent(channel.id) : ''
  const reload = () => refresh((v) => v + 1)
  useEffect(() => {
    const controller = new AbortController()
    const timer = setTimeout(() => {
      request<WatchView[]>('/watches' + scope, undefined, 'GET', controller.signal).then(
        (rows) => {
          if (!controller.signal.aborted) setSnapshot({ scope, rows })
        },
        () => {
          if (!controller.signal.aborted) setSnapshot({ scope })
        },
      )
    }, 150)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [scope, data.revision, attempt])
  if (!snapshot || snapshot.scope !== scope) return null
  if (!snapshot.rows)
    return (
      <button className="tg-head" onClick={reload}>
        Couldn’t load watches · Retry
      </button>
    )
  const term = query.trim().toLowerCase()
  const rows = snapshot.rows.filter((w) => {
    if (unresolved && !live(w)) return false
    if (!term) return true
    const origin = data.messages.find((m) => m.id === w.origin && m.channel === w.channel)
    return [w.title, w.id.slice(0, 8), w.status, w.output, origin?.text || ''].some((v) =>
      v.toLowerCase().includes(term),
    )
  })
  if (!rows.length) return null
  const active = rows.filter(live)
  const closed = rows.filter((w) => !live(w))
  return (
    <section className="task-group" aria-label="Watches">
      <button type="button" className="tg-head" aria-expanded={open} onClick={() => toggle(!open)}>
        Watches <span>· {rows.length}</span>
        {open ? <CaretDown /> : <CaretRight />}
      </button>
      {open && active.map((w) => <WatchRow key={w.id} watch={w} reload={reload} />)}
      {open && closed.length > 0 && (
        <>
          <button
            type="button"
            className="tg-head"
            aria-expanded={history || !!term}
            disabled={!!term}
            onClick={() => showHistory(!history)}
          >
            <span>Recently closed · {closed.length}</span>
            {history || term ? <CaretDown /> : <CaretRight />}
          </button>
          {(history || term) && closed.map((w) => <WatchRow key={w.id} watch={w} reload={reload} />)}
        </>
      )}
    </section>
  )
}
