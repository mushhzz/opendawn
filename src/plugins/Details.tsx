import { useState, type FormEvent, type ReactNode } from 'react'
import {
  ArrowSquareOut,
  CaretRight,
  CircleNotch,
  Copy,
  EnvelopeSimple,
  FilePlus,
  CalendarPlus,
  ListChecks,
  MagnifyingGlass,
  Plus,
  TerminalWindow,
} from '@phosphor-icons/react'
import type { AppleService, Connector, GoogleAccess, GoogleService } from '../../shared/connectors.ts'
import { copyText, FilterBox, IconButton, Submit, Switch } from '../ui.tsx'
import { FolderPicker, useFolderPath } from '../FolderPicker.tsx'
import { useApp } from '../workspace.tsx'
import {
  accessLabel,
  catalog,
  googleServices,
  iconFor,
  includesQuery,
  toggleService,
  type Plugin,
} from './registry.ts'
import { PluginMark } from './Marks.tsx'
import { workService } from '../../shared/connectors.ts'
import { WorkAccess, WorkSetup } from './Work.tsx'
import { MicrosoftSetup } from './Microsoft.tsx'
import { nativeApple } from './apple.ts'

type Select = (id: string) => void

function FilePath({ path }: { path: string }) {
  const { notice } = useApp()
  return (
    <div className="dp-path">
      <code className="selectable">{path}</code>
      <IconButton icon={Copy} size={17} label="Copy folder path" onClick={() => copyText(path, notice)} />
    </div>
  )
}

function Formats() {
  const {
    data: { options },
  } = useApp()
  return (
    <details className="dp-formats">
      <summary>Supported file types</summary>
      <p>Read {options.folderExtensions.join(', ')}</p>
      <p>Create with approval {options.writableExtensions.join(', ')}</p>
    </details>
  )
}

function ConnectForm({
  children,
  onSubmit,
  disabled,
  label,
}: {
  children: ReactNode
  onSubmit: () => Promise<unknown>
  disabled: boolean
  label: string
}) {
  const [working, setWorking] = useState(false)
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (disabled || working) return
    setWorking(true)
    try {
      await onSubmit()
    } finally {
      setWorking(false)
    }
  }
  return (
    <form className="dp-connect" onSubmit={submit} autoComplete="off" aria-busy={working}>
      <fieldset disabled={working}>{children}</fieldset>
      <div className="dp-actions">
        <button type="submit" className="btn primary" disabled={disabled || working}>
          {working && <CircleNotch size={15} className="spinning" />}
          {label}
        </button>
      </div>
    </form>
  )
}

function LocalSetup({ builtin, select }: { builtin?: Connector['builtin']; select: Select }) {
  const {
    data: { options },
    mutate,
    notice,
  } = useApp()
  const field = useFolderPath()
  const { path, choosing } = field
  const connect = async () => {
    const result = await mutate<Connector>('/connectors/folder', builtin ? { builtin } : { path: path.trim() })
    if (result) {
      select(result.id)
      notice(result.name + ' connected')
    }
  }
  const label = builtin === 'inbox' ? 'Connect inbox' : builtin === 'examples' ? 'Add examples' : 'Connect folder'
  return (
    <ConnectForm label={label} disabled={!builtin && (choosing || !path.trim())} onSubmit={connect}>
      {builtin ? (
        <>
          <p>
            {builtin === 'inbox'
              ? 'Add documents, .eml messages and .ics calendars here. OpenDawn reads this folder when you search or request a briefing.'
              : 'Add a sample workshop invitation, a venue quote and launch notes. Disconnect Examples any time to leave these files out of briefings.'}
          </p>
          <FilePath path={builtin === 'inbox' ? options.inboxPath : options.examplesPath} />
        </>
      ) : (
        <FolderPicker purpose="plugin" field={field} />
      )}
      <Formats />
      <p className="form-note">
        Choose files you’re comfortable sharing with your selected model. Creating a new file requires approval.
      </p>
    </ConnectForm>
  )
}

