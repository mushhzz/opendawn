import { useEffect, useRef, useState } from 'react'
import { ArrowSquareOut, CircleNotch } from '@phosphor-icons/react'
import type { Connector, MicrosoftAccess, MicrosoftSignIn, MicrosoftStatus } from '../../shared/connectors.ts'
import { Switch } from '../ui.tsx'
import { request, useApp } from '../workspace.tsx'
import { PluginMark, SourceMark } from './Marks.tsx'
import { BriefSwitch } from './Work.tsx'

const services = [
  {
    id: 'mail',
    title: 'Outlook Mail',
    description: 'Search Inbox previews and read matching messages. Mail.Read grants access to the full mailbox.',
  },
  {
    id: 'event',
    title: 'Outlook Calendar',
    description: 'Read the default calendar. Calendars.Read grants access to all your calendars.',
  },
] as const

type Attempt = {
  controller: AbortController
  handle?: string
  poll?: number
  expiry?: number
}

function dispose(attempt?: Attempt | null) {
  if (!attempt) return
  window.clearTimeout(attempt.poll)
  window.clearTimeout(attempt.expiry)
  attempt.controller.abort()
  if (attempt.handle) void request('/connectors/microsoft/cancel', { handle: attempt.handle }).catch(() => {})
}

export function MicrosoftSetup({ select }: { select: (id: string) => void }) {
  const {
    data: { options },
    notice,
    refresh,
  } = useApp()
  const configured = options.microsoftConfigured
  const [selected, setSelected] = useState<MicrosoftAccess['services']>([])
  const [briefs, setBriefs] = useState(false)
  const [busy, setBusy] = useState(false)
  const [code, setCode] = useState<MicrosoftSignIn>()
  const [account, setAccount] = useState('')
  const [error, setError] = useState('')
  const active = useRef<Attempt | null>(null)
  useEffect(() => () => dispose(active.current), [])

  function cancel(message = '') {
    dispose(active.current)
    active.current = null
    setBusy(false)
    setCode(undefined)
    setAccount('')
    setError(message)
  }
  function failure(attempt: Attempt, cause: unknown) {
    if (active.current === attempt && !attempt.controller.signal.aborted)
      cancel(cause instanceof Error ? cause.message : 'Couldn’t complete Microsoft sign-in. Try again.')
  }
  async function begin() {
    if (!configured || !selected.length || active.current) return
    setBusy(true)
    setError('')
    const attempt: Attempt = { controller: new AbortController() }
    active.current = attempt
    const { signal } = attempt.controller
    try {
      const start = await request<MicrosoftSignIn>(
        '/connectors/microsoft/start',
        { services: selected, briefs },
        'POST',
        signal,
      )
      attempt.handle = start.handle
      if (signal.aborted) return dispose(attempt)
      const microsoft = /^https:\/\/(?:www\.)?microsoft\.com\/(?:devicelogin|link)\/?$/i
      if (!microsoft.test(start.url)) return cancel('Couldn’t verify the Microsoft sign-in page.')
      setCode(start)
      setBusy(false)
      const poll = async () => {
        if (signal.aborted) return
        try {
          const result = await request<MicrosoftStatus>(
            '/connectors/microsoft/poll',
            { handle: start.handle },
            'POST',
            signal,
          )
          if (signal.aborted) return
          if (result.status === 'ready') {
            setCode(undefined)
            setAccount(result.account)
          } else attempt.poll = window.setTimeout(poll, result.wait)
        } catch (cause) {
          failure(attempt, cause)
        }
      }
      attempt.poll = window.setTimeout(poll, start.wait)
      attempt.expiry = window.setTimeout(
        () => cancel('This sign-in expired. Start again.'),
        Math.max(0, start.expiresAt - Date.now()),
      )
    } catch (cause) {
      failure(attempt, cause)
    }
  }
  async function confirm() {
    const attempt = active.current
    if (!attempt?.handle || !account || busy) return
    setBusy(true)
    try {
      const connection = await request<Connector>(
        '/connectors/microsoft/confirm',
        { handle: attempt.handle, account },
        'POST',
        attempt.controller.signal,
      )
      attempt.handle = undefined
      window.clearTimeout(attempt.expiry)
      await refresh()
      if (attempt.controller.signal.aborted) return
      select(connection.id)
      notice(connection.name + ' connected')
    } catch (cause) {
      failure(attempt, cause)
    }
  }
  if (code || account)
    return (
      <section className="dp-connect" aria-live="polite">
        {code ? (
          <div className="dp-instructions">
            <h3>Sign in with Microsoft</h3>
            <p>
              Open Microsoft’s page and enter this code. Check the app name and permissions before you approve.
            </p>
            <strong className="dp-signin-code">{code.code}</strong>
            <a href={code.url} target="_blank" rel="noreferrer">
              Open Microsoft sign-in <ArrowSquareOut size={14} />
            </a>
            <p className="form-note" role="status">
              Waiting for sign-in until{' '}
              {new Date(code.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. Only enter
              this code on Microsoft’s page.
            </p>
          </div>
        ) : (
          <>
            <h3>Confirm your account</h3>
            <div className="dp-group">
              <div className="dp-row">
                <PluginMark name="microsoft" />
                <div className="dp-fill">
                  <span className="selectable">{account}</span>
                  <small>
                    {services
                      .filter((s) => selected.includes(s.id))
                      .map((s) => s.title)
                      .join(' and ')}{' '}
                    · Read only
                  </small>
                  <small>{briefs ? 'Briefings and routines on' : 'Only when you ask or browse sources'}</small>
                </div>
              </div>
            </div>
            <p className="form-note">Check this address before connecting. Cancel to discard this sign-in.</p>
          </>
        )}
        <div className="dp-actions">
          <button className="btn" disabled={busy} onClick={() => cancel()}>
            Cancel
          </button>
          {account && (
            <button className="btn primary" disabled={busy} onClick={confirm}>
              {busy && <CircleNotch size={15} className="spinning" />}
              Connect this account
            </button>
          )}
        </div>
      </section>
    )
  return (
    <section className="dp-connect" aria-busy={busy}>
      {!configured && (
        <div className="dp-instructions">
          <h3>Set up Microsoft access</h3>
          <ol>
            <li>Register a dedicated public client in Microsoft Entra and enable public client flows.</li>
            <li>
              Add the application ID as <code>OPENDAWN_MICROSOFT_CLIENT_ID</code> in the server’s <code>.env</code>.
              For a single organization, set <code>OPENDAWN_MICROSOFT_TENANT</code> to its tenant ID.
            </li>
            <li>Restart OpenDawn and choose the services you need.</li>
          </ol>
          <a
            href="https://learn.microsoft.com/en-us/entra/identity-platform/scenario-desktop-app-registration"
            target="_blank"
            rel="noreferrer"
          >
            Microsoft’s setup guide <ArrowSquareOut size={14} />
          </a>
        </div>
      )}
      <h3>Choose read-only services</h3>
      <div className="dp-group">
        {services.map(({ id, title, description }) => (
          <div className="dp-row" key={id}>
            <SourceMark kind={id} />
            <div className="dp-fill">
              <span>{title}</span>
              <small>{description}</small>
            </div>
            <Switch
              label={title}
              disabled={busy}
              value={selected.includes(id)}
              onChange={(on) => setSelected(on ? [...selected, id] : selected.filter((s) => s !== id))}
            />
          </div>
        ))}
        <BriefSwitch value={briefs} disabled={busy} onChange={setBriefs} />
      </div>
      <p className="form-note">
        OpenDawn also requests User.Read to verify your account and offline_access to stay signed in. Tokens stay
        encrypted on this computer. Your selected model may receive relevant excerpts.
      </p>
      {error && (
        <p role="alert" className="form-note danger">
          {error}
        </p>
      )}
      <div className="dp-actions">
        {busy && (
          <button className="btn" onClick={() => cancel()}>
            Cancel
          </button>
        )}
        <button className="btn primary" disabled={!configured || !selected.length || busy} onClick={begin}>
          {busy && <CircleNotch size={15} className="spinning" />}
          {busy ? 'Starting sign-in…' : 'Continue with Microsoft'}
        </button>
      </div>
    </section>
  )
}
