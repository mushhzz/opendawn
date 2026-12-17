import {
  ArrowRight,
  Browser,
  Check,
  CircleNotch,
  MagnifyingGlass,
  Plus,
  SquaresFour,
  X,
} from '@phosphor-icons/react'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { comparisonUrl, researchSourceLimit, type SearchOffer } from '../../shared/browser.ts'
import { validSearchQuery, webSearchQueryLimit, type WebSearchResponse } from '../../shared/web-search.ts'
import { Modal, Segments } from '../ui.tsx'
import { workspaceFetch } from '../connection.ts'
import { discardResearch, SearchResearch, type ShareResearch } from './SearchResearch.tsx'
import { CompareSites, siteLines } from './CompareSites.tsx'
import { TabTransfer } from './TabTransfer.tsx'
import './search.css'

const sources = [
  { value: 'wikipedia', label: 'Wikipedia' },
  { value: 'crossref', label: 'Crossref' },
  { value: 'searxng', label: 'SearXNG' },
] as const
type SingleProvider = (typeof sources)[number]['value']
const notice: Record<SingleProvider, string> = {
  wikipedia: 'Search English Wikipedia. Wikimedia receives your terms when you search.',
  crossref: 'Search publications through Crossref. It receives your terms. DOI links can redirect to publishers.',
  searxng: 'Web search requires a local SearXNG service. Its search engines may also receive your terms.',
}
const singleLine = (value: string) => value.replace(/[\r\n\t]+/g, ' ')
type Results = WebSearchResponse & { offer?: SearchOffer; consumed?: boolean }

