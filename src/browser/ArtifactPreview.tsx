import { workspaceFetch } from '../connection.ts'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import DOMPurify from 'dompurify'
import {
  ArrowClockwise,
  CircleNotch,
  Desktop,
  DeviceMobile,
  Keyboard,
  Play,
  ShieldCheck,
  Stop,
  X,
} from '@phosphor-icons/react'
import type { ArtifactKind } from '../../shared/app.ts'
import type { BrowserInput } from '../../shared/browser.ts'
import { request } from '../workspace.tsx'
import { IconButton } from '../ui.tsx'
import { BrowserFrame } from './BrowserPanel.tsx'
import './preview.css'

interface PreviewProps {
  body: string
  title: string
  kind: ArtifactKind
}

const staticCsp = [
  "default-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "style-src 'unsafe-inline'",
  'img-src data:',
  'font-src data:',
].join('; ')

function staticDocument(html: string) {
  if (!DOMPurify.isSupported || !html.trim() || html.length > 900000) return
  try {
    // Parse into a detached document. Never mount its nodes in OpenDawn.
    const root = DOMPurify.sanitize(html, {
      WHOLE_DOCUMENT: true,
      RETURN_DOM: true,
      USE_PROFILES: { html: true, svg: true, svgFilters: true },
      FORBID_TAGS: [
        'script',
        'meta',
        'link',
        'base',
        'object',
        'embed',
        'iframe',
        'frame',
        'form',
        'portal',
        'template',
        'noscript',
        'audio',
        'video',
        'source',
        'track',
        'foreignObject',
        'animate',
        'animateTransform',
        'animateMotion',
        'set',
      ],
      FORBID_ATTR: [
        'href',
        'xlink:href',
        'action',
        'formaction',
        'srcdoc',
        'srcset',
        'target',
        'download',
        'ping',
        'autofocus',
        'accesskey',
        'contenteditable',
        'background',
        'poster',
        'formtarget',
        'autoplay',
      ],
    })
    if (!root) return
    const head = root.querySelector('head')
    if (!head || root.localName !== 'html') return
    for (const node of root.querySelectorAll('[src]')) {
      if (
        node.localName !== 'img' ||
        !/^data:image\/(png|jpeg|gif|webp|avif);base64,[a-z0-9+/=]+$/i.test(node.getAttribute('src') || '')
      )
        node.removeAttribute('src')
    }
    for (const field of root.querySelectorAll('input,textarea,select')) {
      field.setAttribute('autocomplete', 'off')
      field.setAttribute('disabled', '')
    }
    const csp = root.ownerDocument.createElement('meta')
    csp.httpEquiv = 'Content-Security-Policy'
    csp.content = staticCsp
    head.prepend(csp)
    return '<!doctype html>' + root.outerHTML
  } catch {
    return
  }
}

type Frame = { id: string; frame?: string; scriptError: boolean }
type Run = {
  id?: string
  controller: AbortController
  refresh: () => void
  queue: BrowserInput[]
  timer?: number
}

