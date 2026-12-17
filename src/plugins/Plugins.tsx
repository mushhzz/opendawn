import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowDown,
  CaretRight,
  MagnifyingGlass,
  Pause,
  Play,
  PlugsConnected,
  Plus,
  SignIn,
  Shuffle,
  X,
} from '@phosphor-icons/react'
import type { Connector, SourceKind } from '../../shared/connectors.ts'
import { cx, Empty, FilterBox, IconButton, Modal, Segments } from '../ui.tsx'
import { useApp } from '../workspace.tsx'
import { Connection, Setup } from './Details.tsx'
import { Invoices } from './Invoices.tsx'
import { nativeApple } from './apple.ts'
import { PluginMark } from './Marks.tsx'
import { HostedList, HostedSetup, hostedMatches, hostedPlugin } from './McpOAuth.tsx'
import { workService } from '../../shared/connectors.ts'
import {
  accessLabel,
  availablePlugins,
  catalog,
  connected as active,
  getPlugin,
  iconFor,
  includesQuery,
  pluginFor,
  plugins,
  repeatable,
  visibleConnections,
  type Plugin,
  type PluginKey,
} from './registry.ts'

type Page = 'Browse' | 'My plugins'
type Filter = 'all' | 'connected' | 'oauth' | SourceKind
type Select = (id: string) => void

// A temporary invoice check is available without registering a persistent source.
const invoices = {
  key: 'invoices' as const,
  title: 'Unpaid invoices',
  summary: 'Check Stripe or a CSV and draft payment reminders.',
  apple: undefined,
}
const reports = [
  invoices,
  {
    key: 'quickbooks',
    title: 'QuickBooks Online',
    summary: 'Review an Open Invoices report and draft reminders.',
    apple: undefined,
  },
  {
    key: 'docusign',
    title: 'Docusign',
    summary: 'Check outstanding signature requests in a report.',
    apple: undefined,
  },
] as const
type ReportEntry = (typeof reports)[number]
type Entry = Plugin | ReportEntry
const directory: Entry[] = [...plugins, ...reports]
function reportMatches(query: string, filter?: Filter) {
  if (filter && !['all', 'file', 'mail', 'tool'].includes(filter)) return []
  return reports.filter((item) =>
    includesQuery(
      query,
      item.title,
      item.summary,
      'Small business CSV email',
      item.key === 'docusign' ? 'contracts agreements envelopes signatures recipient' : 'overdue unpaid invoices',
    ),
  )
}

const filters: { id: Filter; title: string }[] = [
  { id: 'all', title: 'All' },
  { id: 'oauth', title: 'OAuth' },
  { id: 'connected', title: 'Connected' },
  { id: 'file', title: 'Files & documents' },
  { id: 'mail', title: 'Email & messages' },
  { id: 'event', title: 'Events & calendars' },
  { id: 'reminder', title: 'Reminders' },
  { id: 'issue', title: 'Issues & PRs' },
  { id: 'record', title: 'CRM records' },
  { id: 'tool', title: 'Tools' },
]

function CatalogRow({
  plugin,
  connection,
  selected,
  onSelect,
}: {
  plugin?: Entry
  connection?: Connector
  selected?: boolean
  onSelect: Select
}) {
  const name = connection?.name || plugin!.title
  const icon = connection ? iconFor(connection) : plugin!.key
  const description = connection?.builtin
    ? catalog[connection.builtin].summary
    : connection
      ? accessLabel(connection)
      : plugin!.summary
  return (
    <button
      className="dp-catalog-row"
      aria-current={selected ? 'true' : undefined}
      onClick={() => onSelect(connection?.id || plugin!.key)}
    >
      <PluginMark name={icon} connected={!!connection && active(connection)} />
      <span className="dp-fill">
        <span className="truncate" title={name}>
          {name}
        </span>
        <small className="truncate" title={description}>
          {description}
        </small>
      </span>
      <CaretRight size={16} aria-hidden />
    </button>
  )
}

