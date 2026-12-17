import { useEffect, useRef, useState, type MouseEvent } from 'react'
import {
  ArrowSquareOut,
  CaretRight,
  CircleNotch,
  ShieldCheck,
  ChartBar,
  ChartLine,
  ChatCircleDots,
  Checks,
  CircleHalfTilt,
  CloudSun,
  FigmaLogo,
  Kanban,
  Layout,
  Lightning,
  ListChecks,
  NotionLogo,
  PaperPlaneTilt,
  Pulse,
  SquareLogo,
  StripeLogo,
  Table,
  Triangle,
  WarningDiamond,
  Waveform,
  type Icon,
} from '@phosphor-icons/react'
import { hostedMcp, type HostedMcp } from '../../shared/mcp-catalog.ts'
import type { McpSignIn, McpSignInRequest, McpSignInStatus } from '../../shared/mcp.ts'
import { request, useApp } from '../workspace.tsx'
import { includesQuery } from './registry.ts'
import './mcp.css'

const api = '/connectors/mcp/oauth/'
const cancel = (handle: string) => void request(api + 'cancel', { handle }).catch(() => {})
const message = (e: unknown) => (e instanceof Error ? e.message : 'Sign-in failed. Please try again.')
type Select = (id: string) => void
interface Attempt {
  stop: AbortController
  handle?: string
  expiry?: number
  timer?: number
}
function dispose(a: Attempt) {
  a.stop.abort()
  window.clearTimeout(a.expiry)
  window.clearTimeout(a.timer)
  if (a.handle) cancel(a.handle)
  a.handle = undefined
}

/** Preparing a single-use localhost link does not contact the provider.
 * The native Mac app opens the link only from a real user click. */
export function McpOAuth({
  input,
  label,
  select,
  onWaiting,
}: {
  input: McpSignInRequest
  label: string
  select: Select
  onWaiting?: (value: boolean) => void
}) {
  const { refresh, notice } = useApp()
  const [link, setLink] = useState('')
  const [waiting, setWaiting] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const active = useRef<Attempt | null>(null)
  const key = JSON.stringify(input)
  function fail(a: Attempt, cause: unknown) {
    if (a.stop.signal.aborted) return
    dispose(a)
    setWaiting(false)
    onWaiting?.(false)
    setLink('')
    setError(message(cause))
  }
  useEffect(() => {
    const a: Attempt = { stop: new AbortController() }
    active.current = a
    setLink('')
    setWaiting(false)
    setError('')
    const timer = window.setTimeout(async () => {
      try {
        const result = await request<McpSignIn>(api + 'offer', JSON.parse(key))
        if (a.stop.signal.aborted) return cancel(result.handle)
        a.handle = result.handle
        if (!/^\/api\/connectors\/mcp\/oauth\/launch\/[A-Za-z0-9_-]{43}$/.test(result.launch))
          throw new Error('Couldn’t verify the local sign-in link.')
        setLink(result.launch)
        a.expiry = window.setTimeout(
          () => fail(a, new Error('Sign-in expired. Please start again.')),
          Math.max(0, result.expiresAt - Date.now()),
        )
      } catch (cause) {
        fail(a, cause)
      }
    }, 150)
    return () => {
      window.clearTimeout(timer)
      dispose(a)
    }
  }, [key, revision])
  async function poll(a: Attempt) {
    const signal = a.stop.signal
    if (!a.handle || signal.aborted) return
    try {
      const result = await request<McpSignInStatus>(api + 'poll', { handle: a.handle }, 'POST', signal)
      if (signal.aborted) return
      if (result.status === 'waiting') {
        a.timer = window.setTimeout(() => void poll(a), 1000)
        return
      }
      a.handle = undefined
      window.clearTimeout(a.expiry)
      await refresh()
      if (!signal.aborted) {
        setWaiting(false)
        onWaiting?.(false)
        select(result.id)
        notice(result.name + ' connected')
      }
    } catch (cause) {
      fail(a, cause)
    }
  }
  function start(event: MouseEvent<HTMLAnchorElement>) {
    const a = active.current
    if (!a?.handle || waiting || !event.isTrusted || event.altKey || event.button !== 0) {
      event.preventDefault()
      return
    }
    setWaiting(true)
    onWaiting?.(true)
    void request(api + 'activate', { handle: a.handle }, 'POST', a.stop.signal)
      .then(() => poll(a))
      .catch((cause) => fail(a, cause))
  }
  function restart() {
    if (active.current) dispose(active.current)
    setWaiting(false)
    onWaiting?.(false)
    setRevision((v) => v + 1)
  }
  return (
    <div className="dp-oauth-action">
      {error && (
        <p role="alert" className="form-note danger">
          {error}
        </p>
      )}
      {waiting && (
        <p role="status" className="form-note">
          Finish signing in using your browser. Keep this page open while OpenDawn loads the tool list.
        </p>
      )}
      {error || waiting ? (
        <button className="btn" type="button" onClick={restart}>
          {waiting ? 'Cancel sign-in' : 'Try again'}
        </button>
      ) : link ? (
        <a className="btn primary" rel="noreferrer" target="_blank" href={link} onClick={start}>
          {label} <ArrowSquareOut size={16} aria-hidden />
        </a>
      ) : (
        <button type="button" className="btn primary" disabled>
          <CircleNotch size={16} className="spinning" />
          {label}
        </button>
      )}
    </div>
  )
}

