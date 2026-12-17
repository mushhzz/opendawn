import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowClockwise,
  ArrowLeft,
  ArrowSquareOut,
  CaretDown,
  CaretRight,
  ChatCircleText,
  CircleNotch,
  Copy,
  MagnifyingGlass,
  PlugsConnected,
  ShieldCheck,
  WarningCircle,
  X,
} from '@phosphor-icons/react'
import type { SearchResult, SourceItem, SourceKind } from '../../shared/connectors.ts'
import type { SourceDetail } from '../../shared/mail-view.ts'
import { copyText, Empty, IconButton, Modal } from '../ui.tsx'
import { request, useApp } from '../workspace.tsx'
import { kindLabels, linkFor, sourceDate } from './registry.ts'
import { SourceMark } from './Marks.tsx'
import { nativeApple } from './apple.ts'
import { AppleChanges } from './AppleChanges.tsx'
import { MailBody } from './MailBody.tsx'

type Read<T> = { data?: T; error?: string }

/** Invalidate prior results immediately, including while a new query is being debounced. */
function useRead<T>(path: string, body: object, enabled = true, delay = 0) {
  const [version, setVersion] = useState(0)
  const [last, setLast] = useState<Read<T> & { key: string }>()
  const query = JSON.stringify(body)
  const key = path + query + version
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      try {
        const result = await request<T>(path, JSON.parse(query), 'POST', controller.signal)
        if (!controller.signal.aborted) setLast({ key, data: result })
      } catch (error) {
        if (!controller.signal.aborted)
          setLast({ key, error: error instanceof Error ? error.message : 'Unable to read this source.' })
      }
    }, delay)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [path, query, key, enabled, delay])
  return {
    data: last?.key === key ? last.data : undefined,
    error: last?.key === key ? last.error : undefined,
    retry: () => setVersion((v) => v + 1),
  }
}

function ReadStatus({ error, retry }: { error?: string; retry: () => void }) {
  return error ? (
    <Empty icon={WarningCircle} title="Couldn’t load sources">
      <p role="alert">{error}</p>
      <button className="btn" onClick={retry}>
        Try again
      </button>
    </Empty>
  ) : (
    <div className="dp-loading" role="status">
      <CircleNotch className="spinning" size={20} />
      Loading sources…
    </div>
  )
}

function Metadata({ label, children }: { label: string; children?: ReactNode }) {
  if (!children) return null
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  )
}

