import { workspaceFetch } from '../connection.ts'
import { CheckIcon, CircleIcon, CopyIcon, GlobeSimpleIcon } from '@phosphor-icons/react'
import { useEffect, useRef, useState } from 'react'
import type { BrowserSource, BrowserView } from '../../shared/browser.ts'
import './browser.css'

type Citation = Pick<BrowserSource, 'title' | 'url'>

export function Sources({ sources }: { sources: Citation[] }) {
  const [copied, setCopied] = useState('')
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(''), 2600)
    return () => window.clearTimeout(timer)
  }, [copied])
  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(url)
    } catch {
      setCopied('failed')
    }
  }
  return (
    <details className="db-citations">
      <summary>
        {sources.length} {sources.length === 1 ? 'source' : 'sources'}
      </summary>
      {sources.map(({ title, url }) => (
        <div className="db-citation" key={url}>
          <div className="db-link-info">
            <strong>
              <bdi>{title || url}</bdi>
            </strong>
            <span dir="ltr">{url}</span>
          </div>
          <button
            type="button"
            aria-label={'Copy URL for ' + (title || url)}
            title="Copy URL"
            onClick={() => void copy(url)}
          >
            {copied === url ? <CheckIcon size={16} /> : <CopyIcon size={16} />}
          </button>
        </div>
      ))}
      <span role="status">
        {copied === 'failed' ? 'Select the address to copy it manually.' : copied ? 'URL copied' : ''}
      </span>
    </details>
  )
}

export function BrowserCard({
  title,
  url,
  sessionId,
  sources,
  onOpen,
}: {
  title: string
  url: string
  sessionId?: string
  sources?: Citation[]
  onOpen: (takeControl: boolean) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [current, setCurrent] = useState<BrowserView>()
  const [offline, setOffline] = useState(false)
  const live = current?.sessionId === sessionId ? current : undefined
  const closed = !sessionId || current?.mode === 'closed'
  const manual = live?.mode === 'manual'

  useEffect(() => {
    const node = ref.current
    if (!node || !sessionId) return
    const ctrl = new AbortController()
    let timer: number | undefined
    let pending = false
    let visible = false
    const refresh = async () => {
      window.clearTimeout(timer)
      if (pending || document.hidden || !visible || ctrl.signal.aborted) return
      pending = true
      let ended = false
      try {
        const response = await workspaceFetch('/api/browser/preview?session=' + encodeURIComponent(sessionId), {
          signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(9000)]),
          cache: 'no-store',
        })
        if (!response.ok) throw new Error()
        const result: BrowserView = await response.json()
        if (!ctrl.signal.aborted) {
          ended = result.mode === 'closed'
          setOffline(false)
          setCurrent(result)
        }
      } catch {
        if (!ctrl.signal.aborted) {
          setOffline(true)
          setCurrent(undefined)
        }
      } finally {
        pending = false
        if (!ctrl.signal.aborted && !ended) timer = window.setTimeout(refresh, 1800)
      }
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
      void refresh()
    })
    observer.observe(node)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearTimeout(timer)
      ctrl.abort()
      observer.disconnect()
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [sessionId])

  return (
    <div className="opendawn-browser-card" ref={ref}>
      <div className="db-card-title">
        <GlobeSimpleIcon size={16} />
        <span>{title || url}</span>
        {live && !closed && (
          <small>
            <CircleIcon weight="fill" size={7} />
            {manual ? 'You’re in control' : 'Live'}
          </small>
        )}
      </div>
      {closed ? (
        <div className="db-expired">Browser closed</div>
      ) : (
        <div className="db-card">
          {live?.frame && !manual ? (
            <button type="button" className="db-thumbnail" aria-label="View browser" onClick={() => onOpen(false)}>
              <img src={'data:image/jpeg;base64,' + live.frame} alt={live.title || title} />
            </button>
          ) : (
            <div className="db-card-wait" role="status">
              {manual
                ? 'Your page is private while you have control.'
                : offline
                  ? 'Reconnecting to the local browser…'
                  : 'Loading browser…'}
            </div>
          )}
          <div className="db-card-actions">
            <button type="button" title="Open browser in side panel" onClick={() => onOpen(false)}>
              Open browser
            </button>
            {!manual && live?.mode === 'assistant' && (
              <button type="button" onClick={() => onOpen(true)}>
                Take control
              </button>
            )}
          </div>
        </div>
      )}
      {!!sources?.length && <Sources sources={sources} />}
    </div>
  )
}
