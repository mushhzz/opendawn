import {
  ArrowRight,
  ArrowElbowDownRight,
  CheckCircle,
  CircleNotch,
  HandPalm,
  MagnifyingGlass,
  SkipForward,
  Stop,
  WarningCircle,
} from '@phosphor-icons/react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import {
  comparisonFocuses,
  comparisonPaths,
  comparisonUrl,
  researchSourceLimit,
  type ComparisonFocus,
  type ComparisonView,
} from '../../shared/browser.ts'
import { workspaceFetch } from '../connection.ts'
import { FindSites } from './FindSites.tsx'
import { discardResearch, researchOptions, SearchResearch, type ShareResearch } from './SearchResearch.tsx'

type Phase = 'edit' | 'planning' | 'ready' | 'running' | 'pausing' | 'manual' | 'stopping' | 'expired'
const labels: Record<ComparisonFocus, string> = {
  listed: 'Only listed pages',
  pricing: 'Pricing and plans',
  features: 'Product features',
  about: 'Company background',
}
type Props = {
  sites: string
  onSites: (value: string) => void
  initialRequest?: string
  query: string
  providerLabel?: string
  goalMode?: boolean
  onResearch: ShareResearch
  close: () => void
  back: (question?: string) => void
}

function prompt(focus: ComparisonFocus, query: string) {
  const subject = query.trim() ? ' for “' + query.trim() + '”' : ''
  const emphasis =
    focus === 'pricing'
      ? 'Compare published prices. Keep each plan, currency, unit and billing period together. Do not convert prices.'
      : focus === 'listed'
        ? 'Compare their key differences.'
        : 'Focus on ' + labels[focus].toLowerCase() + '.'
  return (
    'Make a comparison table of the selected sources' +
    subject +
    '. ' +
    emphasis +
    ' Cite every row. Mark missing details as unavailable in these excerpts.'
  )
}

class PlanError extends Error {
  limited: boolean
  constructor(message: string, limited: boolean) {
    super(message)
    this.limited = limited
  }
}
async function command(
  path: 'plan' | 'step' | 'stop',
  body: object,
  signal: AbortSignal,
): Promise<ComparisonView> {
  const res = await workspaceFetch('/api/web-search/compare/' + path, {
    ...researchOptions,
    signal: AbortSignal.any([signal, AbortSignal.timeout(14_000)]),
    body: JSON.stringify(body),
  })
  const result = await res.json()
  if (!res.ok)
    throw new PlanError(result.error || 'The research plan changed. Review it again.', res.status === 429)
  return result
}

export const siteLines = (sites: string) =>
  sites
    .split(/\r?\n/)
    .map((url) => url.trim())
    .filter(Boolean)