function Directory({
  query,
  filter,
  onSelect,
  current,
}: {
  query: string
  filter?: Filter
  onSelect: Select
  current?: string
}) {
  const {
    data: { connectors, options },
  } = useApp()
  const registration = useRef<HTMLElement>(null)
  const oauth = filter === 'oauth'
  const kind = filter === 'all' || filter === 'connected' || oauth ? undefined : filter
  const hosted = (!kind && filter !== 'connected') || kind === 'tool' ? hostedMatches(query) : []
  if (oauth) {
    const direct = plugins.filter(
      (p) =>
        (['gmail', 'calendar', 'drive', 'microsoft'].includes(p.key) || workService(p.key)) &&
        includesQuery(query, p.title, p.summary, 'OAuth'),
    )
    const ready = (p: Plugin) =>
      workService(p.key)
        ? options.workOAuth?.includes(p.key)
        : p.key === 'microsoft'
          ? options.microsoftConfigured
          : options.googleConfigured
    const needsSetup = direct.filter((p) => !ready(p))
    const group = (title: string, list: Plugin[]) =>
      !!list.length && (
        <section ref={list === needsSetup ? registration : undefined} className="dp-direct-group">
          <h3>{title}</h3>
          <div className="dp-grid">
            {list.map((p) => {
              const existing = connectors.find((c) => pluginFor(c, p.key))
              return (
                <CatalogRow
                  key={p.key}
                  plugin={existing && !repeatable(p.key) ? { ...p, summary: 'Connected · Manage access' } : p}
                  onSelect={() => onSelect(existing && !repeatable(p.key) ? existing.id : p.key)}
                />
              )
            })}
          </div>
        </section>
      )
    return (
      <>
        {!direct.length && !hosted.length && <Empty icon={PlugsConnected} title="No matching plugins" />}
        {hosted.length > 0 && needsSetup.length > 0 && (
          <div className="dp-oauth-summary">
            <span>
              {hosted.length} hosted {hosted.length === 1 ? 'service' : 'services'}
            </span>
            <button
              className="text-btn"
              onClick={() => {
                registration.current?.scrollIntoView({ block: 'start' })
                registration.current?.querySelector('button')?.focus({ preventScroll: true })
              }}
            >
              {needsSetup.length} {needsSetup.length === 1 ? 'needs' : 'need'} app registration{' '}
              <ArrowDown size={14} />
            </button>
          </div>
        )}
        {group('Direct sign-in', direct.filter(ready))}
        <HostedList providers={hosted} select={onSelect} />
        {group('Requires app registration', needsSetup)}
      </>
    )
  }
  const results = visibleConnections(connectors, query, kind)
  const connected = results.filter(active)
  const inactive = filter === 'connected' ? [] : results.filter((c) => !active(c))
  const available =
    filter === 'connected'
      ? []
      : availablePlugins(connectors, query, kind, Boolean(nativeApple() || options.appleAvailable))
  const business = reportMatches(query, filter)
  if (!connected.length && !inactive.length && !available.length && !business.length && !hosted.length)
    return (
      <Empty icon={PlugsConnected} title={query ? 'No matching plugins' : 'No connected plugins'}>
        {query ? 'Try a service, folder name or tool.' : 'Choose a plugin in All to get started.'}
      </Empty>
    )
  return (
    <>
      {!!connected.length && (
        <section>
          <h3>{filter ? 'Connected' : 'Connectors'}</h3>
          <div className="dp-grid">
            {connected.map((c) => (
              <CatalogRow key={c.id} connection={c} selected={current === c.id} onSelect={onSelect} />
            ))}
          </div>
        </section>
      )}
      {!!inactive.length && (
        <section>
          <h3>Needs attention</h3>
          <div className="dp-grid">
            {inactive.map((c) => (
              <CatalogRow key={c.id} connection={c} selected={current === c.id} onSelect={onSelect} />
            ))}
          </div>
        </section>
      )}
      {filter && <HostedList providers={hosted} select={onSelect} current={current} />}
      {!!business.length && (
        <section>
          <h3>Small business</h3>
          <div className="dp-grid">
            {business.map((item) => (
              <CatalogRow key={item.key} plugin={item} onSelect={onSelect} />
            ))}
          </div>
        </section>
      )}
      {!!available.length && (
        <section>
          <h3>Available</h3>
          <div className="dp-grid">
            {available.map((p) => (
              <CatalogRow key={p.key} plugin={p} selected={current === p.key} onSelect={onSelect} />
            ))}
          </div>
        </section>
      )}
      {!filter && <HostedList providers={hosted} select={onSelect} current={current} />}
    </>
  )
}

function shuffle(values: Entry[]) {
  const next = [...values]
  for (let i = next.length - 1; i > 0; i--) {
    const index = Math.floor(Math.random() * (i + 1))
    ;[next[index], next[i]] = [next[i], next[index]]
  }
  return next
}