function SourceContent({ item, formatted }: { item: SourceDetail; formatted: boolean }) {
  const {
    data: { settings, connectors },
    open,
    compose,
    channel,
    go,
    notice,
  } = useApp()
  const connector = connectors.find((c) => c.id === item.connectorId)
  const url = linkFor(item)
  const body = item.tool ? item.tool.description : item.body || item.snippet
  const view = formatted && item.kind === 'mail' && item.mailView
  function useInChat(text?: string) {
    compose({ channel: channel.id, sourceId: item.id, text, focus: true })
    go({ view: 'chat', channel: channel.id })
  }
  return (
    <>
      <article className="dp-source-body selectable">
        <header>
          <SourceMark kind={item.kind} />
          <div className="dp-fill">
            <p>{item.source}</p>
            <h2>{item.title}</h2>
          </div>
          {body && (
            <IconButton icon={Copy} size={17} label="Copy source text" onClick={() => copyText(body, notice)} />
          )}
        </header>
        <dl>
          <Metadata label="From">{item.from}</Metadata>
          <Metadata label="To">{item.to?.join(', ')}</Metadata>
          <Metadata
            label={
              item.kind === 'event'
                ? 'When'
                : item.kind === 'reminder'
                  ? 'Due'
                  : item.kind === 'chat'
                    ? 'Posted'
                    : item.kind === 'issue' || item.kind === 'page' || item.kind === 'record'
                      ? 'Updated'
                      : item.kind === 'mail'
                        ? 'Received'
                        : item.kind === 'file'
                          ? 'Modified'
                          : 'Connected'
            }
          >
            {sourceDate(item, settings.timezone, true)}
          </Metadata>
          <Metadata label="Where">{item.location}</Metadata>
          <Metadata label={item.kind === 'reminder' ? 'List' : 'Calendar'}>{item.list}</Metadata>
          <Metadata label="Guests">{item.attendees?.join(', ')}</Metadata>
          <Metadata label="File">{item.path}</Metadata>
        </dl>
        {url && (
          <a className="dp-link" href={url} target="_blank" rel="noreferrer">
            {connector?.kind === 'calendly' ? 'Open Calendly meetings' : 'Open original'}{' '}
            <ArrowSquareOut size={15} />
          </a>
        )}
        {view && view.blockedImages && (
          <span className="dp-mail-privacy">
            <ShieldCheck size={15} aria-hidden />
            Remote images blocked
          </span>
        )}
        {item.appleChange &&
          connector?.appleDestination &&
          connector.appleStatus === 'connected' &&
          nativeApple() && (
            <AppleChanges key={item.appleChange.revision} sourceId={item.id} options={item.appleChange} />
          )}
        {view ? (
          <MailBody view={view} />
        ) : (
          <div className="dp-text" dir="auto">
            {body ||
              (item.kind === 'reminder' || item.kind === 'event'
                ? 'No notes.'
                : 'This source has no readable text.')}
          </div>
        )}
        {item.tool && (
          <details className="dp-schema">
            <summary>Input schema</summary>
            <pre>{JSON.stringify(item.tool.inputSchema, null, 2)}</pre>
          </details>
        )}
      </article>
      <footer className="dp-source-actions">
        {item.kind === 'mail' && connector?.kind !== 'microsoft' && (
          <button className="btn" onClick={() => useInChat('Draft a reply to this email for me to review.')}>
            Draft reply
          </button>
        )}
        {item.kind === 'event' && (
          <button
            className="btn"
            onClick={() => useInChat('Prepare a short agenda for this event, including questions and decisions.')}
          >
            Prepare agenda
          </button>
        )}
        {item.kind === 'reminder' && (
          <button
            className="btn"
            onClick={() => useInChat('Break this reminder into a short checklist, starting with the next step.')}
          >
            Plan next steps
          </button>
        )}
        {item.kind === 'issue' && (
          <button
            className="btn"
            onClick={() =>
              useInChat('Identify the next steps, unresolved questions and any blockers in this GitHub item.')
            }
          >
            Review next steps
          </button>
        )}
        {item.kind === 'record' && (
          <button
            className="btn"
            onClick={() =>
              useInChat('Summarize this HubSpot record and suggest questions to ask on my next call.')
            }
          >
            Prepare questions
          </button>
        )}
        {item.kind === 'page' && (
          <button
            className="btn"
            onClick={() => useInChat('Pull out decisions, owners and open questions from this Notion page.')}
          >
            Extract decisions
          </button>
        )}
        {(item.kind === 'chat' || (item.kind === 'mail' && connector?.kind === 'microsoft')) && (
          <button
            className="btn"
            onClick={() =>
              useInChat(
                'Suggest a short response to this ' +
                  (item.kind === 'chat' ? 'Slack' : 'Outlook') +
                  ' message. Leave it in chat for me to copy.',
              )
            }
          >
            Suggest response
          </button>
        )}
        {item.kind === 'file' && (
          <button
            className="btn"
            onClick={() => useInChat('Revise this document for clarity and save a new copy as Revision.md.')}
          >
            Draft revision
          </button>
        )}
        {item.tool && connector?.actions.includes('call_tool') && (
          <button
            className="btn"
            onClick={() =>
              open({ name: 'review', type: 'call_tool', connector: connector.id, tool: item.tool!.name })
            }
          >
            Review tool call
          </button>
        )}
        <button
          className="btn"
          onClick={() => useInChat('Summarize this source and highlight anything I should act on.')}
        >
          Summarize
        </button>
        <button className="btn primary" onClick={() => useInChat()}>
          <ChatCircleText />
          Use in chat
        </button>
      </footer>
    </>
  )
}

