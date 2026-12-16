import { CaretLeftIcon, CircleNotchIcon } from '@phosphor-icons/react'
import { useEffect, useRef, useState } from 'react'
import {
  browserSourceLimit,
  type BrowserLink,
  type BrowserLinks,
  type BrowserReading,
  type BrowserReview,
} from '../../shared/browser.ts'
import { request } from './useBrowser.ts'

type Phase = 'loading' | 'choose' | 'confirm' | 'visiting' | 'review' | 'sharing' | 'failed'

interface Props {
  id: string
  visiting?: string
  onCancel: () => void
  onShare: (reading: BrowserReading) => void
}

const heading = {
  loading: 'Finding links…',
  choose: 'Explore links',
  confirm: 'Review destinations',
  visiting: 'Reading pages…',
  review: 'Review sources',
  sharing: 'Sharing with OpenDawn…',
  failed: 'Couldn’t finish reading',
} as const

function Address({ item }: { item: Pick<BrowserLink, 'title' | 'url'> }) {
  return (
    <span className="db-link-info">
      <strong>
        <bdi>{item.title || item.url}</bdi>
      </strong>
      <span dir="ltr">{item.url}</span>
    </span>
  )
}

function Excerpt({ text, label, current = false }: { text: string; label?: string; current?: boolean }) {
  return (
    <details className="db-excerpt">
      <summary aria-label={label ? 'Read excerpt for ' + label : undefined}>
        {current ? 'Read current page text' : 'Read excerpt'}
      </summary>
      <p dir="auto">{text || 'No visible text.'}</p>
    </details>
  )
}

