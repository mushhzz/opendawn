import { ArrowRight, CircleNotch } from '@phosphor-icons/react'
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { workspaceFetch } from '../connection.ts'
import {
  browserSourceLimit,
  evidenceSample,
  researchSourceLimit,
  type ComparisonView,
  type SearchReview,
  type SearchOffer,
} from '../../shared/browser.ts'
import type { WebSearchResult } from '../../shared/web-search.ts'

type Format = 'chat' | 'document' | 'slides'
export type ShareResearch = (token: string, text: string, format?: Format) => Promise<boolean>
type Step = 'choose' | 'confirm' | 'reading' | 'review' | 'sending'

export const researchOptions: RequestInit = {
  method: 'POST',
  credentials: 'omit',
  cache: 'no-store',
  redirect: 'error',
  referrerPolicy: 'no-referrer',
  headers: { 'X-OpenDawn': '1', 'Content-Type': 'application/json' },
}

export function discardResearch(group: string) {
  void workspaceFetch('/api/web-search/cancel', {
    ...researchOptions,
    body: JSON.stringify({ group }),
    keepalive: true,
  }).catch(() => {}) // An unreachable server also expires the group.
}

type ResearchProps = {
  results: WebSearchResult[]
  offer: SearchOffer
  providerLabel?: string
  initialRequest: string
  back: (consumed: boolean, question: string) => void
  close: () => void
  onResearch: ShareResearch
  goalMode?: boolean
  comparison?: ComparisonView
}

const headings: Record<Step, string> = {
  choose: 'Select pages',
  confirm: 'Review destinations',
  reading: 'Reading pages',
  review: 'Choose excerpts',
  sending: 'Sending to OpenDawn',
}

function Evidence({ view, text, title }: { view: ComparisonView; text: string; title: string }) {
  const { matched, quote, truncated } = evidenceSample(text, view.focus)
  return (
    <div className="ws-evidence">
      {!matched && view.focus === 'pricing' && (
        <p className="ws-notice">No currency amount detected in this excerpt.</p>
      )}
      <p dir="auto" className="ws-quote">
        {quote}
      </p>
      {truncated && (
        <details>
          <summary>Full excerpt</summary>
          <div className="ws-excerpt" role="region" tabIndex={0} aria-label={'Excerpt from ' + title} dir="auto">
            {text}
          </div>
        </details>
      )}
    </div>
  )
}