export function WebSearch({
  initial = '',
  initialRequest,
  initialUrls,
  goalMode = false,
  providerLabel,
  initialTab = false,
  online = !!providerLabel,
  recipients = [],
  onResearch,
  onClose,
  onChoose,
}: {
  initial?: string
  initialRequest?: string
  initialUrls?: string[]
  goalMode?: boolean
  initialTab?: boolean
  online?: boolean
  recipients?: import('../../shared/providers.ts').ModelConfig[]
  providerLabel?: string
  onResearch?: ShareResearch
  onClose: () => void
  onChoose?: (url: string, title: string, query: string) => void
}) {
  const [provider, setProvider] = useState<SingleProvider>('wikipedia')
  const [query, setQuery] = useState(() => singleLine(initial))
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [response, setResponse] = useState<Results | null>(null)
  const [research, setResearch] = useState(false)
  const [tab, setTab] = useState(initialTab)
  const [request, setRequest] = useState(initialRequest)
  const [sites, setSites] = useState(() => {
    if (initialUrls?.length) return initialUrls.join('\n')
    const found = (initialRequest || initial).match(/https?:\/\/[^\s<>"'\[\]]+/gi) || []
    return found.length >= (goalMode ? 1 : 2) ? found.map((url) => url.replace(/[.,;]+$/, '')).join('\n') : ''
  })
  const [comparing, setComparing] = useState(!!sites && !!onResearch)
  const addresses = siteLines(sites)
  const comparison = addresses.map(comparisonUrl)
  const group = useRef<string | undefined>(undefined)
  const select = useRef<HTMLButtonElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const returnFocus = useRef<'select' | 'field' | null>(null)
  const list = useRef<HTMLOListElement>(null)
  const active = useRef<AbortController | null>(null)
  const disclosure = useId()
  const valid = validSearchQuery(query)
  const warning =
    query.length > webSearchQueryLimit
      ? 'Shorten your search to ' + webSearchQueryLimit + ' characters or fewer.'
      : query.trim() && !valid
        ? 'Remove control characters from your search.'
        : ''

  useLayoutEffect(() => {
    const el = field.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = el.scrollHeight + 'px'
    // Restore focus in the same commit as the results. A later animation
    // frame could steal Enter from a button the user has already focused.
    if (returnFocus.current) {
      const target = returnFocus.current === 'select' ? select.current || el : el
      returnFocus.current = null
      target.focus()
    }
  }, [query, research, comparing, tab])

  function abort() {
    active.current?.abort()
    active.current = null
    if (group.current) discardResearch(group.current)
    group.current = undefined
  }
  useEffect(() => abort, [])

  function close() {
    abort()
    onClose()
  }

  function reset() {
    abort()
    setResponse(null)
    setError('')
    setPending(false)
  }

  function toggleSite(url: string) {
    if (comparison.includes(url)) setSites(addresses.filter((_, i) => comparison[i] !== url).join('\n'))
    else if (addresses.length < researchSourceLimit) setSites([...addresses, url].join('\n'))
  }

  async function search() {
    if (active.current || !valid) return
    abort()
    const current = new AbortController()
    active.current = current
    setError('')
    setResponse(null)
    setPending(true)
    const timeout = window.setTimeout(() => current.abort(), 12_000)
    try {
      const reply = await workspaceFetch('/api/web-search', {
        method: 'POST',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        headers: {
          'X-OpenDawn': '1',
          'Content-Type': 'application/json',
          ...(onResearch && provider !== 'crossref' ? { 'X-OpenDawn-Research': '1' } : {}),
        },
        body: JSON.stringify({ provider, query: query.trim() }),
        signal: current.signal,
      })
      const payload: Results & { error?: string } = await reply.json()
      if (active.current !== current) {
        if (payload.offer) discardResearch(payload.offer.group)
        return
      }
      if (reply.status === 429) {
        const wait = Number(reply.headers.get('Retry-After'))
        setError(
          wait > 1
            ? 'Please wait ' + wait + ' seconds or try another source.'
            : 'Please wait a moment before searching again.',
        )
      } else if (!reply.ok || !Array.isArray(payload.results)) setError(payload.error || 'Search is unavailable.')
      else {
        group.current = payload.offer?.group
        setResponse(payload)
      }
    } catch {
      if (active.current === current) {
        setError(
          current.signal.aborted
            ? 'Search timed out. Try again or switch sources.'
            : 'Couldn’t reach OpenDawn. Try again.',
        )
      }
    } finally {
      window.clearTimeout(timeout)
      if (active.current === current) {
        active.current = null
        setPending(false)
      }
    }
  }

  const count = response?.results.length || 0
  return (
    <Modal title={tab ? 'Share a tab' : 'Search the web'} className="opendawn-web-search" close={close}>
      {tab && onResearch ? (
        <TabTransfer
          goalMode={goalMode}
          initialRequest={request}
          recipients={recipients}
          online={online}
          onResearch={onResearch}
          direct={initialTab}
          close={close}
          back={
            initialTab
              ? close
              : () => {
                  returnFocus.current = 'field'
                  setTab(false)
                }
          }
        />
      ) : comparing && onResearch ? (
        <CompareSites
          sites={sites}
          onSites={setSites}
          query={query}
          initialRequest={request}
          goalMode={goalMode}
          onResearch={onResearch}
          providerLabel={providerLabel}
          close={close}
          back={(question) => {
            setRequest(question)
            returnFocus.current = 'field'
            setComparing(false)
          }}
        />
      ) : research && response?.offer && onResearch ? (
        <SearchResearch
          offer={response.offer}
          results={response.results}
          onResearch={onResearch}
          goalMode={goalMode}
          providerLabel={providerLabel}
          initialRequest={request ?? query.trim()}
          close={close}
          back={(consumed, question) => {
            if (consumed) {
              abort()
              setResponse({ results: response.results, consumed: true })
            }
            setRequest(initialRequest || question !== query.trim() ? question : undefined)
            returnFocus.current = 'select'
            setResearch(false)
          }}
        />
      ) : (
        <div className="ws-body">
          <div className="ws-controls" role="search" aria-label="Search the web">
            <div className="ws-row">
              <div className="ws-input">
                <MagnifyingGlass size={17} aria-hidden />
                <textarea
                  ref={field}
                  rows={1}
                  data-autofocus
                  aria-label="Search terms"
                  aria-describedby={disclosure}
                  placeholder="Search for a topic"
                  spellCheck={false}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  enterKeyHint="search"
                  value={query}
                  aria-invalid={!!warning}
                  onChange={(event) => {
                    reset()
                    setQuery(singleLine(event.target.value))
                  }}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || !event.isTrusted) return
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      if (!event.repeat) void search()
                    } else if (event.key === 'ArrowDown' && count) {
                      event.preventDefault()
                      list.current?.querySelector<HTMLButtonElement>('.ws-open-result:not(:disabled)')?.focus()
                    }
                  }}
                />
                {query && (
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Clear search"
                    onClick={() => {
                      reset()
                      setQuery('')
                      field.current?.focus()
                    }}
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
              <button
                type="button"
                className={pending ? 'btn' : 'btn primary'}
                disabled={!pending && !valid}
                onClick={(event) => {
                  if (pending) {
                    reset()
                    field.current?.focus()
                  } else if (event.isTrusted) void search()
                }}
              >
                {pending ? 'Cancel' : 'Search'}
              </button>
            </div>
            <div className="ws-options">
              <Segments<SingleProvider>
                label="Search provider"
                value={provider}
                choices={goalMode ? sources.filter((source) => source.value !== 'crossref') : sources}
                onChange={(choice) => {
                  if (choice !== provider) {
                    reset()
                    setProvider(choice)
                  }
                }}
              />
              {onResearch && (
                <button
                  type="button"
                  className="btn border ws-compare-button"
                  disabled={pending}
                  onClick={() => setComparing(true)}
                >
                  <SquaresFour size={16} aria-hidden />
                  Compare sites{addresses.length ? ' (' + addresses.length + ')' : ''}
                </button>
              )}
              {onResearch && (
                <button
                  type="button"
                  className="btn border ws-compare-button"
                  disabled={pending}
                  onClick={() => setTab(true)}
                  title={online ? 'Review before sharing online' : 'Review a selection locally'}
                >
                  <Browser size={16} aria-hidden /> Share a tab
                </button>
              )}
            </div>
            <p className="ws-notice" id={disclosure}>
              {notice[provider]}
              {onResearch &&
                !response &&
                provider !== 'crossref' &&
                ' Use Compare sites to paste public addresses.'}
            </p>
            {(warning || error) && (
              <p className="ws-error" role="alert">
                {warning || error}
              </p>
            )}
          </div>
          <div className="ws-status" role="status" aria-live="polite">
            {pending ? (
              <>
                <CircleNotch className="spinning" size={16} aria-hidden /> Searching…
              </>
            ) : response ? (
              count ? (
                <>
                  <span>
                    {count +
                      (count === 1 ? ' result' : ' results') +
                      (goalMode
                        ? ' · Add sites to compare or select pages.'
                        : ' · Choose a URL for visit approval.')}
                    {response.consumed && ' Search again to select a new group.'}
                  </span>
                  {response.offer && onResearch && (
                    <button type="button" className="btn border" ref={select} onClick={() => setResearch(true)}>
                      Select pages
                    </button>
                  )}
                </>
              ) : (
                'No results to review. Try simpler terms or another source.'
              )
            ) : null}
          </div>
          {!!count && (
            <ol className="ws-results" aria-label="Search results" ref={list}>
              {response?.results.map(({ title, url, snippet }, index) => {
                const chosen = comparison.includes(url)
                const eligible = !!onResearch && !!response.offer?.keys[index] && comparisonUrl(url) === url
                const disabled = !eligible || (!chosen && comparison.length >= researchSourceLimit)
                const include = chosen ? <Check size={17} aria-hidden /> : <Plus size={17} aria-hidden />
                return (
                  <li key={url}>
                    <button
                      type="button"
                      className="ws-open-result"
                      disabled={!onChoose && disabled}
                      aria-pressed={!onChoose ? chosen : undefined}
                      onClick={(event) => {
                        if (!event.isTrusted) return
                        if (onChoose) onChoose(url, title, query.trim())
                        else toggleSite(url)
                      }}
                      onKeyDown={(event) => {
                        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
                        event.preventDefault()
                        const available = Array.from(
                          list.current?.querySelectorAll<HTMLButtonElement>('.ws-open-result:not(:disabled)') ||
                            [],
                        )
                        const pos = available.indexOf(event.currentTarget)
                        const next =
                          event.key === 'Home'
                            ? 0
                            : event.key === 'End'
                              ? available.length - 1
                              : pos + (event.key === 'ArrowUp' ? -1 : 1)
                        if (next < 0) field.current?.focus()
                        else available[next]?.focus()
                      }}
                    >
                      <span className="ws-result">
                        <strong>
                          <span className="sr-only">{onChoose ? 'Review ' : 'Compare '}</span>
                          <bdi>{title}</bdi>
                        </strong>
                        <bdi dir="ltr" className="ws-address">
                          {url}
                        </bdi>
                        {snippet && <bdi className="ws-snippet">{snippet}</bdi>}
                      </span>
                      {onChoose ? <ArrowRight size={17} aria-hidden /> : include}
                    </button>
                    {onChoose && eligible && (
                      <button
                        type="button"
                        className="icon-btn ws-add-site"
                        aria-label={
                          (chosen ? 'Remove ' : 'Add ') + title + (chosen ? ' from comparison' : ' to comparison')
                        }
                        title={chosen ? 'Remove from comparison' : 'Add to comparison'}
                        aria-pressed={chosen}
                        disabled={disabled}
                        onClick={() => toggleSite(url)}
                      >
                        {include}
                      </button>
                    )}
                  </li>
                )
              })}
            </ol>
          )}
        </div>
      )}
    </Modal>
  )
}