function Detail({ id, back }: { id: string; back?: () => void }) {
  const { open } = useApp()
  const { data, error, retry } = useRead<SourceDetail>('/sources/detail', { id })
  const [plainId, setPlainId] = useState<string>()
  const formatted = plainId !== id
  return (
    <>
      <header className="dp-sources-head">
        {back && <IconButton icon={ArrowLeft} label="Back to sources" onClick={back} autoFocus tip={false} />}
        <h2>Source details</h2>
        {data?.kind === 'mail' && data.mailView && (
          <div className="dp-mail-modes" role="group" aria-label="Email display">
            <button type="button" aria-pressed={formatted} onClick={() => setPlainId(undefined)}>
              Formatted
            </button>
            <button type="button" aria-pressed={!formatted} onClick={() => setPlainId(id)}>
              Plain text
            </button>
          </div>
        )}
        <IconButton
          icon={X}
          label="Close source"
          onClick={() => open(null)}
          data-autofocus={!back || undefined}
          tip={false}
        />
      </header>
      {data ? <SourceContent item={data} formatted={formatted} /> : <ReadStatus error={error} retry={retry} />}
    </>
  )
}

export function Source({ id }: { id: string }) {
  const { open } = useApp()
  return (
    <Modal title="Source details" className="dp-modal dp-sources" noHeader close={() => open(null)}>
      <Detail id={id} />
    </Modal>
  )
}

function ResultRow({ item, zone, select }: { item: SourceItem; zone: string; select: () => void }) {
  return (
    <button className="dp-result" onClick={select}>
      <SourceMark kind={item.kind} />
      <span className="dp-fill">
        <span className="dp-result-meta">
          <span className="truncate">{item.from || item.list || item.source}</span>
          <time>{sourceDate(item, zone)}</time>
        </span>
        <span className="dp-result-title truncate">
          {item.unread && <i aria-label="Unread" />}
          {item.title}
        </span>
        {!!item.snippet && <small className="truncate">{item.snippet}</small>}
      </span>
      <CaretRight aria-hidden size={16} />
    </button>
  )
}

