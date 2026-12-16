import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowSquareOut, CircleNotch } from '@phosphor-icons/react'
import {
  workCallback,
  type Connector,
  type WorkAccess,
  type WorkService,
  type WorkSignIn,
  type WorkSignInStatus,
} from '../../shared/connectors.ts'
import { FilterBox, Segments, Switch } from '../ui.tsx'
import { request, useApp } from '../workspace.tsx'
import { catalog, includesQuery } from './registry.ts'

const services = {
  slack: {
    url: 'https://slack.com/oauth/v2/authorize',
    docs: 'https://docs.slack.dev/authentication/using-pkce/',
    setup:
      'Enable PKCE in a dedicated Slack app. Use user scopes only. Allow channels:read and channels:history for public channels or groups:read and groups:history for private channels. Add chat:write only if you want to send.',
    consent:
      'Slack grants access by channel type. Choose one channel you belong to after signing in. OpenDawn skips direct messages.',
    item: 'Channel',
    empty: 'No active channels found. Check your membership and the channel type you chose.',
  },
  github: {
    url: 'https://github.com/login/oauth/authorize',
    docs: 'https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app',
    setup:
      'Create a GitHub App with only read access to Issues, Pull requests and Metadata. Install it on selected repositories before signing in.',
    consent:
      'Choose a repository shared with the GitHub App. OpenDawn reads issues and pull requests, excluding code, diffs and comments.',
    item: 'Repository',
    empty: 'Install the GitHub App on a repository you can access, then refresh this list.',
  },
  notion: {
    url: 'https://api.notion.com/v1/oauth/authorize',
    docs: 'https://developers.notion.com/guides/connections-and-tokens/oauth-integrations/overview',
    setup: 'Create an OAuth integration with only Read content enabled. Limit it to your workspaces.',
    consent:
      'Share a page in Notion, then choose one shared page here. OpenDawn reads its title and top-level text.',
    item: 'Page',
    empty:
      'Share a page with this integration. Notion may take a moment to index it. Refresh the list to try again.',
  },
  hubspot: {
    url: 'https://app.hubspot.com/oauth/authorize',
    docs: 'https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/oauth/working-with-oauth',
    setup:
      'Configure OAuth with crm.objects.companies.read or crm.objects.deals.read. Use localhost for testing. Production requires an HTTPS redirect set in OPENDAWN_HUBSPOT_REDIRECT_URI.',
    consent:
      'HubSpot grants read access across this account for the selected record type. OpenDawn lists names so you can connect one record.',
    item: 'Record',
    empty: 'No active records found. Check the account and record type you chose.',
  },
  calendly: {
    url: 'https://auth.calendly.com/oauth/authorize',
    docs: 'https://developer.calendly.com/docs/authentication/creating-an-oauth-app',
    setup:
      'Create a Calendly OAuth app with users:read and scheduled_events:read. Use localhost for Sandbox. Production requires an HTTPS redirect set in OPENDAWN_CALENDLY_REDIRECT_URI.',
    consent:
      'Confirm your Calendly account to read bookings you host. Calendly also grants invitee access. OpenDawn skips guest lists, notes and meeting links.',
    item: 'Account',
    empty: 'Calendly could not verify the account. Cancel and sign in again.',
  },
}

export function WorkRegistration({ service }: { service: WorkService }) {
  const { setup, docs } = services[service]
  const prefix = 'OPENDAWN_' + service.toUpperCase()
  return (
    <details className="dp-instructions dp-formats">
      <summary>Set up {catalog[service].title} sign-in</summary>
      <p>{setup}</p>
      <p>
        {service === 'hubspot' || service === 'calendly'
          ? 'Register this callback for local testing. In production, redirect the browser here from your HTTPS endpoint.'
          : 'Register this local callback for OpenDawn on this computer.'}
      </p>
      <code className="selectable">{workCallback(service, Number(window.location.port))}</code>
      <p>
        Set <code>{prefix}_CLIENT_ID</code>
        {service !== 'slack' && service !== 'calendly' && (
          <>
            {' '}
            and <code>{prefix}_CLIENT_SECRET</code>
          </>
        )}{' '}
        in OpenDawn’s private <code>.env</code>, then restart the app. Source builds use the checkout root.
        The packaged Mac app uses <code>~/Library/Application Support/OpenDawn/</code>.
      </p>
      <a href={docs} target="_blank" rel="noreferrer">
        {catalog[service].title} registration guide <ArrowSquareOut size={14} />
      </a>
    </details>
  )
}

type Ready = Extract<WorkSignInStatus, { status: 'ready' }>
interface Attempt {
  controller: AbortController
  handle?: string
  expiry?: number
  timer?: number
}

