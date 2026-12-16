import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  ArrowLeft,
  CaretRight,
  CheckCircle,
  CircleNotch,
  Code,
  FileArrowUp,
  Globe,
  TerminalWindow,
} from '@phosphor-icons/react'
import type { Connector } from '../../shared/connectors.ts'
import type { McpCandidate, McpImport, McpPreview, McpScan } from '../../shared/mcp.ts'
import { Segments } from '../ui.tsx'
import { request, useApp } from '../workspace.tsx'
import { McpOAuth } from './McpOAuth.tsx'
import './mcp.css'

type Select = (id: string) => void
type Method = 'Server URL' | 'Local command' | 'Import'
const api = '/connectors/mcp'
const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Couldn’t connect. Try again.')
const discard = (batch: string) => void request(api + '/preview/' + batch, {}, 'DELETE').catch(() => {})
const Spinner = () => <CircleNotch size={16} className="spinning" aria-hidden />

export function McpSetup({ select }: { select: Select }) {
  const [method, setMethod] = useState<Method>('Server URL')
  return (
    <>
      <div className="dp-mcp-tabs">
        <Segments<Method>
          value={method}
          choices={['Server URL', 'Local command', 'Import']}
          onChange={setMethod}
          label="MCP setup"
        />
      </div>
      {method === 'Server URL' ? (
        <ServerUrl select={select} />
      ) : (
        <ImportServers key={method} local={method === 'Local command'} select={select} />
      )}
    </>
  )
}

function ServerUrl({ select }: { select: Select }) {
  const {
    data: { options },
    notice,
    refresh,
  } = useApp()
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [token, setToken] = useState('')
  const [trusted, setTrusted] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  let parsed: URL | undefined
  try {
    parsed = new URL(url.trim())
  } catch {
    /* incomplete input */
  }
  const local = parsed && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
  const remote =
    parsed?.protocol === 'https:' && !local && !options.mcpOrigins.includes(parsed.origin) ? parsed.origin : ''
  const blocked = !!(remote && options.mcpRestricted)
  const disabled = !name.trim() || !url.trim() || busy || blocked || !!(remote && trusted !== remote)
  const signIn =
    !disabled &&
    !token.trim() &&
    parsed?.protocol === 'https:' &&
    !local &&
    !parsed.username &&
    !parsed.password &&
    !/[?#]/.test(parsed.href)
  async function connect(e: FormEvent) {
    e.preventDefault()
    if (disabled || waiting || active.current) return
    const controller = (active.current = new AbortController())
    setBusy(true)
    setError('')
    try {
      const result = await request<Connector>(
        api,
        {
          name: name.trim(),
          url: url.trim(),
          token: token.trim() || undefined,
          trustedOrigin: remote || undefined,
        },
        'POST',
        controller.signal,
      )
      setToken('')
      await refresh()
      if (!controller.signal.aborted) {
        select(result.id)
        notice(result.name + ' connected')
      }
    } catch (e) {
      if (!controller.signal.aborted) setError(errorText(e))
    } finally {
      setBusy(false)
      active.current = null
    }
  }
  return (
    <form className="dp-connect" onSubmit={connect} autoComplete="off" aria-busy={busy || waiting}>
      <fieldset disabled={busy || waiting}>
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
            placeholder="https://example.com/mcp"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value)
              setTrusted('')
              setError('')
            }}
          />
          <small>Use Streamable HTTP over HTTPS or a local loopback address.</small>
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
        {blocked ? (
          <p role="alert" className="form-note danger">
            This origin isn’t in your configured MCP allowlist.
          </p>
        ) : (
          remote && (
            <label className="dp-mcp-trust">
              <input
                type="checkbox"
                checked={trusted === remote}
                onChange={(e) => setTrusted(e.target.checked ? remote : '')}
              />
              <span>
                Trust <strong>{remote}</strong> for this connection and share any supplied token with it.
              </span>
            </label>
          )
        )}
        {options.mcpRestricted && (
          <details className="dp-formats">
            <summary>Allowed remote servers</summary>
            <p className="selectable">{options.mcpOrigins.join(', ') || 'Only loopback servers are allowed.'}</p>
          </details>
        )}
        <p className="form-note">
          OpenDawn reads the tool list when you connect. Each tool call needs your approval.
        </p>
        {error && (
          <p className="form-note danger" role="alert">
            {error}
          </p>
        )}
      </fieldset>
      {signIn && (
        <McpOAuth
          input={{ source: 'custom', name: name.trim(), url: url.trim(), trustedOrigin: remote || undefined }}
          label="Sign in with OAuth"
          select={select}
          onWaiting={setWaiting}
        />
      )}
      <div className="dp-actions">
        {busy && (
          <button type="button" className="btn" onClick={() => active.current?.abort()}>
            Cancel
          </button>
        )}
        <button className={signIn ? 'btn' : 'btn primary'} type="submit" disabled={disabled || waiting}>
          {busy && <Spinner />}Connect server
        </button>
      </div>
    </form>
  )
}