export function Sources({ id }: { id?: string }) {
  const {
    open,
    data: { connectors, settings },
  } = useApp()
  const [connectorId, setConnectorId] = useState(id)
  const [kind, setKind] = useState<SourceKind>()
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string>()
  const current = connectors.find((c) => c.id === connectorId)
  const supported = current?.sources || [...new Set(connectors.flatMap((c) => c.sources))]
  const enabled = !!connectors.length && (!connectorId || !!current)
  const search = query.trim()
  const effectiveKind = kind || (current?.sources.length === 1 ? current.sources[0] : undefined)
  const { data, error, retry } = useRead<SearchResult>(
    '/sources',
    { query: search, connectorId, kind: effectiveKind },
    enabled,
    search ? 260 : 0,
  )
  const results = useRef<HTMLDivElement>(null)
  const clicked = useRef<HTMLButtonElement | null>(null)
  const restore = () => {
    setSelected(undefined)
    requestAnimationFrame(() => clicked.current?.focus({ preventScroll: true }))
  }
  useEffect(() => {
    if (results.current) results.current.scrollTop = 0
  }, [kind, connectorId, search])
  return (
    <Modal title="Sources" className="dp-modal dp-sources" noHeader close={() => open(null)}>
      {selected && <Detail id={selected} back={restore} />}
      <div className="dp-source-list" hidden={!!selected}>
        <header className="dp-sources-head">
          <h2>Sources</h2>
          <IconButton
            icon={ArrowClockwise}
            label="Refresh sources"
            disabled={!enabled || (!error && !data)}
            onClick={retry}
          />
          <IconButton
            icon={PlugsConnected}
            label="Manage plugins"
            onClick={() => open({ name: 'plugins', id: current?.id })}
          />
          <IconButton icon={X} label="Close sources" onClick={() => open(null)} />
        </header>
        {connectors.length ? (
          <>
            <div className="dp-source-filters">
              <div className="filterbox">
                <MagnifyingGlass size={17} />
                <input
                  aria-label="Search sources"
                  placeholder="Search sources"
                  data-autofocus
                  maxLength={180}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                {query && <IconButton label="Clear search" icon={X} size={14} onClick={() => setQuery('')} />}
              </div>
              <label className="dp-picker">
                <select
                  aria-label="Source connection"
                  value={connectorId || ''}
                  onChange={(e) => {
                    setConnectorId(e.target.value || undefined)
                    setKind(undefined)
                  }}
                >
                  <option value="">All connections</option>
                  {connectorId && !current && (
                    <option value={connectorId} disabled>
                      Disconnected
                    </option>
                  )}
                  {connectors.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <CaretDown size={14} />
              </label>
            </div>
            <div className="dp-filters" role="group" aria-label="Source types">
              <button aria-pressed={!kind} onClick={() => setKind(undefined)}>
                All
              </button>
              {(Object.keys(kindLabels) as SourceKind[])
                .filter((k) => supported.includes(k))
                .map((k) => (
                  <button key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>
                    {kindLabels[k]}
                  </button>
                ))}
            </div>
            <div className="dp-results" ref={results}>
              {!enabled ? (
                <Empty icon={PlugsConnected} title="This source was disconnected">
                  <button
                    className="btn"
                    onClick={() => {
                      setConnectorId(undefined)
                      setKind(undefined)
                    }}
                  >
                    Show all connections
                  </button>
                </Empty>
              ) : !data ? (
                <ReadStatus error={error} retry={retry} />
              ) : (
                <>
                  {!!data.errors.length && (
                    <div className="dp-errors" role="alert">
                      {data.errors.map((entry, i) => (
                        <div key={i}>
                          <WarningCircle size={16} />
                          <span>
                            <strong>{connectors.find((c) => c.id === entry.connectorId)?.name}</strong>{' '}
                            {entry.message}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  {!!data.items.length && (
                    <h3 aria-live="polite">
                      {search
                        ? 'Search results'
                        : effectiveKind === 'tool'
                          ? 'Available tools'
                          : effectiveKind === 'reminder'
                            ? 'Open reminders'
                            : effectiveKind === 'page' && current?.kind === 'notion'
                              ? 'Selected page'
                              : effectiveKind === 'record' && current?.kind === 'hubspot'
                                ? 'Selected record'
                                : 'Recent and upcoming'}
                    </h3>
                  )}
                  {data.items.map((item) => (
                    <ResultRow
                      key={item.id}
                      item={item}
                      zone={settings.timezone}
                      select={() => {
                        clicked.current = document.activeElement as HTMLButtonElement
                        setSelected(item.id)
                      }}
                    />
                  ))}
                  {data.truncated && (
                    <p className="dp-partial">
                      Some results were omitted. Try a more specific search or select one connection.
                    </p>
                  )}
                  {!data.items.length && !data.errors.length && (
                    <Empty icon={MagnifyingGlass} title={search ? 'No matching sources' : 'No recent sources'}>
                      <p>
                        {search
                          ? 'Try another search or connection.'
                          : effectiveKind === 'reminder'
                            ? 'There are no incomplete reminders in these lists.'
                            : 'Search for older entries or add files to a connected folder.'}
                      </p>
                      {current?.kind === 'folder' && (
                        <button className="btn" onClick={() => open({ name: 'plugins', id: current.id })}>
                          View folder location
                        </button>
                      )}
                    </Empty>
                  )}
                </>
              )}
            </div>
          </>
        ) : (
          <Empty icon={PlugsConnected} title="No sources connected">
            <p>Add a local folder or try Examples to search files, emails and events.</p>
            <button className="btn primary" onClick={() => open({ name: 'plugins' })}>
              Browse plugins
            </button>
          </Empty>
        )}
      </div>
    </Modal>
  )
}