function Browse({
  onSelect,
  manage,
  filter,
  setFilter,
}: {
  onSelect: Select
  manage: () => void
  filter: Filter
  setFilter: (value: Filter) => void
}) {
  const {
    data: { connectors, settings, options },
    open,
  } = useApp()
  const [search, setSearch] = useState(false)
  const [query, setQuery] = useState('')
  const [paused, setPaused] = useState(false)
  const [list, setList] = useState(directory)
  const content = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (content.current) content.current.scrollTop = 0
  }, [filter, query])
  const connected = connectors.filter(active)
  const showApple = Boolean(nativeApple() || options.appleAvailable || connectors.some((c) => c.apple))
  const reduced = settings.motion === 'reduced'
  function choose(key: PluginKey | ReportEntry['key']) {
    if (key === 'invoices' || key === 'quickbooks' || key === 'docusign') return onSelect(key)
    // Prefer an existing inbox or account, but keep repeatable connection forms accessible.
    const existing = repeatable(key) ? undefined : connectors.find((c) => pluginFor(c, key))
    onSelect(existing?.id || key)
  }
  return (
    <>
      <div className="dp-browse-head">
        <IconButton
          className="dp-round"
          icon={X}
          size={22}
          label="Close plugins"
          tip={false}
          onClick={() => open(null)}
          data-autofocus
        />
        <button className="dp-round dp-connected" title="My plugins" onClick={manage}>
          {connected.slice(0, 3).map((c) => (
            <PluginMark key={c.id} name={iconFor(c)} />
          ))}
          <span>{connected.length} connected</span>
          <span className="sr-only">My plugins</span>
        </button>
      </div>
      <div className="dp-browse-content" ref={content}>
        <div className="dp-browse-title">
          <h2>Plugins</h2>
          {filter !== 'oauth' && (
            <div className="dp-round dp-controls">
              {!reduced && (
                <IconButton
                  className="dp-motion"
                  size={17}
                  icon={paused ? Play : Pause}
                  label={paused ? 'Play plugin carousel' : 'Pause plugin carousel'}
                  onClick={() => setPaused(!paused)}
                />
              )}
              <IconButton
                size={17}
                icon={Shuffle}
                label="Shuffle plugins"
                onClick={() => setList(shuffle(list))}
              />
            </div>
          )}
        </div>
        {filter !== 'oauth' && (
          <div className={cx('dp-carousel', (paused || reduced) && 'dp-paused')}>
            <div className="dp-belt">
              {[0, 1].map((copy) => (
                <div key={copy} className="dp-band" aria-hidden={copy === 1}>
                  {list
                    .filter(
                      (p) =>
                        !p.apple ||
                        !!nativeApple() ||
                        options.appleAvailable ||
                        connectors.some((c) => c.apple === p.apple),
                    )
                    .map((p) => (
                      <button key={p.key} tabIndex={copy === 1 ? -1 : 0} onClick={() => choose(p.key)}>
                        <PluginMark name={p.key} />
                        {p.title}
                      </button>
                    ))}
                </div>
              ))}
            </div>
          </div>
        )}
        <div className="dp-filter-bar">
          {search ? (
            <FilterBox
              value={query}
              onChange={setQuery}
              placeholder="Search plugins"
              focus
              clear={() => {
                setQuery('')
                setSearch(false)
              }}
            />
          ) : (
            <>
              <div className="dp-filters" role="group" aria-label="Plugin categories">
                {filters
                  .filter((f) => f.id !== 'reminder' || showApple)
                  .map((f) => (
                    <button
                      key={f.id}
                      aria-pressed={filter === f.id}
                      onClick={(e) => {
                        setFilter(f.id)
                        e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' })
                      }}
                    >
                      {f.title}
                    </button>
                  ))}
              </div>
              <IconButton
                className="dp-round"
                icon={MagnifyingGlass}
                size={17}
                label="Search plugins"
                onClick={() => {
                  if (filter !== 'oauth') setFilter('all')
                  setSearch(true)
                }}
              />
            </>
          )}
        </div>
        <div className="dp-directory">
          <Directory query={query} filter={filter} onSelect={onSelect} />
        </div>
      </div>
    </>
  )
}