export function ExploreLinks({ id, visiting, onCancel, onShare }: Props) {
  const [phase, setPhase] = useState<Phase>('loading')
  const [items, setItems] = useState<BrowserLink[]>([])
  const [pageText, setPageText] = useState('')
  const [filter, setFilter] = useState('')
  const [choices, setChoices] = useState<string[]>([])
  const [review, setReview] = useState<BrowserReview>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const group = useRef<string>(undefined)
  const control = useRef<AbortController>(undefined)
  const title = useRef<HTMLHeadingElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const waiting = phase === 'loading' || phase === 'visiting' || phase === 'sharing'

  function failed(reason: unknown) {
    setError(reason instanceof Error ? reason.message : 'The local browser did not respond.')
    setPhase('failed')
  }

  useEffect(() => {
    const ctrl = new AbortController()
    control.current = ctrl
    const timer = window.setTimeout(async () => {
      try {
        const data = await request<BrowserLinks>(
          'links',
          { id },
          AbortSignal.any([ctrl.signal, AbortSignal.timeout(9000)]),
        )
        if (ctrl.signal.aborted) return
        group.current = data.group
        setItems(data.items)
        setPageText(data.pageText)
        setFilter('')
        setPhase('choose')
      } catch (reason) {
        if (!ctrl.signal.aborted) failed(reason)
      }
    }, 0)
    return () => {
      window.clearTimeout(timer)
      ctrl.abort()
      if (group.current) {
        void request('cancel-links', { id, action: { group: group.current } }, AbortSignal.timeout(4000)).catch(
          () => {},
        )
        group.current = undefined
      }
    }
  }, [id, attempt])
  useEffect(() => {
    content.current?.scrollTo(0, 0)
    title.current?.focus({ preventScroll: true })
  }, [phase])

  async function visit() {
    const signal = control.current?.signal
    if (!signal || signal.aborted || phase !== 'confirm') return
    setPhase('visiting')
    try {
      const data = await request<BrowserReview>(
        'visit-links',
        { id, action: { group: group.current, choices } },
        AbortSignal.any([signal, AbortSignal.timeout(48000)]),
      )
      if (signal.aborted) return
      setReview(data)
      setChoices(data.results.filter((result) => result.text).map((result) => result.key))
      setPhase('review')
    } catch (reason) {
      if (!signal.aborted) failed(reason)
    }
  }

  async function share() {
    const signal = control.current?.signal
    if (!signal || signal.aborted || phase !== 'review') return
    setPhase('sharing')
    try {
      const data = await request<{ reading: BrowserReading }>(
        'share-links',
        { id, action: { group: group.current, choices } },
        AbortSignal.any([signal, AbortSignal.timeout(9000)]),
      )
      if (signal.aborted) return
      group.current = undefined
      onShare(data.reading)
    } catch (reason) {
      if (!signal.aborted) failed(reason)
    }
  }

  function toggle(key: string) {
    setChoices((selected) =>
      selected.includes(key) ? selected.filter((k) => k !== key) : [...selected, key].slice(0, browserSourceLimit),
    )
  }

  const selected = items.filter((item) => choices.includes(item.key))
  const query = filter.trim().toLowerCase()
  const matches = items.filter(({ title, url }) => (title + ' ' + url).toLowerCase().includes(query))
  const current = selected.find((item) => item.key === visiting)
  const listing = phase === 'choose' ? matches : phase === 'confirm' || phase === 'visiting' ? selected : []
  const retry = phase === 'failed' || (phase === 'review' && !review?.results.some((item) => item.text))
  return (
    <div
      className="db-explore"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || phase === 'sharing') return
        event.stopPropagation()
        event.preventDefault()
        onCancel()
      }}
    >
      <button className="db-back" type="button" disabled={phase === 'sharing'} onClick={onCancel}>
        <CaretLeftIcon size={15} />
        Back to page
      </button>
      <div className="db-explore-content" ref={content}>
        <h3 ref={title} tabIndex={-1}>
          {waiting && <CircleNotchIcon size={20} className="db-spinner" />}
          {heading[phase]}
        </h3>
        {phase === 'choose' &&
          (items.length ? (
            <p>Choose up to {browserSourceLimit} public pages. You’ll review the addresses before any visits.</p>
          ) : (
            <p>
              No eligible links here. Explore links looks for plain HTTPS pages without downloads, account actions
              or query strings.
            </p>
          ))}
        {phase === 'choose' && pageText && <Excerpt text={pageText} current />}
        {phase === 'choose' && items.length > 8 && (
          <input
            type="search"
            aria-label="Filter links"
            placeholder="Filter links"
            className="db-filter"
            value={filter}
            onChange={(event) => setFilter(event.currentTarget.value)}
            autoComplete="off"
            spellCheck={false}
            maxLength={160}
          />
        )}
        {phase === 'choose' && query && !matches.length && <p role="status">No matching links.</p>}
        {phase === 'confirm' && (
          <p>
            Each site can see your network address. OpenDawn will request these pages once without sign-ins or scripts.
            Review the text before you share it.
          </p>
        )}
        {phase === 'visiting' && (
          <p role="status">
            {current ? (
              <>
                Reading <bdi dir="ltr">{current.url}</bdi>
              </>
            ) : (
              'Opening the approved pages one at a time.'
            )}
          </p>
        )}
        {phase === 'review' && (
          <p>
            Share the original excerpt and checked sources with your chosen model. A remote model receives this
            text and the page addresses.
          </p>
        )}
        {error && (
          <p className="db-link-error" role="alert">
            {error}
          </p>
        )}
        {listing.map((item) => (
          <div className="db-link-row" key={item.key}>
            {phase === 'choose' ? (
              <label>
                <input
                  type="checkbox"
                  checked={choices.includes(item.key)}
                  disabled={!choices.includes(item.key) && choices.length >= browserSourceLimit}
                  onChange={() => toggle(item.key)}
                />
                <Address item={item} />
              </label>
            ) : (
              <Address item={item} />
            )}
          </div>
        ))}
        {review && phase === 'review' && (
          <>
            <div className="db-link-row">
              <small>Original page</small>
              <Address item={review.root} />
              <Excerpt text={review.root.text} label="the original page" />
            </div>
            {review.results.map((result) => (
              <div className="db-link-row" key={result.key}>
                {result.text ? (
                  <>
                    <label>
                      <input
                        type="checkbox"
                        checked={choices.includes(result.key)}
                        onChange={() => toggle(result.key)}
                      />
                      <Address item={result} />
                    </label>
                    <Excerpt text={result.text} label={result.title || result.url} />
                  </>
                ) : (
                  <>
                    <Address item={result} />
                    <p className="db-link-error">{result.error}</p>
                  </>
                )}
              </div>
            ))}
          </>
        )}
      </div>
      <footer className="db-actions db-research-actions">
        {phase === 'choose' && items.length > 0 && (
          <span role="status">
            {choices.length} of {browserSourceLimit} selected
          </span>
        )}
        {phase !== 'choose' && phase !== 'sharing' && (
          <button
            type="button"
            className="db-action"
            onClick={() => (phase === 'confirm' ? setPhase('choose') : onCancel())}
          >
            {phase === 'confirm' ? 'Edit selection' : 'Cancel'}
          </button>
        )}
        {phase === 'choose' && items.length > 0 && (
          <button
            type="button"
            className="db-action db-primary"
            disabled={!choices.length}
            onClick={() => setPhase('confirm')}
          >
            Review links
          </button>
        )}
        {phase === 'confirm' && (
          <button type="button" className="db-action db-primary" onClick={() => void visit()}>
            Visit {choices.length} {choices.length === 1 ? 'link' : 'links'}
          </button>
        )}
        {phase === 'review' && !retry && (
          <button
            type="button"
            className="db-action db-primary"
            disabled={!choices.length}
            onClick={() => void share()}
          >
            Share with OpenDawn
          </button>
        )}
        {retry && (
          <button
            type="button"
            className="db-action db-primary"
            onClick={() => {
              setError('')
              setReview(undefined)
              setChoices([])
              setPhase('loading')
              setAttempt((n) => n + 1)
            }}
          >
            Try again
          </button>
        )}
      </footer>
    </div>
  )
}