function McpSetup({ select }: { select: Select }) {
  const {
    data: { options },
    mutate,
    notice,
  } = useApp()
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [token, setToken] = useState('')
  async function connect() {
    const result = await mutate<Connector>('/connectors/mcp', {
      name: name.trim(),
      url: url.trim(),
      token: token.trim() || undefined,
    })
    if (result) {
      setToken('')
      select(result.id)
      notice(result.name + ' connected')
    }
  }
  return (
    <ConnectForm label="Connect server" onSubmit={connect} disabled={!name.trim() || !url.trim()}>
      <label className="field">
        Name
        <input
          required
          maxLength={80}
          placeholder="Project tools"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label className="field">
        Server URL
        <input
          required
          type="url"
          inputMode="url"
          spellCheck={false}
          maxLength={2048}
          placeholder="http://127.0.0.1:8000/mcp"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <small>
          Use a local Streamable HTTP endpoint
          {options.mcpOrigins.length ? ' or a trusted origin listed below.' : '.'}
        </small>
      </label>
      <label className="field">
        Bearer token (optional)
        <input
          type="password"
          autoComplete="new-password"
          spellCheck={false}
          maxLength={8192}
          placeholder="Paste token"
          value={token}
          onChange={(e) => setToken(e.target.value)}
        />
      </label>
      <details className="dp-formats">
        <summary>Trusted remote servers</summary>
        <p>
          To allow a remote server, set <code>OPENDAWN_MCP_ORIGINS</code> to its HTTPS origin and restart OpenDawn.
          Separate multiple origins with commas.
        </p>
        {!!options.mcpOrigins.length && <p className="selectable">{options.mcpOrigins.join(', ')}</p>}
      </details>
      <p className="form-note">
        Only connect a server you trust. OpenDawn reads the list of tools when you connect. Each call needs your
        approval.
      </p>
    </ConnectForm>
  )
}

function GoogleSetup({
  initial,
  account,
  cancel,
}: {
  initial: GoogleAccess
  account?: string
  cancel?: () => void
}) {
  const {
    data: { options },
    mutate,
    notice,
  } = useApp()
  const [access, setAccess] = useState<GoogleAccess>(initial)
  const configured = options.googleConfigured
  async function authorize() {
    if (!configured || !access.services.length) return
    const result = await mutate<{ url: string }>('/connectors/google', access)
    if (!result) return
    try {
      const url = new URL(result.url)
      if (
        url.origin !== 'https://accounts.google.com' ||
        url.pathname !== '/o/oauth2/v2/auth' ||
        url.username ||
        url.password
      )
        throw new Error()
      location.assign(url.href)
    } catch {
      notice('Couldn’t open Google sign-in. Check the desktop OAuth configuration.')
    }
  }
  const descriptions: Record<GoogleService, string> = {
    gmail: 'Search and read emails',
    drive: 'Find and read files',
    calendar: 'Read events on your primary calendar',
  }
  return (
    <section className="dp-google-form">
      {!configured && (
        <div className="dp-instructions">
          <h3>Set up Google access</h3>
          <ol>
            <li>Enable the APIs you need in Google Cloud. Create an OAuth client for a desktop app.</li>
            <li>
              Add <code>OPENDAWN_GOOGLE_CLIENT_ID</code> and <code>OPENDAWN_GOOGLE_CLIENT_SECRET</code> to the server’s{' '}
              <code>.env</code> file.
            </li>
            <li>Restart OpenDawn, choose your services and sign in.</li>
          </ol>
          <a
            href="https://developers.google.com/identity/protocols/oauth2/native-app"
            target="_blank"
            rel="noreferrer"
          >
            Google’s setup guide <ArrowSquareOut size={14} />
          </a>
        </div>
      )}
      <h3>{account ? 'Access for ' + account : 'Choose services'}</h3>
      <div className="dp-group">
        {googleServices.map((service) => {
          const enabled = access.services.includes(service)
          const title = catalog[service].title
          return (
            <div key={service}>
              <div className="dp-row">
                <PluginMark name={service} />
                <div className="dp-fill">
                  <span>{title}</span>
                  <small>{descriptions[service]}</small>
                </div>
                <Switch label={title} value={enabled} onChange={() => setAccess(toggleService(access, service))} />
              </div>
              {enabled && service !== 'drive' && (
                <div className="dp-row dp-subswitch">
                  {service === 'gmail' ? (
                    <>
                      <span>Allow sending reviewed emails</span>
                      <Switch
                        label="Send email"
                        value={!!access.sendMail}
                        onChange={(sendMail) => setAccess({ ...access, sendMail })}
                      />
                    </>
                  ) : (
                    <>
                      <span>Allow creating reviewed events</span>
                      <Switch
                        label="Create events"
                        value={!!access.createEvents}
                        onChange={(createEvents) => setAccess({ ...access, createEvents })}
                      />
                    </>
                  )}
                </div>
              )}
              {enabled && service === 'gmail' && (
                <div className="dp-row dp-subswitch">
                  <span>Allow reviewed archive and restore</span>
                  <Switch
                    label="Archive and restore Gmail messages"
                    value={!!access.modifyInbox}
                    onChange={(modifyInbox) => setAccess({ ...access, modifyInbox })}
                  />
                </div>
              )}
            </div>
          )
        })}
      </div>
      {access.modifyInbox && (
        <p className="form-note">
          Google’s permission to change the Inbox label also allows composing, sending and moving mail to Trash.
          OpenDawn uses this switch only to archive or restore one message you review in Inbox. Sending requires the
          separate email switch and your approval.
        </p>
      )}
      <p className="form-note">
        Each email and event needs your approval. Signing in again with the same address replaces the previous
        permissions in OpenDawn.
      </p>
      <div className="dp-actions">
        {cancel && (
          <button className="btn" onClick={cancel}>
            Cancel
          </button>
        )}
        <Submit disabled={!configured || !access.services.length} onClick={authorize}>
          <PluginMark name="google" />
          Continue with Google
        </Submit>
      </div>
    </section>
  )
}

