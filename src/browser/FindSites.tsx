import { ArrowRight, CircleNotch, MagnifyingGlass, Stop } from '@phosphor-icons/react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { comparisonUrl, researchAddress, researchSourceLimit } from '../../shared/browser.ts'
import { validSearchQuery, type WebSearchResult } from '../../shared/web-search.ts'
import { workspaceFetch } from '../connection.ts'
import { researchOptions } from './SearchResearch.tsx'

const providers = {
  wikidata: {
    label: 'Wikidata',
    detail:
      'Look up each name and the website listed for its closest match. Wikidata receives the name and the matched item ID.',
  },
  wikipedia: {
    label: 'Wikipedia',
    detail: 'Find English reference articles. Wikimedia receives each search.',
  },
  searxng: {
    label: 'SearXNG',
    detail:
      'Find sites on the wider web. Your configured SearXNG server and its search engines may receive each search.',
  },
}
type Stage = 'edit' | 'preview' | 'running' | 'results'
type Match = { term: string; results: WebSearchResult[] }

/** The server handles one search at a time with at least a second between
 * queries. Wait after completion, and stop promptly on any cancellation. */
async function waitForNext(signal: AbortSignal) {
  signal.throwIfAborted()
  await new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      signal.removeEventListener('abort', stop)
      resolve()
    }, 1100)
    function stop() {
      window.clearTimeout(timeout)
      reject(signal.reason)
    }
    signal.addEventListener('abort', stop, { once: true })
  })
}

type Props = {
  existing: string[]
  onDone: (added: string[]) => void
}