export function SearchResearch({
  results,
  offer,
  providerLabel,
  initialRequest,
  back,
  close,
  onResearch,
  goalMode,
  comparison,
}: ResearchProps) {
  const [step, setStep] = useState<Step>(comparison?.review ? 'review' : 'choose')
  const [chosen, setChosen] = useState<string[]>([])
  const [review, setReview] = useState<SearchReview | undefined>(comparison?.review)
  const [included, setIncluded] = useState<string[]>([])
  const [question, setQuestion] = useState(initialRequest)
  const [format, setFormat] = useState<Format | ''>(comparison && !goalMode ? 'document' : '')
  const [error, setError] = useState('')
  const [expired, setExpired] = useState(false)
  const current = useRef<AbortController | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const expiresAt = review?.expiresAt ?? offer.expiresAt
  const items = results.flatMap((result, i) => {
    const key = offer.keys[i]
    return key ? [{ ...result, key }] : []
  })
  const busy = step === 'reading' || step === 'sending'
  const choose = step === 'choose'
  const ready = step === 'review' && !!included.length && !!question.trim() && question.length <= 20_000
  const invalid = expired || (choose ? !chosen.length : step === 'review' ? !ready : busy)
  const count = review?.results.filter((item) => item.text).length || 0
  const skipped = comparison?.pages.filter((item) => item.state === 'skipped').length || 0

  useLayoutEffect(() => {
    heading.current?.focus()
    heading.current?.parentElement?.scrollTo(0, 0)
  }, [step])
  useEffect(
    () => () => {
      current.current?.abort()
      current.current = null
    },
    [],
  )
  useEffect(() => {
    if (busy) return
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, expiresAt - Date.now()))
    return () => window.clearTimeout(timer)
  }, [busy, expiresAt])

  function leave() {
    if (step === 'confirm' && !expired) {
      setStep('choose')
      setError('')
      return
    }
    current.current?.abort()
    current.current = null
    back(expired || step !== 'choose', question)
  }

  async function next(event: MouseEvent<HTMLButtonElement>) {
    if (!event.isTrusted || current.current || invalid) return
    if (choose) {
      setStep('confirm')
      return
    }
    const reading = step === 'confirm'
    const control = new AbortController()
    current.current = control
    setStep(reading ? 'reading' : 'sending')
    setError('')
    const timeout = window.setTimeout(() => control.abort(), reading ? 31_000 : 10_000)
    let spent = false
    try {
      const res = await workspaceFetch('/api/web-search/' + (reading ? 'read' : 'share'), {
        ...researchOptions,
        body: JSON.stringify({ group: offer.group, choices: reading ? chosen : included }),
        signal: control.signal,
      })
      const payload = await res.json()
      if (current.current !== control) return
      control.signal.throwIfAborted()
      window.clearTimeout(timeout)
      if (!res.ok) {
        if (res.status === 410) setExpired(true)
        setError(payload.error || 'Unable to use this selection. Search again.')
        setStep(reading ? 'confirm' : 'review')
      } else if (reading) {
        setReview(payload as SearchReview)
        setStep('review')
      } else {
        spent = true
        const sent = await onResearch(payload.token, question.trim(), format || undefined)
        if (current.current !== control) return
        if (sent) close()
        else throw new Error()
      }
    } catch {
      if (current.current !== control) return
      setExpired(true)
      setStep(reading ? 'confirm' : 'review')
      setError(
        spent
          ? 'OpenDawn couldn’t confirm your request. Check chat before trying again.'
          : control.signal.aborted
            ? 'This request timed out. Search again to retry.'
            : 'Couldn’t reach OpenDawn. Search again to retry.',
      )
    } finally {
      window.clearTimeout(timeout)
      if (current.current === control) current.current = null
    }
  }

  return (
    <>
      <div className="ws-review">
        <h3 ref={heading} tabIndex={-1}>
          {comparison && step === 'review' ? 'Review evidence' : headings[step]}
        </h3>
        {(error || expired) && (
          <p className="ws-error" role="alert">
            {error || 'This selection expired. Search again for fresh results.'}
          </p>
        )}
        {!review ? (
          <>
            {choose ? (
              <p className="ws-notice" role="status">
                Select up to three public pages. {chosen.length} selected.
                {items.length < results.length ? ' Some links can only be opened individually.' : ''}
              </p>
            ) : (
              <p className="ws-notice">
                OpenDawn will request these exact pages once each. Sites can see your IP address. No sign-in, cookies
                or redirects. Review the excerpts before sharing.
              </p>
            )}
            <ol className="ws-picks" aria-label={choose ? 'Available pages' : 'Approved destinations'}>
              {items
                .filter((item) => choose || chosen.includes(item.key))
                .map(({ title, url, snippet, key }) => {
                  const checked = chosen.includes(key)
                  const info = (
                    <span className="ws-result">
                      <strong>
                        <bdi>{title}</bdi>
                      </strong>
                      <bdi className="ws-address" dir="ltr">
                        {url}
                      </bdi>
                      {choose && snippet && <bdi className="ws-snippet">{snippet}</bdi>}
                    </span>
                  )
                  return (
                    <li key={key}>
                      {choose ? (
                        <label>
                          <input
                            type="checkbox"
                            aria-label={'Select ' + title}
                            checked={checked}
                            disabled={!checked && chosen.length >= browserSourceLimit}
                            onChange={() =>
                              setChosen(checked ? chosen.filter((v) => v !== key) : [...chosen, key])
                            }
                          />
                          {info}
                        </label>
                      ) : (
                        info
                      )}
                    </li>
                  )
                })}
            </ol>
          </>
        ) : (
          <>
            <p className="ws-notice" role="status">
              {comparison ? (
                <>
                  {count} readable
                  {review.results.length > count && ' · ' + (review.results.length - count) + ' failed'}
                  {skipped > 0 && ' · ' + skipped + ' skipped'}
                  {count ? '. Select up to six excerpts.' : '. Edit the sites to try again.'}
                </>
              ) : count ? (
                count + ' of ' + review.results.length + ' readable. Select the excerpts to send.'
              ) : (
                'No readable pages. Return to search to try another source or open a result individually.'
              )}
            </p>
            {!!count && (
              <>
                {goalMode ? (
                  <div className="ws-question">
                    <strong>For your plan</strong>
                    <span className="ws-goal">{question}</span>
                  </div>
                ) : (
                  <>
                    <label className="ws-question">
                      Your request
                      <textarea
                        className="input"
                        rows={3}
                        maxLength={20000}
                        value={question}
                        placeholder="What should OpenDawn do with these sources?"
                        spellCheck={false}
                        autoComplete="off"
                        readOnly={busy}
                        onChange={(event) => setQuestion(event.target.value)}
                      />
                    </label>
                    {!question.trim() && (
                      <p className="ws-notice" role="status">
                        Enter a request to continue.
                      </p>
                    )}
                    {question.length > 20000 && (
                      <p role="alert" className="ws-error">
                        Shorten your request to 20,000 characters.
                      </p>
                    )}
                    <label className="ws-format">
                      Output
                      <select
                        className="input"
                        value={format}
                        disabled={busy}
                        onChange={(event) => setFormat(event.target.value as Format | '')}
                      >
                        <option value="">Auto</option>
                        <option value="chat">Reply in chat</option>
                        <option value="document">Document</option>
                        <option value="slides">Slides</option>
                      </select>
                    </label>
                  </>
                )}
                <p className="ws-notice">
                  {goalMode
                    ? 'Your plan can use the selected excerpts, titles and URLs with '
                    : 'Your request and selected excerpts, titles and URLs will go to '}
                  {providerLabel || 'your local model'}. Review within five minutes.
                </p>
              </>
            )}
            <ol className={comparison ? 'ws-picks ws-comparison-evidence' : 'ws-picks'} aria-label="Excerpts">
              {review.results.map(({ key, title, url, text, error }) => {
                const checked = included.includes(key)
                const info = (
                  <span className="ws-result">
                    <strong>
                      <bdi>{title}</bdi>
                    </strong>
                    <bdi className="ws-address" dir="ltr">
                      {url}
                    </bdi>
                  </span>
                )
                return (
                  <li key={key}>
                    {text ? (
                      <>
                        <label>
                          <input
                            type="checkbox"
                            aria-label={'Share ' + title}
                            checked={checked}
                            disabled={busy || (!checked && included.length >= researchSourceLimit)}
                            onChange={() =>
                              setIncluded(checked ? included.filter((v) => v !== key) : [...included, key])
                            }
                          />
                          {info}
                        </label>
                        {comparison ? (
                          <Evidence view={comparison} text={text} title={title} />
                        ) : (
                          <div
                            className="ws-excerpt"
                            role="region"
                            tabIndex={0}
                            aria-label={'Excerpt from ' + title}
                            dir="auto"
                          >
                            {text}
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        {info}
                        <p className="ws-error">{error}</p>
                      </>
                    )}
                  </li>
                )
              })}
            </ol>
          </>
        )}
      </div>
      <footer className="modal-footer ws-footer">
        {step !== 'sending' && (
          <button type="button" className="btn" onClick={leave}>
            {comparison
              ? 'Edit sites'
              : step === 'reading'
                ? 'Cancel reading'
                : step === 'review' || expired
                  ? 'Back to search'
                  : 'Back'}
          </button>
        )}
        {!expired && (!review || count > 0) && (
          <button type="button" className="btn primary" disabled={invalid} onClick={next}>
            {busy ? (
              <CircleNotch className="spinning" size={15} aria-hidden />
            ) : (
              <ArrowRight size={15} aria-hidden />
            )}
            {choose
              ? 'Review pages'
              : step === 'confirm'
                ? 'Read pages'
                : step === 'reading'
                  ? 'Reading…'
                  : step === 'sending'
                    ? 'Sending…'
                    : included.length
                      ? (goalMode ? 'Use ' : 'Send ') +
                        included.length +
                        (included.length === 1 ? ' excerpt' : ' excerpts')
                      : goalMode
                        ? 'Use in plan'
                        : 'Send to OpenDawn'}
          </button>
        )}
      </footer>
    </>
  )
}