function AppleSetup({
  service,
  select,
  reconnect = false,
}: {
  service: AppleService
  select: Select
  reconnect?: boolean
}) {
  const {
    refresh,
    notice,
    data: { options },
  } = useApp()
  const [error, setError] = useState('')
  const bridge = nativeApple()
  const name = service === 'calendar' ? 'Calendar' : 'Reminders'
  const offline =
    'Reload the Mac app with Command-R. If it still can’t attach, quit OpenDawn, stop the standalone server and reopen the app from this project.'
  const denied =
    'Allow OpenDawn in System Settings → Privacy & Security → ' +
    (service === 'calendar' ? 'Calendars' : 'Reminders') +
    ', then try again.'
  if (!bridge)
    return (
      <p className="dp-instructions">
        Open the OpenDawn app on your Mac to connect Apple {name}. Permission requests are only available in the
        app.
      </p>
    )
  async function connect() {
    if (!bridge) return
    setError('')
    try {
      const result = await bridge.postMessage({ action: 'connect', service })
      if (result.status === 'connected') {
        await refresh()
        select(result.connectorId)
        notice('Apple ' + name + ' connected')
      } else if (result.status === 'denied') setError(denied)
      else if (result.status === 'offline') setError(offline)
      else if (result.status === 'failed')
        setError('Couldn’t save this connection. Check for an unused plugin to disconnect, then try again.')
    } catch {
      setError(offline)
    }
  }
  return (
    <ConnectForm label={reconnect ? 'Reconnect' : 'Connect Apple ' + name} disabled={false} onSubmit={connect}>
      <div className="dp-group">
        <div className="dp-row">
          <PluginMark name={service === 'calendar' ? 'apple-calendar' : 'apple-reminders'} />
          <div className="dp-fill">
            <span>{service === 'calendar' ? 'Calendar events' : 'Incomplete reminders'}</span>
            <small>
              {service === 'calendar'
                ? 'Titles, times, locations and notes'
                : 'Titles, due dates, lists and notes'}
            </small>
          </div>
          <small>Read only</small>
        </div>
      </div>
      <div className="dp-apple-note">
        <p>
          <strong>macOS requires Full Access to read {name}.</strong> Connecting starts in read-only mode. You can
          enable creation separately after connecting.
        </p>
        <p>
          While the Mac app is open, searches and briefings can use these records. Relevant details may be sent to
          your selected model. Choose a local model to keep them on this Mac.
        </p>
      </div>
      {(error || !options.appleAvailable || reconnect) && (
        <p role="alert" className="form-note">
          {error || (!options.appleAvailable ? offline : denied)}
        </p>
      )}
    </ConnectForm>
  )
}

export function Setup({ plugin, select }: { plugin: Plugin; select: Select }) {
  const key = plugin.key
  return (
    <>
      <header className="dp-hero">
        <PluginMark name={key} />
        <h2>{plugin.title}</h2>
        <p>{plugin.summary}</p>
      </header>
      {key === 'mcp' ? (
        <McpSetup select={select} />
      ) : key === 'microsoft' ? (
        <MicrosoftSetup select={select} />
      ) : workService(key) ? (
        <WorkSetup service={key} select={select} />
      ) : key === 'apple-calendar' || key === 'apple-reminders' ? (
        <AppleSetup service={key === 'apple-calendar' ? 'calendar' : 'reminders'} select={select} />
      ) : key === 'inbox' || key === 'examples' || key === 'folder' ? (
        <LocalSetup builtin={key === 'folder' ? undefined : key} select={select} />
      ) : (
        <GoogleSetup initial={{ services: [key] }} />
      )}
    </>
  )
}