export function FindSites({ existing, onDone }: Props) {
  const [stage, setStage] = useState<Stage>('edit')
  const [provider, setProvider] = useState<keyof typeof providers>('wikidata')
  const [raw, setRaw] = useState('')
  const [matches, setMatches] = useState<Match[]>([])
  const [chosen, setChosen] = useState<string[]>([])
  const [error, setError] = useState('')
  const current = useRef<AbortController | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const description = useId()
  const terms = raw
    .split(/\r?\n/)
    .map((term) => term.trim())
    .filter(Boolean)
  const warning =
    terms.length > researchSourceLimit
      ? 'Enter up to six searches.'
      : terms.some((term) => !validSearchQuery(term))
        ? 'Use up to 240 characters per search without control characters.'
        : new Set(terms.map((term) => term.toLowerCase())).size < terms.length
          ? 'Remove repeated searches.'
          : ''
  const ready = terms.length > 0 && !warning
  const running = stage === 'running'
  const results = stage === 'results'
  const source = providers[provider]
  const available = researchSourceLimit - existing.length

  useEffect(
    () => () => {
      current.current?.abort()
      current.current = null
    },
    [],
  )
  useLayoutEffect(() => {
    const target = stage === 'edit' ? input.current : heading.current
    target?.focus({ preventScroll: true })
    heading.current?.parentElement?.scrollTo(0, 0)
  }, [stage])

  function goBack() {
    if (stage === 'edit') return onDone([])
    if (running) {
      current.current?.abort()
      current.current = null
      setStage('results')
      return
    }
    setChosen([])
    setMatches([])
    setError('')
    setStage('edit')
  }

  async function find(event: MouseEvent) {
    if (!event.isTrusted || !ready || current.current || stage !== 'preview') return
    setStage('running')
    const control = new AbortController()
    current.current = control
    const seen = new Set(existing)
    try {
      for (const [i, term] of terms.entries()) {
        if (i) await waitForNext(control.signal)
        control.signal.throwIfAborted()
        const response = await workspaceFetch('/api/web-search', {
          ...researchOptions,
          body: JSON.stringify({ provider, query: term }),
          signal: AbortSignal.any([control.signal, AbortSignal.timeout(12_000)]),
        })
        const data = await response.json()
        if (current.current !== control) return
        if (!response.ok || !Array.isArray(data.results)) {
          setError(data.error || 'Search is unavailable. Try again later.')
          break
        }
        const rows = (data.results as WebSearchResult[])
          .filter(
            ({ url, title }) =>
              !!url && comparisonUrl(url) === url && researchAddress(url, title) === url && !seen.has(url),
          )
          .slice(0, 3)
        for (const row of rows) seen.add(row.url)
        setMatches((completed) => [...completed, { term, results: rows }])
      }
    } catch {
      if (current.current === control) setError('Search stopped. Check your connection or try a different source.')
    } finally {
      if (current.current === control) {
        current.current = null
        setStage('results')
      }
    }
  }

  return (
    <>
      <div className="ws-review ws-sites">
        <h3 tabIndex={-1} ref={heading}>
          {stage === 'edit'
            ? 'Find sites by name'
            : stage === 'preview'
              ? 'Review searches'
              : running
                ? 'Finding sites'
                : 'Choose addresses'}
        </h3>
        {stage === 'edit' ? (
          <>
            <p className="ws-notice" id={description}>
              Enter one public name or search per line. Leave private details out.
            </p>
            <label className="ws-question">
              Names or searches
              <textarea
                className="input"
                rows={5}
                ref={input}
                spellCheck={false}
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                placeholder={'Company name\nAnother company'}
                value={raw}
                maxLength={1600}
                aria-describedby={description}
                aria-invalid={!!warning}
                onChange={(e) => setRaw(e.target.value)}
              />
            </label>
            <label className="ws-format">
              Source
              <select
                value={provider}
                className="input"
                onChange={(e) => setProvider(e.target.value as keyof typeof providers)}
              >
                {Object.entries(providers).map(([value, p]) => (
                  <option key={value} value={value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            <p className="ws-notice">{source.detail}</p>
          </>
        ) : results ? (
          <>
            <p className="ws-notice" role="status">
              {matches.length} of {terms.length} searches finished. Add up to {available}{' '}
              {available === 1 ? 'address' : 'addresses'}. Matches can be outdated or incorrect. No result page has
              been opened.
            </p>
            <ol className="ws-picks ws-matches" aria-label="Suggested sites">
              {matches.map(({ term, results: rows }) => (
                <li key={term}>
                  <strong>
                    <bdi>{term}</bdi>
                  </strong>
                  {!rows.length && (
                    <p className="ws-notice">
                      No new eligible addresses. Try a more specific name or paste a direct link.
                    </p>
                  )}
                  {rows.map(({ title, url, snippet }) => {
                    const checked = chosen.includes(url)
                    return (
                      <label key={url}>
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!checked && chosen.length >= available}
                          aria-label={'Add ' + url}
                          onChange={() =>
                            setChosen(checked ? chosen.filter((choice) => choice !== url) : [...chosen, url])
                          }
                        />
                        <span className="ws-result">
                          <bdi>{title}</bdi>
                          <bdi dir="ltr" className="ws-address">
                            {url}
                          </bdi>
                          {snippet && <bdi className="ws-snippet">{snippet}</bdi>}
                        </span>
                      </label>
                    )
                  })}
                </li>
              ))}
            </ol>
          </>
        ) : (
          <>
            <p className="ws-notice">{source.detail} No result page will open during this search.</p>
            {running && (
              <p className="ws-notice" role="status">
                {matches.length} of {terms.length} finished
              </p>
            )}
            <ol className="ws-picks ws-matches" aria-label="Search terms to send">
              {terms.map((term, i) => (
                <li key={term}>
                  <bdi>{term}</bdi>
                  {running && (
                    <span className="ws-snippet">
                      {matches[i]
                        ? matches[i].results.length + ' found'
                        : i === matches.length
                          ? 'Searching…'
                          : 'Waiting'}
                    </span>
                  )}
                </li>
              ))}
            </ol>
          </>
        )}
        {(warning || error) && (
          <p className="ws-error" role="alert">
            {warning || error}
          </p>
        )}
      </div>
      <footer className="modal-footer ws-footer">
        <button type="button" className="btn" onClick={goBack}>
          {running && <Stop size={15} aria-hidden />}
          {running ? 'Stop search' : stage === 'edit' ? 'Back to sites' : 'Edit searches'}
        </button>
        {stage === 'edit' ? (
          <button type="button" className="btn primary" disabled={!ready} onClick={() => setStage('preview')}>
            <ArrowRight size={15} aria-hidden />
            Review searches
          </button>
        ) : results ? (
          <button type="button" className="btn primary" onClick={() => onDone(chosen)}>
            {chosen.length ? 'Add ' + chosen.length + (chosen.length === 1 ? ' site' : ' sites') : 'Back to sites'}
          </button>
        ) : (
          <button type="button" className="btn primary" disabled={running} onClick={find}>
            {running ? (
              <CircleNotch className="spinning" size={15} aria-hidden />
            ) : (
              <MagnifyingGlass size={15} aria-hidden />
            )}
            {running ? 'Searching…' : 'Search ' + source.label}
          </button>
        )}
      </footer>
    </>
  )
}