function Manage({
  selection,
  select,
  browse,
}: {
  selection?: string
  select: (id?: string) => void
  browse: (filter?: Filter) => void
}) {
  const {
    data: { connectors, options },
    open,
    small,
  } = useApp()
  const [query, setQuery] = useState('')
  const [showList, setShowList] = useState(!selection)
  const panel = useRef<HTMLDivElement>(null)
  const visible = visibleConnections(connectors, query)
  const available = availablePlugins(
    connectors,
    query,
    undefined,
    Boolean(nativeApple() || options.appleAvailable),
  )
  const hosted = hostedMatches(query)
  const matches =
    visible.some((c) => c.id === selection) ||
    available.some((p) => p.key === selection) ||
    hosted.some((p) => 'oauth-' + p.id === selection)
  const current = matches
    ? selection
    : visible[0]?.id || available[0]?.key || (hosted[0] && 'oauth-' + hosted[0].id)
  const connector = connectors.find((c) => c.id === current)
  const plugin = getPlugin(current)
  const provider = hostedPlugin(current)
  const listOnly = small && (showList || !current)
  function choose(id: string) {
    select(id)
    setShowList(false)
    setQuery('')
  }
  function clear() {
    select(undefined)
    setShowList(true)
    setQuery('')
  }
  useEffect(() => {
    if (panel.current) panel.current.scrollTop = 0
  }, [current])
  // Choosing a plugin should put its controls next in the tab order.
  // Keep focus in the search field when a filter changes the visible list.
  useEffect(() => {
    if (!listOnly && !document.activeElement?.closest('.filterbox')) panel.current?.focus({ preventScroll: true })
  }, [selection, listOnly])
  return (
    <>
      <header className="dp-manage-head">
        {small && !listOnly ? (
          <IconButton icon={ArrowLeft} label="All plugins" onClick={clear} />
        ) : (
          <h2>Plugins</h2>
        )}
        <Segments<Page>
          choices={['Browse', 'My plugins']}
          value="My plugins"
          label="Plugins"
          onChange={(value) => {
            if (value === 'Browse') browse()
            else if (small) clear()
          }}
        />
        <div className="dp-head-tools">
          {!small && <FilterBox value={query} onChange={setQuery} placeholder="Search plugins" />}
          <IconButton
            data-autofocus
            tip={false}
            icon={X}
            label="Close plugins"
            size={20}
            onClick={() => open(null)}
          />
        </div>
      </header>
      <div className="dp-manage">
        {(!small || listOnly) && (
          <aside className="dp-side">
            {small && <FilterBox value={query} onChange={setQuery} placeholder="Search plugins" />}
            <div className="dp-side-list">
              <Directory query={query} current={listOnly ? undefined : current} onSelect={choose} />
            </div>
            <div className="dp-side-footer">
              <button onClick={() => browse('oauth')}>
                <span>
                  <SignIn size={17} />
                </span>
                Connect with OAuth
              </button>
              <button onClick={() => choose('mcp')}>
                <span>
                  <Plus size={17} />
                </span>
                Add custom connector
              </button>
            </div>
          </aside>
        )}
        {!listOnly && (
          <div ref={panel} className="dp-pane" tabIndex={-1} role="region" aria-label="Plugin details">
            <div className="dp-details" key={current}>
              {connector ? (
                <Connection connector={connector} removed={clear} />
              ) : provider ? (
                <HostedSetup provider={provider} select={choose} />
              ) : plugin ? (
                <Setup plugin={plugin} select={choose} />
              ) : reportMatches(query).length ? (
                reportMatches(query).map((item) => <CatalogRow key={item.key} plugin={item} onSelect={choose} />)
              ) : (
                <Empty icon={MagnifyingGlass} title="No matching plugins" />
              )}
            </div>
          </div>
        )}
      </div>
    </>
  )
}

export function Plugins({ id }: { id?: string }) {
  const {
    open,
    data: { connectors },
  } = useApp()
  const [filter, setFilter] = useState<Filter>(id === 'oauth' ? 'oauth' : 'all')
  const [manage, setManage] = useState(!!id && id !== 'oauth')
  const [selection, select] = useState<string | undefined>(() => {
    if (id === 'oauth') return
    const key = id === 'google' ? 'gmail' : getPlugin(id)?.key
    if (key && !repeatable(key)) return connectors.find((c) => pluginFor(c, key))?.id || key
    return id
  })
  if (selection === 'invoices' || selection === 'quickbooks' || selection === 'docusign')
    return (
      <Invoices
        report={selection === 'invoices' ? undefined : selection}
        back={() => {
          select(undefined)
          setManage(false)
        }}
      />
    )
  return (
    <Modal
      title="Plugins"
      noHeader
      className={cx('dp-modal', manage ? 'dp-mine' : 'dp-browse')}
      close={() => open(null)}
    >
      {manage ? (
        <Manage
          selection={selection}
          select={select}
          browse={(category) => {
            if (category) setFilter(category)
            select(undefined)
            setManage(false)
          }}
        />
      ) : (
        <Browse
          filter={filter}
          setFilter={setFilter}
          onSelect={(key) => {
            select(key)
            setManage(true)
          }}
          manage={() => setManage(true)}
        />
      )}
    </Modal>
  )
}