function ToolList({ connector }: { connector: Connector }) {
  const { open } = useApp()
  const [query, setQuery] = useState('')
  const tools = connector.tools || []
  const matches = tools.filter((t) => includesQuery(query, t.name, t.description))
  return (
    <section>
      <h3>Tools ({tools.length})</h3>
      {tools.length > 5 && <FilterBox value={query} onChange={setQuery} placeholder="Find a tool" />}
      <div className="dp-group">
        {matches.map((tool) => (
          <button
            key={tool.name}
            className="dp-row dp-tool-row"
            onClick={() => open({ name: 'review', type: 'call_tool', connector: connector.id, tool: tool.name })}
          >
            <TerminalWindow size={18} />
            <span className="dp-fill">
              <span>{tool.name}</span>
              {tool.description && <small>{tool.description}</small>}
            </span>
            <CaretRight />
          </button>
        ))}
        {!matches.length && (
          <p className="dp-row">{tools.length ? 'No matching tools.' : 'This server advertised no tools.'}</p>
        )}
      </div>
      <p className="form-note">
        Select a tool to edit its arguments and prepare a review. Each call needs your approval.
      </p>
    </section>
  )
}

function GoogleAccount({ connector }: { connector: Connector }) {
  const [editing, setEditing] = useState<'add' | 'edit'>()
  const access = connector.google!
  if (editing)
    return (
      <GoogleSetup
        initial={editing === 'edit' ? access : { services: [...access.services] }}
        account={editing === 'edit' ? connector.name : undefined}
        cancel={() => setEditing(undefined)}
      />
    )
  return (
    <section>
      <h3>Account</h3>
      <div className="dp-group">
        <div className="dp-row">
          <span className="dp-fill selectable">{connector.name}</span>
          <span className="dp-status">Connected</span>
        </div>
        {access.services.map((service) => (
          <div className="dp-row" key={service}>
            <PluginMark name={service} />
            <span className="dp-fill">{catalog[service].title}</span>
            <small>
              {service === 'gmail'
                ? [
                    'Read',
                    ...(access.sendMail ? ['send'] : []),
                    ...(access.modifyInbox ? ['archive and restore'] : []),
                  ].join(' · ')
                : service === 'calendar' && access.createEvents
                  ? 'Read and create'
                  : 'Read only'}
            </small>
          </div>
        ))}
      </div>
      <div className="dp-actions">
        <button className="btn" onClick={() => setEditing('add')}>
          <Plus />
          Add another account
        </button>
        <button className="btn" onClick={() => setEditing('edit')}>
          Edit permissions
        </button>
      </div>
    </section>
  )
}

