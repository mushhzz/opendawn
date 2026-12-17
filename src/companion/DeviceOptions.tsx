import { useEffect, useRef, useState } from 'react'
import type { DesktopMailReview, PhoneAlert, PhoneSettings } from '../../shared/companion.ts'
import { request, useApp } from '../workspace.tsx'

interface Options {
  access: NonNullable<PhoneSettings['access']>
  device: PhoneSettings['devices'][number]
  busy: boolean
  listening: boolean
  update: (path: string, input: unknown) => Promise<void>
}
const alerts: Record<PhoneAlert, string> = {
  briefs: 'New briefs and check-ins',
  tasks: 'Tasks needing input, ready for review, resolved or failed',
  reviews: 'Email reviews allowed on this phone',
}
const states = { waiting: 'Waiting for phone', active: 'On', retrying: 'Retrying', expired: 'Unavailable' }

function NotificationOptions({ access, device, busy, listening, update }: Options) {
  const { data } = useApp()
  const [channels, choose] = useState<string[]>([])
  const [events, setEvents] = useState<PhoneAlert[]>([])
  const [contact, setContact] = useState('')
  const [consent, setConsent] = useState(false)
  const permission = device.notifications
  const available = data.channels.filter((c) => access.channels.includes(c.id) && !c.archived)
  const valid =
    consent &&
    contact.trim() &&
    events.length &&
    channels.length &&
    channels.every((id) => available.some((c) => c.id === id))
  const target = { id: access.id, device: device.id }
  if (permission)
    return (
      <div className="phone-setup">
        <p>{permission.alerts.map((a) => alerts[a]).join(' · ')}</p>
        <p>
          Channels ·{' '}
          {permission.channels.map((id) => available.find((c) => c.id === id)?.title || 'Unavailable').join(', ')}
        </p>
        {permission.state === 'waiting' && (
          <p>
            On this phone, open Phone settings and choose Enable notifications. On iPhone, use the installed Home
            Screen app.
          </p>
        )}
        {permission.state === 'retrying' && (
          <p>The push service did not confirm delivery. OpenDawn will retry while the update is recent.</p>
        )}
        {permission.state === 'expired' && (
          <p>This subscription is unavailable. Turn notifications off here and set them up again.</p>
        )}
        {permission.acceptedAt && (
          <p>Last accepted by the push service · {new Date(permission.acceptedAt).toLocaleString()}</p>
        )}
        <div className="row">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => update('notifications/off', { ...target, permission: permission.id })}
          >
            Turn off notifications
          </button>
        </div>
      </div>
    )
  return (
    <form
      className="phone-setup"
      onChange={() => setConsent(false)}
      onSubmit={(e) => {
        e.preventDefault()
        if (valid && !busy && listening)
          void update('notifications', {
            ...target,
            channels,
            alerts: events,
            contact: contact.trim(),
            confirm: true,
          })
      }}
    >
      <p>
        Get a generic alert even when the phone app is closed. Quiet hours apply. This computer must be awake and
        running OpenDawn.
      </p>
      <fieldset className="phone-channels">
        <legend>Notify me about</legend>
        {(Object.keys(alerts) as PhoneAlert[]).map((a) => (
          <label key={a}>
            <input
              type="checkbox"
              checked={events.includes(a)}
              onChange={(e) => setEvents(e.target.checked ? [...events, a] : events.filter((v) => v !== a))}
            />
            <span>{alerts[a]}</span>
          </label>
        ))}
      </fieldset>
      <fieldset className="phone-channels">
        <legend>Notify me in these channels</legend>
        {available.map((c) => (
          <label key={c.id}>
            <input
              type="checkbox"
              checked={channels.includes(c.id)}
              onChange={(e) =>
                choose(e.target.checked ? [...channels, c.id] : channels.filter((id) => id !== c.id))
              }
            />
            <span>{c.title}</span>
          </label>
        ))}
      </fieldset>
      <label className="phone-field">
        Push service contact email
        <input
          className="input"
          type="email"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          required
          maxLength={254}
          value={contact}
          onChange={(e) => setContact(e.target.value)}
        />
      </label>
      <p>
        Apple, Google or Mozilla receives this contact address, the subscription identifier, your network address
        and delivery times. Alerts contain no workspace details. This phone must also opt in.
      </p>
      <label className="phone-check">
        <input
          type="checkbox"
          checked={consent}
          onChange={(e) => {
            e.stopPropagation()
            setConsent(e.target.checked)
          }}
        />
        <span>I agree to use the browser’s push service for {device.name}.</span>
      </label>
      <div className="row">
        <button type="submit" className="btn primary" disabled={!valid || busy || !listening}>
          Allow notifications
        </button>
      </div>
    </form>
  )
}

