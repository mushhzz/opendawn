import { useEffect, useRef, useState } from 'react'
import { CalendarBlank, CircleNotch, Trash } from '@phosphor-icons/react'
import type { ActionResult, AppleChangeOptions, AppleChangeReview } from '../../shared/connectors.ts'
import { request, useApp } from '../workspace.tsx'

const forget = (id: string) => void request('/sources/apple/cancel', { id }).catch(() => {})

export function AppleChanges({ sourceId, options }: { sourceId: string; options: AppleChangeOptions }) {
  const { notice, open, refresh } = useApp()
  const event = !!options.start
  const noun = event ? 'event' : 'reminder'
  const initial = options.start || options.due || ''
  const timed = initial.includes('T')
  const start = timed ? initial.slice(0, 19) : initial
  const [next, setNext] = useState(start)
  const [editing, setEditing] = useState(false)
  const [review, setReview] = useState<AppleChangeReview>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const active = useRef<AbortController | null>(null)
  const pending = useRef('')
  const panel = useRef<HTMLElement | null>(null)
  useEffect(
    () => () => {
      active.current?.abort()
      if (pending.current) forget(pending.current)
    },
    [],
  )
  useEffect(() => {
    if (editing || review || error) panel.current?.scrollIntoView({ block: 'nearest' })
    if (!review) return
    const timer = window.setTimeout(
      () => {
        if (active.current) return
        if (pending.current) forget(pending.current)
        pending.current = ''
        setReview(undefined)
        setError('This review expired. Check the details and start again.')
      },
      Math.max(0, review.expiresAt - Date.now()),
    )
    return () => window.clearTimeout(timer)
  }, [review, editing, error])

  function reset() {
    if (pending.current) forget(pending.current)
    pending.current = ''
    setReview(undefined)
    setError('')
    setEditing(false)
    setNext(start)
  }
  async function perform(operation: 'delete' | 'reschedule' | 'confirm') {
    if (active.current || (operation === 'confirm' && (!review || pending.current !== review.id))) return
    const controller = new AbortController()
    const { signal } = controller
    active.current = controller
    setBusy(true)
    setError('')
    try {
      if (operation === 'confirm') {
        const id = pending.current
        pending.current = ''
        const result = await request<ActionResult>('/sources/apple/confirm', { id }, 'POST', signal)
        if (signal.aborted) return
        open(null)
        notice(result.message)
        await refresh()
      } else {
        const value = await request<AppleChangeReview>(
          '/sources/apple/review',
          {
            sourceId,
            revision: options.revision,
            operation,
            ...(operation === 'reschedule' && { next }),
          },
          'POST',
          signal,
        )
        if (signal.aborted) return forget(value.id)
        pending.current = value.id
        setReview(value)
      }
    } catch (cause) {
      if (signal.aborted) return
      setReview(undefined)
      setError(cause instanceof Error ? cause.message : 'Couldn’t check this item on your Mac.')
    } finally {
      if (active.current === controller) {
        active.current = null
        setBusy(false)
      }
    }
  }
  const removing = review?.operation === 'delete'
  return (
    <section ref={panel} className="dp-apple-change" aria-label={'Manage local ' + noun} aria-busy={busy}>
      {review ? (
        <>
          <h3>{removing ? 'Review deletion' : 'Review new time'}</h3>
          <div className="dp-apple-summary">
            <div>
              <strong>Before</strong>
              <p>{review.before}</p>
            </div>
            <div>
              <strong>After</strong>
              <p>{review.after}</p>
            </div>
          </div>
          <p className="form-note" role="status">
            {busy
              ? 'Waiting for confirmation on this Mac…'
              : (removing ? 'OpenDawn can’t undo a deletion. ' : '') +
                'Check the details again in the Mac confirmation window.'}
          </p>
          <div className="dp-apple-buttons">
            <button className="btn" disabled={busy} onClick={reset}>
              Cancel
            </button>
            <button
              className={removing ? 'btn destructive' : 'btn primary'}
              disabled={busy}
              onClick={() => perform('confirm')}
            >
              {busy && <CircleNotch className="spinning" size={15} />}
              {removing ? 'Confirm deletion on Mac' : 'Confirm change on Mac'}
            </button>
          </div>
        </>
      ) : editing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (next && next !== start) void perform('reschedule')
          }}
        >
          <label className="field">
            {event
              ? timed
                ? 'New start time'
                : 'New start date'
              : timed
                ? 'New due date and time'
                : 'New due date'}
            <input
              type={timed ? 'datetime-local' : 'date'}
              value={next}
              step={timed ? 1 : undefined}
              required
              disabled={busy}
              onChange={(e) => {
                setNext(e.target.value)
                setError('')
              }}
            />
          </label>
          <p className="form-note">
            {timed ? 'Time zone · ' + options.timeZone + '. ' : 'All-day date. '}
            {event && 'The event keeps its duration.'}
          </p>
          <div className="dp-apple-buttons">
            <button type="button" className="btn" disabled={busy} onClick={reset}>
              Cancel
            </button>
            <button type="submit" className="btn primary" disabled={busy || !next || next === start}>
              Review change
            </button>
          </div>
        </form>
      ) : (
        <>
          <h3>Created by OpenDawn on this Mac</h3>
          <p className="form-note">
            You can reschedule or delete this local {noun} once during this session. Each change requires
            confirmation.
          </p>
          <div className="dp-apple-buttons">
            <button
              className="btn"
              disabled={busy}
              onClick={() => {
                setEditing(true)
                setError('')
              }}
            >
              <CalendarBlank size={16} />
              {initial ? 'Reschedule' : 'Set due date'}
            </button>
            <button className="btn" disabled={busy} onClick={() => perform('delete')}>
              <Trash size={16} /> Review deletion
            </button>
          </div>
        </>
      )}
      {error && (
        <p className="form-note danger" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
