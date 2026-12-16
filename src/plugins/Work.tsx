import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowSquareOut, CircleNotch } from '@phosphor-icons/react'
import { workService, type Connector, type WorkService } from '../../shared/connectors.ts'
import { Switch } from '../ui.tsx'
import { request, useApp } from '../workspace.tsx'
import { catalog } from './registry.ts'
import { WorkOAuth, WorkRegistration } from './WorkOAuth.tsx'

const services = {
  github: {
    target: 'Repository',
    placeholder: 'owner/repository',
    token: 'Fine-grained token (optional)',
    example: 'github_pat_…',
    hint: 'Public repositories work without a token. For private access, limit a fine-grained token to this repository with read access to Issues and Pull requests.',
    docs: 'https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens',
    coverage:
      'Search up to 100 recently updated issues and pull requests. OpenDawn reads titles, descriptions, labels and status. Code, diffs and comments are excluded.',
  },
  slack: {
    target: 'Channel ID',
    placeholder: 'C01234ABCDE',
    token: 'Slack bot token',
    example: 'xoxb-…',
    hint: 'Invite your workspace’s Slack app to this channel. Give the bot channels:read and channels:history for public channels or groups:read and groups:history for private channels. Find the ID in channel details.',
    docs: 'https://docs.slack.dev/reference/methods/conversations.history/',
    coverage:
      'Search up to 100 recent channel messages, subject to Slack limits. OpenDawn skips direct messages, attachment contents and thread history.',
  },
  hubspot: {
    target: 'Company or deal link',
    placeholder: 'https://app.hubspot.com/contacts/…/record/…',
    token: 'HubSpot service key',
    example: 'pat-…',
    hint: 'Open Development → Keys → Service keys in HubSpot. Create a key with only crm.objects.companies.read or crm.objects.deals.read for the record type you need. Copy the company or deal URL from your browser.',
    docs: 'https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/account-service-keys',
    coverage:
      'See company details or deal stage, pipeline and close date. After setup, OpenDawn reads only this record.',
  },
  calendly: {
    target: 'Calendly account email',
    placeholder: 'you@example.com',
    token: 'Calendly personal access token',
    example: 'Paste your token',
    hint: 'Open Developer tools → Personal access tokens in Calendly. Create a token with only users:read and scheduled_events:read. Use the email you sign in with.',
    docs: 'https://developer.calendly.com/docs/authentication/how-to-authenticate-with-personal-access-tokens',
    coverage:
      'See up to 100 active bookings you host. OpenDawn shows the name, time, duration and invitee count. Guest lists, private notes and meeting links are excluded.',
  },
  notion: {
    target: 'Page link or ID',
    placeholder: 'https://www.notion.so/…',
    token: 'Notion integration token',
    example: 'ntn_…',
    hint: 'Create an internal connection with Read content enabled. On the page you want to use, open the ••• menu and add the connection.',
    docs: 'https://developers.notion.com/guides/get-started/create-a-notion-integration',
    coverage:
      'Search the title and plain text from the first 100 top-level blocks. OpenDawn skips nested pages, files and linked databases.',
  },
}

export function BriefSwitch({
  value,
  disabled,
  onChange,
}: {
  value: boolean
  disabled?: boolean
  onChange: (value: boolean) => unknown
}) {
  return (
    <div className="dp-row">
      <div className="dp-fill">
        <span>Use in briefings and routines</span>
        <small>
          {value ? 'Includes automatic checks and meeting prep' : 'Only when you ask or browse sources'}
        </small>
      </div>
      <Switch label="Use in briefings and routines" value={value} disabled={disabled} onChange={onChange} />
    </div>
  )
}

export function WorkSetup({ service, select }: { service: WorkService; select: (id: string) => void }) {
  const {
    data: { options },
  } = useApp()
  const configured = options.workOAuth?.includes(service)
  const [manual, setManual] = useState(false)
  const [briefs, setBriefs] = useState(false)
  if (configured && !manual) {
    return (
      <WorkOAuth
        service={service}
        select={select}
        briefs={briefs}
        resetBriefs={() => setBriefs(false)}
        manual={() => {
          setBriefs(false)
          setManual(true)
        }}
      >
        <BriefSwitch value={briefs} onChange={setBriefs} />
      </WorkOAuth>
    )
  }
  return (
    <>
      {configured ? (
        <button type="button" className="btn" onClick={() => setManual(false)}>
          Back to {catalog[service].title} sign-in
        </button>
      ) : (
        <WorkRegistration service={service} />
      )}
      <ManualWorkSetup service={service} select={select} />
    </>
  )
}