function reduced() {
  return (
    document.documentElement.dataset.motion === 'reduced' || matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

export function ArtifactPreview({ body, title, kind }: PreviewProps) {
  const html = useMemo(() => staticDocument(body), [body])
  const [phone, setPhone] = useState(false)
  const [revision, reload] = useState(0)
  const [confirm, setConfirm] = useState(false)
  const [running, setRunning] = useState(false)
  const [typing, setTyping] = useState(false)
  const [snapshot, setSnapshot] = useState<Frame>()
  const [error, setError] = useState('')
  const current = useRef<Run | undefined>(undefined)

  const dispose = useCallback(() => {
    const active = current.current
    if (!active) return
    current.current = undefined
    window.clearTimeout(active.timer)
    active.controller.abort()
    if (active.id)
      void workspaceFetch('/api/preview/close', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-OpenDawn': '1' },
        body: JSON.stringify({ id: active.id }),
        keepalive: true,
      }).catch(() => {})
  }, [])
  const stop = useCallback(() => {
    dispose()
    setRunning(false)
    setSnapshot(undefined)
    setConfirm(false)
    setTyping(false)
    setError('')
  }, [dispose])
  useEffect(() => {
    stop()
    // Never silently execute a new revision, even with the same filename.
    const hide = () => {
      if (document.hidden) stop()
    }
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('pagehide', dispose)
    return () => {
      document.removeEventListener('visibilitychange', hide)
      window.removeEventListener('pagehide', dispose)
      dispose()
    }
  }, [body, kind, title, dispose, stop])

  const input = useCallback((action: BrowserInput) => {
    const run = current.current
    if (!run) return
    const queue = run.queue
    if (action.kind === 'move' && queue.at(-1)?.kind === 'move') queue.pop()
    if (queue.length < 48) queue.push(action)
    if (run.timer !== undefined) {
      window.clearTimeout(run.timer)
      run.timer = undefined
      run.refresh()
    }
  }, [])

  // One serialized request at a time, with bounded input. Scripts only run in
  // the separate process. The interactive surface consumes pixels, never HTML.
  function start() {
    if (current.current || kind !== 'page') return
    const run: Run = { controller: new AbortController(), queue: [], refresh }
    let still = 0
    current.current = run
    setRunning(true)
    setConfirm(false)
    setError('')
    async function refresh() {
      if (current.current !== run) return
      run.timer = undefined
      try {
        const next = await request<Frame>(
          run.id ? '/preview/frame' : '/preview/start',
          run.id ? { id: run.id, actions: run.queue.splice(0) } : { html: body, phone, reducedMotion: reduced() },
          'POST',
          run.controller.signal,
        )
        if (current.current !== run) return
        run.id = next.id
        still = next.frame ? 0 : still + 1
        setSnapshot((before) =>
          next.frame || !before
            ? next
            : next.scriptError === before.scriptError
              ? before
              : { ...before, scriptError: next.scriptError },
        )
        run.timer = window.setTimeout(refresh, run.queue.length ? 0 : still > 5 ? 600 : 100)
      } catch (cause) {
        if (current.current !== run) return
        stop()
        setError(cause instanceof Error ? cause.message : 'Preview unavailable.')
      }
    }
    void refresh()
  }

  return (
    <section className="dp-preview" aria-label={title + ' preview'}>
      <header className="dp-controls">
        {confirm ? (
          <div className="dp-confirm">
            <span>Run this page’s JavaScript offline? It can read what you type. Use sample data.</span>
            <button type="button" className="btn" onClick={() => setConfirm(false)}>
              Cancel
            </button>
            <button type="button" className="btn primary" onClick={start}>
              Run offline
            </button>
          </div>
        ) : (
          <>
            <span className="dp-status">
              {running && !snapshot ? <CircleNotch size={16} className="spinning" /> : <ShieldCheck size={16} />}
              {running
                ? snapshot
                  ? 'Running offline'
                  : 'Starting…'
                : kind === 'page'
                  ? 'Scripts off'
                  : 'Preview'}
            </span>
            {running && snapshot && (
              <IconButton
                icon={Keyboard}
                label="Type sample text"
                aria-pressed={typing}
                onClick={() => setTyping(!typing)}
              />
            )}
            {!running && (
              <IconButton
                icon={ArrowClockwise}
                label={kind === 'motion' ? 'Replay animation' : 'Refresh preview'}
                onClick={() => reload((v) => v + 1)}
              />
            )}
            <IconButton
              icon={phone ? Desktop : DeviceMobile}
              label={phone ? 'Fit preview to panel' : 'Preview on phone'}
              disabled={running && !snapshot}
              onClick={() => {
                if (running) input({ kind: 'viewport', phone: !phone })
                setPhone(!phone)
              }}
            />
            {running ? (
              <button type="button" className="btn" onClick={stop}>
                <Stop weight="fill" />
                Stop
              </button>
            ) : (
              kind === 'page' &&
              html && (
                <button type="button" className="btn" onClick={() => setConfirm(true)}>
                  <Play weight="fill" />
                  Run
                </button>
              )
            )}
          </>
        )}
      </header>
      {(error || snapshot?.scriptError) && (
        <p className="dp-report" role="status">
          {error || 'A script reported an error. Check the page source.'}
          {error && <IconButton label="Dismiss error" icon={X} size={14} onClick={() => setError('')} />}
        </p>
      )}
      {typing && snapshot && (
        <form
          className="dp-type"
          onSubmit={(event) => {
            event.preventDefault()
            const field = event.currentTarget.querySelector('input')!
            if (field.value) input({ kind: 'type', text: field.value })
            setTyping(false)
          }}
        >
          <input
            autoFocus
            maxLength={4096}
            autoComplete="off"
            placeholder="Type sample text"
            aria-label="Sample text for preview"
          />
          <button className="btn" type="submit">
            Insert
          </button>
        </form>
      )}
      <div className="dp-stage" data-phone={phone}>
        {snapshot ? (
          <BrowserFrame
            preview
            input={input}
            view={{ id: snapshot.id, frame: snapshot.frame, mode: 'manual', title, url: '' }}
          />
        ) : html ? (
          <iframe
            key={revision}
            sandbox=""
            referrerPolicy="no-referrer"
            allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'"
            title={title}
            srcDoc={html}
          />
        ) : (
          <p className="dp-unavailable">No preview available. Open the source to check this page.</p>
        )}
      </div>
    </section>
  )
}