export function hostedMatches(query: string) {
  return hostedMcp.filter((e) => includesQuery(query, e.name, e.description, 'MCP OAuth', new URL(e.url).hostname))
}
export function hostedPlugin(id?: string) {
  return hostedMcp.find((e) => id === 'oauth-' + e.id)
}

const marks: Record<string, [Icon, number]> = {
  airtable: [Table, 3],
  amplitude: [Pulse, 1],
  atlassian: [Kanban, 1],
  clickup: [Checks, 2],
  cloudflare: [CloudSun, 3],
  figma: [FigmaLogo, 2],
  granola: [Waveform, 5],
  intercom: [ChatCircleDots, 1],
  linear: [CircleHalfTilt, 1],
  mixpanel: [ChartLine, 2],
  notion: [NotionLogo, 4],
  posthog: [ChartBar, 3],
  resend: [PaperPlaneTilt, 4],
  sentry: [WarningDiamond, 2],
  square: [SquareLogo, 4],
  stripe: [StripeLogo, 1],
  supabase: [Lightning, 0],
  todoist: [ListChecks, 3],
  vercel: [Triangle, 4],
  webflow: [Layout, 1],
}
function ServiceMark({ provider }: { provider: HostedMcp }) {
  const [Mark, tone] = marks[provider.id] || [ShieldCheck, 0]
  return (
    <span className={'dp-mark dp-hosted-mark tone-' + tone} aria-hidden>
      <Mark weight={provider.id === 'vercel' ? 'fill' : 'duotone'} />
    </span>
  )
}

export function HostedList({
  providers,
  select,
  current,
}: {
  providers: HostedMcp[]
  select: Select
  current?: string
}) {
  const {
    data: { connectors, options },
  } = useApp()
  if (!providers.length) return null
  return (
    <section>
      <h3>Connect with OAuth</h3>
      <div className="dp-grid">
        {providers.map((provider) => {
          const key = 'oauth-' + provider.id
          const origin = new URL(provider.url).origin
          const blocked = options.mcpRestricted && !options.mcpOrigins.includes(origin)
          const existing = connectors.find((c) => c.kind === 'mcp' && c.origin === origin && c.oauth)
          return (
            <button
              key={key}
              className="dp-catalog-row"
              aria-current={current === key ? 'true' : undefined}
              onClick={() => select(key)}
            >
              <ServiceMark provider={provider} />
              <span className="dp-fill">
                <span className="truncate">
                  {provider.name}
                  {provider.id === 'notion' && ' MCP'}
                </span>
                <small className="truncate">
                  {blocked
                    ? 'Blocked by your allowlist'
                    : existing
                      ? 'Connected · ' + existing.name
                      : provider.description}
                </small>
              </span>
              <CaretRight size={16} aria-hidden />
            </button>
          )
        })}
      </div>
    </section>
  )
}

export function HostedSetup({ provider, select }: { provider: HostedMcp; select: Select }) {
  const {
    data: { connectors, options },
  } = useApp()
  const origin = new URL(provider.url).origin
  const blocked = options.mcpRestricted && !options.mcpOrigins.includes(origin)
  const existing = connectors.filter((c) => c.kind === 'mcp' && c.origin === origin)
  const [name, setName] = useState(provider.name)
  const [waiting, setWaiting] = useState(false)
  const taken = connectors.some((c) => c.kind === 'mcp' && c.name === name.trim())
  return (
    <>
      <header className="dp-hero">
        <ServiceMark provider={provider} />
        <h2>{provider.name}</h2>
        <p>{provider.description}</p>
      </header>
      <div className="dp-group">
        {existing.map((c) => (
          <button type="button" key={c.id} className="dp-row" onClick={() => select(c.id)}>
            <span className="dp-fill">
              <span>{c.name}</span>
              <small>Connected · {c.tools?.length || 0} tools</small>
            </span>
            <CaretRight size={16} />
          </button>
        ))}
        <div className="dp-row">
          <ShieldCheck size={22} aria-hidden />
          <span className="dp-fill">
            <span>Sign in with {provider.name}</span>
            <small>Review access in your browser. OpenDawn saves the tool list and asks before every call.</small>
          </span>
        </div>
        <div className="dp-row">
          <span className="dp-fill">
            <span>Hosted MCP server</span>
            <small className="selectable">{provider.url}</small>
          </span>
          <a className="btn" href={provider.doc} target="_blank" rel="noreferrer">
            Guide <ArrowSquareOut size={14} />
          </a>
        </div>
      </div>
      {blocked ? (
        <p role="alert" className="form-note danger">
          This server is outside your configured MCP allowlist.
        </p>
      ) : (
        <>
          {provider.scope ? (
            <p className="form-note">
              Requested access · <code>{provider.scope}</code>
            </p>
          ) : (
            <p className="form-note">{provider.name} will show the permissions it grants during sign-in.</p>
          )}
          {provider.scope && /send|write/i.test(provider.scope) && (
            <p className="form-note">
              This grant includes {provider.id === 'resend' ? 'email sending' : 'write access'}. Each action still
              needs your approval.
            </p>
          )}
          {(!!existing.length || taken || name !== provider.name) && (
            <label className="field">
              Connection name
              <input value={name} disabled={waiting} maxLength={80} onChange={(e) => setName(e.target.value)} />
              {taken && <small>Choose a different name for another connection.</small>}
            </label>
          )}
          {!taken && !!name.trim() && (
            <McpOAuth
              input={{ source: 'catalog', provider: provider.id, name: name.trim() }}
              label={'Continue with ' + provider.name}
              select={select}
              onWaiting={setWaiting}
            />
          )}
        </>
      )}
    </>
  )
}