function ImportServers({ local, select }: { local: boolean; select: Select }) {
  const [preview, setPreview] = useState<McpPreview>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [paste, setPaste] = useState('')
  const [name, setName] = useState('')
  const [command, setCommand] = useState('')
  const [args, setArgs] = useState('')
  const [env, setEnv] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const scanning = useRef<AbortController | null>(null)
  useEffect(() => () => scanning.current?.abort(), [])
  useEffect(
    () => () => {
      if (preview) discard(preview.batch)
    },
    [preview],
  )
  async function scan(input: McpScan | File) {
    if (scanning.current) return
    const controller = (scanning.current = new AbortController())
    setBusy(true)
    setError('')
    try {
      if (input instanceof File) {
        if (input.size > 4 * 1024 * 1024) throw new Error('Choose a configuration up to 4 MiB.')
        input = { source: 'custom', config: await input.text() }
      }
      const response = await request<McpPreview>(api + '/preview', input, 'POST', controller.signal)
      if (controller.signal.aborted) return discard(response.batch)
      if (!response.candidates.length)
        throw new Error('No MCP servers found. Choose a file containing mcpServers or mcp_servers.')
      setPreview(response)
      setPaste('')
    } catch (e) {
      if (!controller.signal.aborted) setError(errorText(e))
    } finally {
      scanning.current = null
      setBusy(false)
    }
  }
  function previewCommand(e: FormEvent) {
    e.preventDefault()
    const variables = env.split('\n').filter(Boolean)
    if (variables.some((v) => v.indexOf('=') < 1)) {
      setError('Use one NAME=value per line.')
      return
    }
    const definition = {
      command: command.trim(),
      args: args.split('\n').filter(Boolean),
      env: Object.fromEntries(variables.map((v) => [v.slice(0, v.indexOf('=')), v.slice(v.indexOf('=') + 1)])),
    }
    void scan({ source: 'custom', config: JSON.stringify(definition), name: name.trim() })
  }
  if (preview) return <ImportReview preview={preview} select={select} back={() => setPreview(undefined)} />
  return (
    <form
      className="dp-connect"
      onSubmit={
        local
          ? previewCommand
          : (e) => {
              e.preventDefault()
              void scan({ source: 'custom', config: paste })
            }
      }
      autoComplete="off"
      aria-busy={busy}
    >
      <fieldset disabled={busy}>
        {local ? (
          <>
            <label className="field">
              Name
              <input
                required
                maxLength={80}
                placeholder="Local tools"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="field">
              Executable
              <input
                required
                maxLength={1024}
                spellCheck={false}
                placeholder="npx, uvx or an absolute path"
                value={command}
                onChange={(e) => setCommand(e.target.value)}
              />
            </label>
            <label className="field">
              Arguments
              <textarea
                rows={3}
                spellCheck={false}
                placeholder={'-y\npackage-name'}
                value={args}
                onChange={(e) => setArgs(e.target.value)}
              />
              <small>One argument per line. OpenDawn passes them directly, without shell expansion.</small>
            </label>
            <details className="dp-formats">
              <summary>Environment variables</summary>
              <label className="field">
                One NAME=value per line
                <textarea
                  autoComplete="off"
                  spellCheck={false}
                  rows={3}
                  value={env}
                  onChange={(e) => setEnv(e.target.value)}
                />
              </label>
            </details>
            <p className="form-note">
              A local stdio server runs with your user permissions. Previewing won’t launch it.
            </p>
            <div className="dp-actions">
              <button className="btn primary" disabled={!name.trim() || !command.trim()}>
                Preview command
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="dp-group">
              <button type="button" className="dp-row" onClick={() => scan({ source: 'claude' })}>
                <TerminalWindow size={22} />
                <span className="dp-fill">
                  Claude Code<small>User and project entries in .claude.json</small>
                </span>
                <CaretRight />
              </button>
              <button type="button" className="dp-row" onClick={() => scan({ source: 'codex' })}>
                <Code size={22} />
                <span className="dp-fill">
                  Codex<small>MCP servers in config.toml</small>
                </span>
                <CaretRight />
              </button>
              <button type="button" className="dp-row" onClick={() => file.current?.click()}>
                <FileArrowUp size={22} />
                <span className="dp-fill">
                  Choose a file<small>JSON, .mcp.json or TOML</small>
                </span>
                <CaretRight />
              </button>
            </div>
            <input
              type="file"
              hidden
              ref={file}
              accept=".json,.toml"
              aria-label="MCP configuration file"
              onChange={(e) => {
                const value = e.target.files?.[0]
                e.target.value = ''
                if (value) void scan(value)
              }}
            />
            <details className="dp-formats">
              <summary>Paste configuration</summary>
              <label className="field">
                JSON or TOML
                <textarea
                  rows={6}
                  className="dp-mcp-config"
                  value={paste}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder={'{"mcpServers":{"Tools":{"url":"https://example.com/mcp"}}}'}
                  onChange={(e) => setPaste(e.target.value)}
                />
              </label>
              <div className="dp-actions">
                <button className="btn primary" disabled={!paste.trim()}>
                  Preview servers
                </button>
              </div>
            </details>
            <p className="form-note">
              Review servers before connecting. OpenDawn leaves your original settings alone and doesn’t copy
              sign-in sessions. You may need to sign in again.
            </p>
          </>
        )}
        {busy && (
          <span role="status">
            <Spinner /> Reading configuration…
          </span>
        )}
        {error && (
          <p role="alert" className="form-note danger">
            {error}
          </p>
        )}
      </fieldset>
    </form>
  )
}