function AppleCreation({ connector }: { connector: Connector }) {
  const { refresh } = useApp()
  const bridge = nativeApple()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const calendar = connector.apple === 'calendar'
  const noun = calendar ? 'event' : 'reminder'
  const target = calendar ? 'calendar' : 'reminder list'
  async function toggle(on: boolean) {
    if (!bridge || !connector.apple || busy) return
    setError('')
    setBusy(true)
    try {
      const result = await bridge.postMessage({
        action: on ? 'allowCreation' : 'disableCreation',
        service: connector.apple,
        connectorId: connector.id,
      })
      if (result.status === 'unavailable')
        setError('Choose a writable default ' + target + ' on your Mac, then try again.')
      else if (result.status === 'denied')
        setError('Check OpenDawn’s access in System Settings → Privacy & Security.')
      else if (result.status === 'offline' || result.status === 'failed')
        setError('Reload the Mac app and try again.')
      await refresh()
    } catch {
      setError('Reload the Mac app and try again.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section>
      <h3>Access on this Mac</h3>
      <div className="dp-group">
        <div className="dp-row">
          <div className="dp-fill">
            <span>Allow {noun} creation</span>
            <small>{connector.appleDestination || 'Read only until you turn this on'}</small>
          </div>
          <Switch
            label={'Allow ' + noun + ' creation'}
            value={!!connector.appleDestination}
            disabled={!bridge || busy}
            onChange={toggle}
          />
        </div>
      </div>
      {error && (
        <p className="form-note danger" role="alert">
          {error}
        </p>
      )}
      <p className="form-note">
        {bridge
          ? 'Each new ' +
            noun +
            ' needs a review in chat and a final confirmation on this Mac. Quitting the app turns creation off.'
          : 'Use the Mac app to change creation access and confirm each item.'}{' '}
        {calendar && 'OpenDawn can’t invite guests. '}
        For an unchanged local {noun} created this session, open its source to review a one-time reschedule or
        deletion.
      </p>
    </section>
  )
}

const draftActions = {
  send_email: { icon: EnvelopeSimple, label: 'Draft email' },
  create_event: { icon: CalendarPlus, label: 'Create event' },
  create_reminder: { icon: ListChecks, label: 'Create reminder' },
  create_file: { icon: FilePlus, label: 'Create file' },
}

export function Connection({ connector, removed }: { connector: Connector; removed: () => void }) {
  const { open, mutate, notice } = useApp()
  const [confirming, setConfirming] = useState(false)
  const icon = iconFor(connector)
  const inactive = connector.apple && connector.appleStatus !== 'connected'
  const title = connector.kind === 'google' ? (icon === 'google' ? 'Google' : catalog[icon].title) : connector.name
  const summary =
    connector.kind === 'mcp'
      ? accessLabel(connector)
      : icon === 'google'
        ? accessLabel(connector)
        : catalog[icon].summary
  async function disconnect() {
    if (await mutate('/connectors/' + encodeURIComponent(connector.id), {}, 'DELETE')) {
      notice(connector.name + ' disconnected')
      removed()
    }
  }
  return (
    <>
      <header className="dp-hero">
        <PluginMark name={icon} />
        <h2>{title}</h2>
        <span>
          {inactive ? (connector.appleStatus === 'denied' ? 'Permission needed' : 'Mac app offline') : 'Connected'}
        </span>
        <p>{summary}</p>
      </header>
      {inactive && connector.apple && (
        <AppleSetup
          service={connector.apple}
          reconnect
          select={() => open({ name: 'plugins', id: connector.id })}
        />
      )}
      <div className="dp-group">
        {!inactive && (
          <button className="dp-row" onClick={() => open({ name: 'sources', id: connector.id })}>
            <MagnifyingGlass size={17} />
            <span className="dp-fill">Browse sources</span>
            <CaretRight size={15} />
          </button>
        )}
        {connector.actions.map((type) => {
          if (type === 'call_tool') return null
          const { icon: Icon, label } = draftActions[type]
          return (
            <button
              key={type}
              className="dp-row"
              onClick={() => open({ name: 'review', type, connector: connector.id })}
            >
              <Icon size={17} />
              <span className="dp-fill">{label}</span>
              <CaretRight size={15} />
            </button>
          )
        })}
        {!confirming ? (
          <button className="dp-row" onClick={() => setConfirming(true)}>
            Disconnect
          </button>
        ) : (
          <section className="dp-confirm">
            <strong>Disconnect {connector.name}?</strong>
            <p>
              {connector.kind === 'google'
                ? 'OpenDawn will remove local access to every service for this account. You can revoke the Google grant separately in your Google Account.'
                : connector.work
                  ? 'OpenDawn will stop reading this source and remove its local credential. Revoke any provider access separately.'
                  : connector.kind === 'folder'
                    ? 'OpenDawn will stop reading this folder. Your files stay on this computer.'
                    : connector.apple
                      ? 'OpenDawn will stop reading this service and turn off creation. You can revoke the macOS permission separately in System Settings → Privacy & Security.'
                      : 'OpenDawn will forget this server and its stored token.'}{' '}
              Saved conversations remain available.
            </p>
            <div className="dp-actions">
              <button className="btn" onClick={() => setConfirming(false)}>
                Cancel
              </button>
              <Submit className="btn destructive" onClick={disconnect}>
                Disconnect
              </Submit>
            </div>
          </section>
        )}
      </div>
      {connector.kind === 'folder' && connector.path && (
        <section>
          <h3>Folder location</h3>
          <FilePath path={connector.path} />
          <p className="form-note">
            Add files here and refresh Sources to see changes.{' '}
            {connector.builtin === 'examples' ? 'These examples are sample data.' : ''}
          </p>
          <Formats />
        </section>
      )}
      {connector.work && <WorkAccess connector={connector} />}
      {connector.google && <GoogleAccount connector={connector} />}
      {connector.apple && !inactive && <AppleCreation connector={connector} />}
      {connector.kind === 'mcp' && <ToolList connector={connector} />}
    </>
  )
}