function MailOptions({ access, device, busy, listening, update }: Options) {
  const { data } = useApp()
  const [choice, choose] = useState('')
  const [review, show] = useState<DesktopMailReview>()
  const [consent, agree] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const serial = useRef(0)
  const target = { id: access.id, device: device.id }
  const grant = device.mail
  const pending = data.approvals.filter(
    (a) =>
      a.action.type === 'send_email' &&
      !('reply' in a.action) &&
      !('evidenceChange' in a) &&
      !('checkedThrough' in a) &&
      !('reviewedEvidence' in a) &&
      a.state === 'pending' &&
      access.channels.includes(a.channel) &&
      data.channels.some((c) => c.id === a.channel && !c.archived),
  )
  const selected = pending.find((a) => a.id === choice)
  const shared = pending.find((a) => a.id === grant?.approval)
  function reset() {
    serial.current++
    show(undefined)
    agree(false)
    setLoading(false)
    setError('')
  }
  useEffect(() => {
    reset()
    const conceal = () => {
      if (document.hidden) reset()
    }
    document.addEventListener('visibilitychange', conceal)
    return () => {
      serial.current++
      document.removeEventListener('visibilitychange', conceal)
    }
  }, [selected?.id, selected?.updatedAt, grant?.key])
  useEffect(() => {
    if (!review) return
    const timer = setTimeout(
      () => {
        reset()
        setError('Review the draft again to renew the preview.')
      },
      Math.max(0, review.expires - Date.now()),
    )
    return () => clearTimeout(timer)
  }, [review])
  async function preview() {
    if (!selected) return
    reset()
    const sequence = serial.current
    setLoading(true)
    try {
      const result = await request<DesktopMailReview>('/companion/mail/preview', {
        ...target,
        approval: selected.id,
        updatedAt: selected.updatedAt,
      })
      if (sequence === serial.current && !document.hidden) show(result)
    } catch {
      if (sequence === serial.current)
        setError(
          'This draft is unavailable for phone review. Check the draft, task, account and rules on this computer.',
        )
    } finally {
      if (sequence === serial.current) setLoading(false)
    }
  }
  if (grant)
    return (
      <div className="phone-setup">
        <p>This phone can send or decline one draft until {new Date(grant.expires).toLocaleTimeString()}.</p>
        {shared?.action.type === 'send_email' && (
          <p>
            {shared.action.subject} · {shared.action.to.join(', ')}
          </p>
        )}
        <div className="row">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => update('mail/revoke', { ...target, key: grant.key })}
          >
            Revoke email review
          </button>
        </div>
      </div>
    )
  return (
    <div className="phone-setup">
      <p>
        Choose one pending Gmail draft from a shared channel. Drafts with linked sources, attachments or a private
        discussion stay on the computer.
      </p>
      {pending.length ? (
        <label className="phone-field">
          Pending Gmail draft
          <select
            className="input"
            value={choice}
            onChange={(e) => {
              reset()
              choose(e.target.value)
            }}
          >
            <option value="">Choose a draft</option>
            {pending.map((a) => (
              <option value={a.id} key={a.id}>
                {a.action.type === 'send_email' && a.action.subject} · {a.title}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p>No pending Gmail drafts in shared channels.</p>
      )}
      {error && <p role="alert">{error}</p>}
      {selected && !review && (
        <div className="row">
          <button type="button" className="btn" disabled={busy || loading || !listening} onClick={preview}>
            {loading ? 'Checking…' : 'Review email for phone'}
          </button>
        </div>
      )}
      {review && selected && (
        <section className="phone-setup" aria-label="Email to share">
          <div className="phone-excerpt-body selectable">
            <strong>From</strong> {review.mail.from}
            <br />
            <strong>To</strong> {review.mail.to.join(', ')}
            <br />
            {review.mail.cc.length > 0 && (
              <>
                <strong>Cc</strong> {review.mail.cc.join(', ')}
                <br />
              </>
            )}
            <strong>Subject</strong> {review.mail.subject}
            <hr />
            {review.mail.body}
          </div>
          <label className="phone-check">
            <input type="checkbox" checked={consent} onChange={(e) => agree(e.target.checked)} />
            <span>
              Let {device.name} read this entire draft and send it with Gmail or decline it once within 15 minutes.
            </span>
          </label>
          <div className="row phone-actions">
            <button
              type="button"
              className="btn primary"
              disabled={!consent || busy || !listening}
              onClick={() => {
                reset()
                void update('mail/allow', { ...target, review: review.review, confirm: true })
              }}
            >
              Allow one decision
            </button>
            <button type="button" className="btn" onClick={reset}>
              Cancel
            </button>
          </div>
        </section>
      )}
    </div>
  )
}

export function DeviceOptions(props: Options) {
  const { device } = props
  const [notificationsOpen, showNotifications] = useState(false)
  const [mailOpen, showMail] = useState(false)
  return (
    <div className="phone-device-options">
      <details onToggle={(e) => showNotifications(e.currentTarget.open)}>
        <summary>Notifications · {device.notifications ? states[device.notifications.state] : 'Off'}</summary>
        {notificationsOpen && <NotificationOptions {...props} key={device.notifications?.id ?? 'off'} />}
      </details>
      <details onToggle={(e) => showMail(e.currentTarget.open)}>
        <summary>Email review · {device.mail ? 'One decision allowed' : 'Off'}</summary>
        {mailOpen && <MailOptions {...props} />}
      </details>
    </div>
  )
}