function ManualWorkSetup({ service, select }: { service: WorkService; select: (id: string) => void }) {
  const { notice, refresh } = useApp()
  const details = services[service]
  const title = catalog[service].title
  const [target, setTarget] = useState('')
  const [token, setToken] = useState('')
  const [briefs, setBriefs] = useState(false)
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  async function connect(event: FormEvent) {
    event.preventDefault()
    if (pending.current || !target.trim() || (!token.trim() && service !== 'github')) return
    const operation = new AbortController()
    pending.current = operation
    setWorking(true)
    setError('')
    try {
      const connection = await request<Connector>(
        '/connectors/work',
        {
          service,
          target: target.trim(),
          token: token.trim() || undefined,
          briefs,
        },
        'POST',
        operation.signal,
      )
      setToken('')
      await refresh()
      if (operation.signal.aborted) return
      select(connection.id)
      notice(connection.name + ' connected')
    } catch (cause) {
      if (!operation.signal.aborted)
        setError(cause instanceof Error ? cause.message : 'Couldn’t reach ' + title + '.')
    } finally {
      if (pending.current === operation) {
        pending.current = null
        setWorking(false)
      }
    }
  }
  return (
    <form className="dp-connect" onSubmit={connect} autoComplete="off" aria-busy={working}>
      <fieldset disabled={working}>
        <label className="field">
          {details.target}
          <input
            required
            type={service === 'calendly' ? 'email' : 'text'}
            maxLength={service === 'calendly' ? 254 : 2048}
            spellCheck={false}
            autoCapitalize="none"
            placeholder={details.placeholder}
            value={target}
            onChange={(e) => setTarget(e.target.value)}
          />
        </label>
        <label className="field">
          {details.token}
          <input
            type="password"
            autoComplete="new-password"
            autoCapitalize="none"
            spellCheck={false}
            required={service !== 'github'}
            maxLength={8192}
            placeholder={details.example}
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </label>
        <details className="dp-formats">
          <summary>Set up {title} access</summary>
          <p>{details.hint}</p>
          <a className="dp-link" target="_blank" rel="noreferrer" href={details.docs}>
            {title} instructions <ArrowSquareOut size={13} />
          </a>
        </details>
        <div className="dp-group">
          <div className="dp-row">
            <div className="dp-fill">
              <span>Read only</span>
              <small>{details.coverage}</small>
            </div>
          </div>
          <BriefSwitch value={briefs} onChange={setBriefs} />
        </div>
        <p className="form-note">
          OpenDawn stores tokens encrypted on this computer. Your selected model may receive excerpts. Choose a
          local model to keep them on this computer.
        </p>
      </fieldset>
      {error && (
        <p role="alert" className="form-note danger">
          {error}
        </p>
      )}
      <div className="dp-actions">
        {working && (
          <button type="button" className="btn" onClick={() => pending.current?.abort()}>
            Cancel
          </button>
        )}
        <button
          type="submit"
          className="btn primary"
          disabled={working || !target.trim() || (service !== 'github' && !token.trim())}
        >
          {working && <CircleNotch size={15} className="spinning" />}
          {working ? 'Checking access…' : 'Connect ' + title}
        </button>
      </div>
    </form>
  )
}

export function WorkAccess({ connector }: { connector: Connector }) {
  const { mutate } = useApp()
  const [working, setWorking] = useState(false)
  if (!connector.work) return null
  const access = connector.work
  const details = workService(connector.kind) ? services[connector.kind] : undefined
  async function change(briefs: boolean) {
    if (working) return
    setWorking(true)
    try {
      await mutate('/connectors/work/' + encodeURIComponent(connector.id) + '/briefs', { briefs })
    } finally {
      setWorking(false)
    }
  }
  return (
    <section>
      <h3>{access.slackPosting ? 'Read and send with approval' : 'Read-only access'}</h3>
      <div className="dp-group">
        <div className="dp-row">
          <div className="dp-fill">
            <span className="selectable">{access.target}</span>
            {access.slackPosting && (
              <small>
                Send as {access.slackPosting.sender}. Every post needs approval. Disconnect and sign in again to
                change access.
              </small>
            )}
            {details && <small>{details.coverage}</small>}
            {connector.kind === 'microsoft' && (
              <small>
                {connector.sources.map((s) => (s === 'mail' ? 'Outlook Mail' : 'Outlook Calendar')).join(' and ')}.
                Disconnect and sign in again to change services.
              </small>
            )}
          </div>
        </div>
        <BriefSwitch value={access.briefs} disabled={working} onChange={change} />
      </div>
      <p className="form-note">
        OpenDawn may share relevant text with your selected model. Disconnecting stops future reads. Saved messages
        keep earlier excerpts.
      </p>
    </section>
  )
}