export function CompareSites({
  sites,
  onSites,
  initialRequest,
  query,
  providerLabel,
  goalMode,
  onResearch,
  close,
  back,
}: Props) {
  const [phase, setPhase] = useState<Phase>('edit')
  const [finding, setFinding] = useState(false)
  const [focus, setFocus] = useState<ComparisonFocus>('listed')
  const [view, setView] = useState<ComparisonView>()
  const [question, setQuestion] = useState(initialRequest)
  const [error, setError] = useState('')
  const [currentKey, setCurrentKey] = useState('')
  const current = useRef<AbortController | null>(null)
  const previous = useRef<AbortController | null>(null)
  const group = useRef('')
  const takeOver = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const explanation = useId()
  const lines = siteLines(sites)
  const urls = lines.map(comparisonUrl)
  const rejected = urls.findIndex((url) => !url)
  const problem =
    lines.length > researchSourceLimit
      ? 'Use up to six starting addresses.'
      : rejected >= 0
        ? 'Address ' + (rejected + 1) + ' needs a public HTTPS page without queries, sign-in details or actions.'
        : new Set(urls).size !== urls.length
          ? 'Remove the repeated address.'
          : ''
  const pending = view?.pages.filter((p) => p.state === 'queued') ?? []
  const visitingPage = pending.find((p) => p.key === currentKey)
  const roots = view?.pages.filter((p) => !p.parent) ?? []
  const read = view?.pages.filter((p) => p.state === 'read').length ?? 0
  const completed = (view?.pages.length ?? 0) - pending.length
  const paths = comparisonPaths[focus]
  const canEdit = phase === 'edit' || phase === 'planning'
  const active = phase === 'running' || phase === 'pausing'
  const starting = phase === 'ready' || phase === 'expired'
  const manual = phase === 'manual'
  const actionTitle = phase === 'stopping' ? 'Stopping' : manual ? 'You’re in control' : 'Reading sites'

  function discard() {
    takeOver.current = true
    current.current?.abort()
    previous.current?.abort()
    current.current = null
    previous.current = null
    if (group.current) discardResearch(group.current)
    group.current = ''
  }

  useEffect(() => discard, [])
  useLayoutEffect(() => {
    if (view?.review || phase === 'pausing' || phase === 'stopping' || phase === 'planning') return
    const target = phase === 'edit' ? box.current : heading.current
    target?.focus({ preventScroll: true })
    heading.current?.parentElement?.scrollTo(0, 0)
  }, [phase, view?.review, finding])

  useEffect(() => {
    if (!view || view.review || (!manual && phase !== 'ready')) return
    const timer = window.setTimeout(
      () => {
        setPhase('expired')
        setError('The preview expired. Review the addresses again.')
      },
      Math.max(0, view.expiresAt - Date.now()),
    )
    return () => window.clearTimeout(timer)
  }, [phase, manual, view])

  function edit() {
    discard()
    setView(undefined)
    setCurrentKey('')
    setError('')
    setPhase('edit')
  }

  function fail(reason: unknown, stage: Phase) {
    setError(
      reason instanceof PlanError
        ? reason.message
        : 'Couldn’t reach the local reader. Review the addresses to retry.',
    )
    setPhase(stage === 'edit' ? 'edit' : reason instanceof PlanError && reason.limited ? 'manual' : 'expired')
  }

  async function preview(event: MouseEvent) {
    if (!event.isTrusted || current.current || !urls.length || problem) return
    const control = new AbortController()
    current.current = control
    setError('')
    setPhase('planning')
    try {
      // Only the canonical destinations and the chosen link scope go to this
      // local endpoint. No site is contacted before Start reading.
      const plan = await command('plan', { urls, focus }, control.signal)
      if (current.current !== control) {
        discardResearch(plan.group)
        return
      }
      group.current = plan.group
      setView(plan)
      setPhase('ready')
    } catch (reason) {
      if (current.current === control) fail(reason, 'edit')
    } finally {
      if (current.current === control) current.current = null
    }
  }

  async function run(event: MouseEvent, step?: { key: string; skip: boolean }) {
    if (!event.isTrusted || current.current || !view || (phase !== 'ready' && !manual)) return
    const control = new AbortController()
    current.current = control
    takeOver.current = !!step
    setPhase(step ? 'pausing' : 'running')
    setError('')
    let snapshot = view
    try {
      // A single automatic run owns all steps. The server admits one pending
      // key at the exact revision, then returns the next bounded queue.
      while (current.current === control && !snapshot.review) {
        const key = step?.key || snapshot.pages.find((page) => page.state === 'queued')?.key
        if (!key) throw new Error()
        setCurrentKey(key)
        const next = await command(
          'step',
          {
            group: snapshot.group,
            cursor: snapshot.cursor,
            key,
            skip: step?.skip,
          },
          control.signal,
        )
        if (current.current !== control) return
        snapshot = next
        setView(snapshot)
        if (takeOver.current) break
      }
      if (current.current === control) setPhase('manual')
    } catch (reason) {
      if (current.current === control) fail(reason, 'manual')
    } finally {
      if (current.current === control) {
        setCurrentKey('')
        current.current = null
      }
    }
  }

  async function stop(event: MouseEvent) {
    if (!event.isTrusted || !view || (!active && !manual)) return
    takeOver.current = true
    const control = new AbortController()
    previous.current = current.current
    current.current = control
    setError('')
    setPhase('stopping')
    try {
      // Freeze the group first. Aborting the step request alone would
      // invalidate the whole group and lose the earlier reviewed pages.
      const ended = await command('stop', { group: view.group }, control.signal)
      if (current.current !== control) return
      setView(ended)
      setPhase('manual')
    } catch (reason) {
      if (current.current === control) fail(reason, 'expired')
    } finally {
      if (current.current === control) {
        previous.current?.abort()
        previous.current = null
        current.current = null
        setCurrentKey('')
      }
    }
  }

  if (finding)
    return (
      <FindSites
        existing={urls}
        onDone={(added) => {
          if (added.length) onSites([...lines, ...added].join('\n'))
          setFinding(false)
        }}
      />
    )

  if (view?.review)
    return (
      <SearchResearch
        offer={{ group: view.group, keys: [], expiresAt: view.expiresAt }}
        comparison={view}
        results={[]}
        initialRequest={question || prompt(focus, query)}
        providerLabel={providerLabel}
        goalMode={goalMode}
        onResearch={onResearch}
        close={close}
        back={(_, text) => {
          // Keep a drafted question, but regenerate a stock comparison
          // request if the user changes the navigation focus.
          setQuestion(!initialRequest && text === prompt(focus, query) ? undefined : text)
          edit()
        }}
      />
    )
  return (
    <>
      <div className="ws-review ws-sites">
        <h3 ref={heading} tabIndex={-1}>
          {canEdit ? 'Compare sites' : starting ? 'Review destinations' : actionTitle}
        </h3>
        {canEdit ? (
          <>
            <p className="ws-notice" id={explanation}>
              Enter up to six public pages, one per line, or look up names first.
            </p>
            {lines.length < researchSourceLimit && (
              <button
                type="button"
                className="btn border ws-find"
                disabled={phase === 'planning'}
                onClick={() => {
                  setError('')
                  setFinding(true)
                }}
              >
                <MagnifyingGlass size={15} aria-hidden /> Find by name
              </button>
            )}
            <label className="ws-question">
              Starting addresses
              <textarea
                data-autofocus
                ref={box}
                rows={Math.max(3, Math.min(lines.length, 6))}
                className="input ws-urls"
                placeholder={'example.org\nexample.com/pricing'}
                aria-describedby={explanation}
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                autoComplete="off"
                dir="ltr"
                aria-invalid={!!problem}
                maxLength={7200}
                value={sites}
                onChange={(e) => {
                  setError('')
                  onSites(e.target.value)
                }}
                readOnly={phase === 'planning'}
              />
            </label>
            <label className="ws-format">
              Navigation
              <select
                className="input"
                value={focus}
                disabled={phase === 'planning'}
                onChange={(e) => {
                  setError('')
                  setFocus(e.target.value as ComparisonFocus)
                }}
              >
                {comparisonFocuses.map((choice) => (
                  <option key={choice} value={choice}>
                    {labels[choice]}
                  </option>
                ))}
              </select>
            </label>
            <p className="ws-notice">
              {paths.length
                ? 'OpenDawn can follow one relevant link per starting page. Review the allowed paths next.'
                : 'OpenDawn will read only the listed pages. Choose a focus to follow a related link on each site.'}
            </p>
          </>
        ) : (
          view && (
            <>
              {starting ? (
                <p className="ws-notice">
                  Each site sees your IP address and the requested path. No sign-in, cookies, scripts or redirects.
                  Review the evidence before sharing anything with {providerLabel || 'the model'}.
                </p>
              ) : (
                <div className="ws-progress" role="status">
                  <span>
                    {completed} checked · {read} readable · {pending.length} left
                  </span>
                  {phase === 'running' && visitingPage && (
                    <span>
                      Reading <bdi dir="ltr">{visitingPage.url}</bdi>
                    </span>
                  )}
                  {phase === 'pausing' && <span>Pausing after this step…</span>}
                  {manual && <span>Choose a page to read or skip. Hand back to continue automatically.</span>}
                </div>
              )}
              {!!paths.length && starting && (
                <div className="ws-scope">
                  <strong>{labels[focus]}</strong>
                  <p>
                    Only when linked, read at most one of these paths on the same host as each starting page, with
                    or without a trailing slash.
                  </p>
                  <div>
                    {paths.map((path) => (
                      <code key={path}>{path}</code>
                    ))}
                  </div>
                </div>
              )}
              <ol className="ws-picks ws-itinerary" aria-label={starting ? 'Starting pages' : 'Reading progress'}>
                {view.pages.map((page) => {
                  const visiting = page.key === currentKey
                  return (
                    <li
                      key={page.key}
                      className={page.parent ? 'ws-subpage' : ''}
                      aria-current={visiting ? 'step' : undefined}
                    >
                      <span className="ws-marker" data-state={page.state} aria-hidden>
                        {visiting ? (
                          <CircleNotch className="spinning" size={17} />
                        ) : page.state === 'read' ? (
                          <CheckCircle size={17} />
                        ) : page.state === 'failed' ? (
                          <WarningCircle size={17} />
                        ) : page.state === 'skipped' ? (
                          <SkipForward size={16} />
                        ) : page.parent ? (
                          <ArrowElbowDownRight size={16} />
                        ) : (
                          roots.indexOf(page) + 1
                        )}
                      </span>
                      <div className="ws-result">
                        <strong>
                          <bdi>{page.title}</bdi>
                        </strong>
                        <bdi dir="ltr" className="ws-address">
                          {page.url}
                        </bdi>
                        {!starting && (
                          <span className={page.state === 'failed' ? 'ws-error' : 'ws-snippet'}>
                            {visiting
                              ? 'Reading…'
                              : page.state === 'read'
                                ? 'Read'
                                : page.state === 'failed'
                                  ? 'Couldn’t read'
                                  : page.state === 'skipped'
                                    ? 'Skipped'
                                    : page.parent
                                      ? 'Linked page'
                                      : 'Waiting'}
                            {page.note && ' · ' + page.note}
                          </span>
                        )}
                        {manual && page.sample && (
                          <p className="ws-quote" dir="auto">
                            {page.sample}
                          </p>
                        )}
                      </div>
                      {manual && page.state === 'queued' && (
                        <div className="ws-step-controls">
                          <button
                            type="button"
                            className="btn border"
                            aria-label={'Read ' + page.url}
                            onClick={(e) => run(e, { key: page.key, skip: false })}
                          >
                            Read
                          </button>
                          <button
                            type="button"
                            className="btn"
                            aria-label={'Skip ' + page.url}
                            onClick={(e) => run(e, { key: page.key, skip: true })}
                          >
                            Skip
                          </button>
                        </div>
                      )}
                    </li>
                  )
                })}
              </ol>
            </>
          )
        )}
        {(error || problem) && (
          <p role="alert" className="ws-error">
            {error || problem}
          </p>
        )}
      </div>
      <footer className="modal-footer ws-footer">
        {canEdit ? (
          <>
            <button
              type="button"
              className="btn"
              onClick={() => {
                discard()
                back(question)
              }}
            >
              Search results
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={!urls.length || !!problem || phase === 'planning'}
              onClick={preview}
            >
              <ArrowRight size={15} aria-hidden />
              Review sites
            </button>
          </>
        ) : starting ? (
          <>
            <button type="button" className="btn" onClick={edit}>
              Edit sites
            </button>
            {phase === 'ready' && (
              <button type="button" className="btn primary" onClick={(e) => run(e)}>
                <ArrowRight size={15} aria-hidden />
                Start reading
              </button>
            )}
          </>
        ) : (
          <>
            <button type="button" className="btn" onClick={stop} disabled={phase === 'stopping'}>
              <Stop size={14} aria-hidden />
              Stop and review
            </button>
            {manual ? (
              <button type="button" className="btn primary" onClick={(e) => run(e)}>
                Hand back
              </button>
            ) : (
              <button
                type="button"
                className="btn border"
                disabled={phase !== 'running'}
                onClick={() => {
                  takeOver.current = true
                  setPhase('pausing')
                }}
              >
                <HandPalm size={15} aria-hidden />
                Take control
              </button>
            )}
          </>
        )}
      </footer>
    </>
  )
}