function describe(c: McpCandidate) {
  const count = (n: number | undefined, word: string) => (n ? n + ' ' + word + (n === 1 ? '' : 's') : '')
  if (!c.transport) return c.scope
  if (c.transport === 'http') return [c.destination, count(c.headers, 'header')].filter(Boolean).join(' · ')
  return [c.destination, count(c.arguments, 'argument'), count(c.variables, 'environment variable')]
    .filter(Boolean)
    .join(' · ')
}

type Selection = { name: string; selected: boolean; error?: string; connected?: Connector }
function ImportReview({ preview, select, back }: { preview: McpPreview; select: Select; back: () => void }) {
  const {
    data: { connectors },
    refresh,
    notice,
  } = useApp()
  const { candidates, batch } = preview
  const [rows, setRows] = useState<Selection[]>(() =>
    candidates.map((c) => ({ name: c.name, selected: !!c.id && candidates.length === 1 })),
  )
  const [trust, setTrust] = useState(false)
  const [progress, setProgress] = useState('')
  const [waiting, setWaiting] = useState(false)
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  const indices = rows.flatMap((r, i) => (r.selected && !r.error && !r.connected ? [i] : []))
  const local = indices.some((i) => candidates[i].transport === 'stdio')
  const conflict = (i: number) =>
    connectors.some((c) => c.kind === 'mcp' && c.name === rows[i].name.trim()) ||
    indices.some((j) => j !== i && rows[i].name.trim() === rows[j].name.trim())
  const blocked =
    !!progress || !indices.length || indices.some((i) => conflict(i) || !rows[i].name.trim()) || (local && !trust)
  const single = !blocked && indices.length === 1 ? candidates[indices[0]] : undefined
  const signIn = single?.canSignIn && single.id
  function patch(i: number, change: Partial<Selection>) {
    setRows((prev) => prev.map((r, n) => (n === i ? { ...r, ...change } : r)))
  }
  async function connect(e: FormEvent) {
    e.preventDefault()
    if (blocked || waiting || pending.current) return
    const controller = (pending.current = new AbortController())
    let connected: Connector | undefined
    try {
      for (const i of indices) {
        if (controller.signal.aborted) break
        const c = candidates[i]
        if (!c.id) continue
        setProgress('Connecting ' + rows[i].name + '…')
        const body: McpImport = {
          batch,
          id: c.id,
          name: rows[i].name.trim(),
          consent: c.transport === 'stdio' ? 'launch' : 'connect',
        }
        try {
          const result = await request<Connector>(api + '/import', body, 'POST', controller.signal)
          patch(i, { selected: false, connected: result })
          connected = result
        } catch (e) {
          patch(i, {
            selected: false,
            error: controller.signal.aborted ? 'Cancelled. Scan again to retry.' : errorText(e),
          })
        }
      }
      if (connected) {
        await refresh()
        if (!controller.signal.aborted && candidates.length === 1) {
          notice(connected.name + ' connected')
          select(connected.id)
        }
      }
    } finally {
      pending.current = null
      setProgress('')
      setTrust(false)
    }
  }
  return (
    <form className="dp-connect" onSubmit={connect} aria-busy={!!progress || waiting} autoComplete="off">
      <fieldset disabled={!!progress || waiting}>
        <div className="dp-mcp-head">
          <button type="button" className="btn" onClick={back}>
            <ArrowLeft size={15} />
            Back
          </button>
          <span>
            {candidates.length} {candidates.length === 1 ? 'server' : 'servers'} found
          </span>
        </div>
        <div className="dp-group">
          {candidates.map((c, i) => {
            const r = rows[i]
            const problem = c.problem || r.error
            return (
              <div key={c.id || i} className="dp-mcp-item">
                <label className="dp-row">
                  {r.connected ? (
                    <CheckCircle size={20} weight="fill" className="dp-mcp-success" />
                  ) : (
                    <input
                      type="checkbox"
                      aria-label={'Import ' + c.name}
                      checked={r.selected}
                      disabled={!c.id || !!problem}
                      onChange={(e) => {
                        setTrust(false)
                        patch(i, { selected: e.target.checked })
                      }}
                    />
                  )}
                  <span className="dp-fill">
                    <span>{r.connected?.name || c.name}</span>
                    <small>{c.scope}</small>
                    {c.transport && (
                      <small className="dp-mcp-destination">
                        {c.transport === 'http' ? <Globe size={15} /> : <TerminalWindow size={15} />} {describe(c)}
                      </small>
                    )}
                    {!!c.uses?.length && <small>Uses {c.uses.join(', ')}</small>}
                  </span>
                </label>
                {problem ? (
                  <p className="form-note danger">{problem}</p>
                ) : r.connected ? (
                  <button className="btn" type="button" onClick={() => select(r.connected!.id)}>
                    View tools
                  </button>
                ) : (
                  r.selected && (
                    <label className="field">
                      Connection name
                      <input
                        value={r.name}
                        maxLength={80}
                        aria-invalid={!r.name.trim() || conflict(i)}
                        onChange={(e) => patch(i, { name: e.target.value })}
                      />
                      {conflict(i) && <small>That name is already in use. Choose a different one.</small>}
                    </label>
                  )
                )}
              </div>
            )
          })}
        </div>
        {local && (
          <label className="dp-mcp-trust">
            <input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} />
            <span>
              I’ve checked the selected commands and their arguments in the source configuration. I trust them to
              run with my user permissions.
            </span>
          </label>
        )}
        <p className="form-note">
          Connecting starts selected programs or contacts selected servers to list their tools. Credentials are
          stored encrypted on this computer. Every tool call needs approval.
        </p>
      </fieldset>
      {signIn && (
        <McpOAuth
          input={{ source: 'import', batch, id: signIn, name: rows[indices[0]].name.trim() }}
          label="Sign in with OAuth"
          select={select}
          onWaiting={setWaiting}
        />
      )}
      {progress && (
        <p role="status" className="form-note">
          {progress}
        </p>
      )}
      <div className="dp-actions">
        {progress && (
          <button type="button" className="btn" onClick={() => pending.current?.abort()}>
            Cancel
          </button>
        )}
        {rows.some((r, i) => candidates[i].id && !r.error && !r.connected) && (
          <button className={signIn ? 'btn' : 'btn primary'} disabled={blocked || waiting}>
            {progress && <Spinner />}
            {local ? 'Launch and connect' : 'Connect selected'}
            {indices.length > 1 ? ' (' + indices.length + ')' : ''}
          </button>
        )}
      </div>
    </form>
  )
}