function dispose(attempt: Attempt) {
  window.clearTimeout(attempt.timer)
  window.clearTimeout(attempt.expiry)
  attempt.controller.abort()
  if (attempt.handle) {
    void request('/connectors/work/oauth/cancel', { handle: attempt.handle }).catch(() => {})
    attempt.handle = undefined
  }
}

export function WorkOAuth({
  service,
  select,
  manual,
  briefs,
  resetBriefs,
  children,
}: {
  service: WorkService
  select: (id: string) => void
  manual: () => void
  briefs: boolean
  resetBriefs: () => void
  children: ReactNode
}) {
  const { notice, refresh } = useApp()
  const title = catalog[service].title
  const details = services[service]
  const [access, setAccess] = useState<WorkAccess | undefined>(
    service === 'slack' ? 'public' : service === 'hubspot' ? 'company' : undefined,
  )
  const [send, setSend] = useState(false)
  const [revision, setRevision] = useState(0)
  const [start, setStart] = useState<WorkSignIn & { access?: WorkAccess; send: boolean }>()
  const [waiting, setWaiting] = useState(false)
  const [ready, setReady] = useState<Ready>()
  const [query, setQuery] = useState('')
  const [choice, setChoice] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const active = useRef<Attempt | null>(null)

  function restart() {
    if (active.current) dispose(active.current)
    setRevision((v) => v + 1)
    setSend(false)
    resetBriefs()
    setStart(undefined)
    setReady(undefined)
    setWaiting(false)
    setBusy(false)
    setError('')
    setChoice('')
    setQuery('')
  }

  useEffect(() => {
    // The Mac web view opens only genuine link clicks in the system browser. Prepare the URL locally.
    const attempt: Attempt = { controller: new AbortController() }
    active.current = attempt
    setStart(undefined)
    setError('')
    void request<WorkSignIn>('/connectors/work/oauth/start', { service, access, send })
      .then((signIn) => {
        attempt.handle = signIn.handle
        if (attempt.controller.signal.aborted) return dispose(attempt)
        const url = new URL(signIn.url)
        if (url.origin + url.pathname !== details.url || url.username || url.password || url.hash)
          throw new Error('Could not verify the sign-in page.')
        setStart({ ...signIn, access, send })
        attempt.expiry = window.setTimeout(
          () => {
            dispose(attempt)
            resetBriefs()
            setStart(undefined)
            setReady(undefined)
            setQuery('')
            setChoice('')
            setWaiting(false)
            setBusy(false)
            setError('This sign-in expired. Start again.')
          },
          Math.max(0, signIn.expiresAt - Date.now()),
        )
      })
      .catch((cause) => {
        if (!attempt.controller.signal.aborted) {
          dispose(attempt)
          setError(cause instanceof Error ? cause.message : 'Could not start sign-in.')
        }
      })
    return () => dispose(attempt)
  }, [service, details.url, access, send, revision])

  async function poll(load?: 'more' | 'reload') {
    const attempt = active.current
    if (!attempt?.handle || attempt.controller.signal.aborted) return
    const { signal } = attempt.controller
    setError('')
    if (load) setBusy(true)
    try {
      const result = await request<WorkSignInStatus>(
        '/connectors/work/oauth/poll',
        { handle: attempt.handle, load },
        'POST',
        signal,
      )
      if (signal.aborted) return
      if (result.status === 'waiting') {
        attempt.timer = window.setTimeout(() => void poll(), 1200)
        return
      }
      setWaiting(false)
      setReady(result)
      if (service === 'calendly') setChoice(result.choices[0]?.id || '')
      else if (load === 'reload') setChoice('')
    } catch (cause) {
      if (signal.aborted) return
      setError(cause instanceof Error ? cause.message : 'Could not finish sign-in.')
      if (!load) {
        dispose(attempt)
        setWaiting(false)
        setStart(undefined)
      }
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }

  function openSignIn() {
    const attempt = active.current
    if (waiting || !attempt?.handle) return
    setWaiting(true)
    attempt.timer = window.setTimeout(() => void poll(), 750)
  }

  async function confirm() {
    const attempt = active.current
    if (!attempt?.handle || !choice || busy) return
    const { signal } = attempt.controller
    setBusy(true)
    setError('')
    try {
      const connection = await request<Connector>(
        '/connectors/work/oauth/confirm',
        { handle: attempt.handle, choice, briefs },
        'POST',
        signal,
      )
      attempt.handle = undefined
      window.clearTimeout(attempt.expiry)
      await refresh()
      if (signal.aborted) return
      select(connection.id)
      notice(connection.name + ' connected')
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not connect this source.')
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }

  const choices = ready?.choices.filter((item) => includesQuery(query, item.label, item.id))
  return (
    <section className="dp-connect" aria-busy={busy}>
      <fieldset disabled={busy}>
        {!ready ? (
          <>
            {!waiting && service === 'slack' && (
              <Segments<WorkAccess>
                label="Channel type"
                value={access!}
                choices={[
                  { value: 'public', label: 'Public channels' },
                  { value: 'private', label: 'Private channels' },
                ]}
                onChange={(type) => {
                  setAccess(type)
                  setSend(false)
                }}
              />
            )}
            {!waiting && service === 'hubspot' && (
              <Segments<WorkAccess>
                label="Record type"
                value={access!}
                choices={[
                  { value: 'company', label: 'Companies' },
                  { value: 'deal', label: 'Deals' },
                ]}
                onChange={setAccess}
              />
            )}
            <div className="dp-group">
              <div className="dp-row">
                <div className="dp-fill">
                  <span>{send ? 'Read and send with approval' : 'Read only'}</span>
                  <small>{details.consent}</small>
                </div>
              </div>
              {service === 'slack' && !waiting && (
                <div className="dp-row">
                  <div className="dp-fill">
                    <span>Send as me</span>
                    <small>
                      Slack grants permission to post as you. OpenDawn limits posting to your chosen channel and
                      asks before every message.
                    </small>
                  </div>
                  <Switch value={send} label="Send as me" onChange={setSend} />
                </div>
              )}
            </div>
            {waiting && (
              <p role="status" className="form-note">
                Waiting for {title}. Approve in your browser, then return here to finish.
              </p>
            )}
          </>
        ) : (
          <>
            <div className="dp-group">
              <div className="dp-row">
                <div className="dp-fill">
                  <span className="selectable">{service === 'calendly' ? choice : ready.account}</span>
                  <small>{send ? 'Read and send as you after approval' : 'Read only'}</small>
                </div>
              </div>
              {children}
            </div>
            {service !== 'calendly' && (
              <>
                {ready.choices.length > 10 && (
                  <FilterBox
                    placeholder="Filter loaded results"
                    value={query}
                    onChange={(text) => {
                      setQuery(text)
                      setChoice('')
                    }}
                  />
                )}
                {!!choices?.length && (
                  <label className="field">
                    {details.item}
                    <select value={choice} onChange={(e) => setChoice(e.target.value)} aria-label={details.item}>
                      <option disabled value="">
                        Choose one
                      </option>
                      {choices.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.label}
                          {service === 'hubspot' && ' · #' + item.id}
                          {service === 'notion' && ' · ' + item.id.slice(-8)}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {!choices?.length && (
                  <p className="form-note" role="status">
                    {query ? 'No matching results.' : details.empty}
                  </p>
                )}
                {ready.truncated && (
                  <p className="form-note">
                    Only the first results are shown. Narrow access with the provider or use manual setup.
                  </p>
                )}
                <div className="dp-actions">
                  <button
                    className="text-btn"
                    type="button"
                    onClick={() => {
                      setQuery('')
                      void poll('reload')
                    }}
                  >
                    Refresh list
                  </button>
                  {ready.more && (
                    <button type="button" className="btn" onClick={() => void poll('more')}>
                      Load more
                    </button>
                  )}
                </div>
              </>
            )}
          </>
        )}
        <p className="form-note">
          OpenDawn stores credentials encrypted on this computer. Your selected model may receive excerpts.
        </p>
      </fieldset>
      {error && (
        <p className="form-note danger" role="alert">
          {error}
        </p>
      )}
      <div className="dp-actions">
        {ready || waiting ? (
          <button type="button" className="btn" onClick={restart}>
            Cancel
          </button>
        ) : (
          <button type="button" className="text-btn" onClick={manual}>
            {service === 'github' ? 'Public repository or token' : 'Use manual setup'}
          </button>
        )}
        {ready ? (
          <button type="button" className="btn primary" disabled={busy || !choice} onClick={confirm}>
            {busy && <CircleNotch size={15} className="spinning" />}
            Connect {title}
          </button>
        ) : start && start.access === access && start.send === send ? (
          <a className="btn primary" href={start.url} target="_blank" rel="noreferrer" onClick={openSignIn}>
            {waiting ? 'Open sign-in again' : 'Continue with ' + title} <ArrowSquareOut size={15} />
          </a>
        ) : error ? (
          <button type="button" className="btn primary" onClick={restart}>
            Try again
          </button>
        ) : (
          <button type="button" className="btn primary" disabled>
            Preparing sign-in…
          </button>
        )}
      </div>
    </section>
  )
}
