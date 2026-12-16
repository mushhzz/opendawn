import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  ArrowClockwiseIcon,
  ArrowsInSimpleIcon,
  ArrowsOutSimpleIcon,
  CircleIcon,
  CaretLeftIcon,
  CaretRightIcon,
  CircleNotchIcon,
  DesktopIcon,
  DeviceMobileIcon,
  GlobeSimpleIcon,
  KeyboardIcon,
  LinkSimpleIcon,
  LockSimpleIcon,
  CompassIcon,
  PowerIcon,
  XIcon,
} from '@phosphor-icons/react'
import { browserKeys, type BrowserInput, type BrowserReading, type BrowserView } from '../../shared/browser.ts'
import { useBrowser } from './useBrowser.ts'
import { ExploreLinks } from './ExploreLinks.tsx'
import { SuggestStep } from './SuggestStep.tsx'
import './browser.css'

type Send = (action: BrowserInput) => void

function controlPoint(element: HTMLImageElement, clientX: number, clientY: number) {
  const r = element.getBoundingClientRect()
  const scale = (value: number, max: number) => Math.max(0, Math.min(max - 1, Math.floor(value * max)))
  return {
    x: scale((clientX - r.left) / r.width, element.naturalWidth),
    y: scale((clientY - r.top) / r.height, element.naturalHeight),
  }
}

export function BrowserFrame({
  view,
  input,
  preview = false,
}: {
  view: BrowserView
  input: Send
  preview?: boolean
}) {
  const image = useRef<HTMLImageElement>(null)
  const manual = view.mode === 'manual'
  const moved = useRef(0)
  const press = useRef<{ x: number; y: number } | null>(null)
  const touch = useRef<{ x: number; y: number; start: number; dragged: boolean } | null>(null)

  useEffect(() => {
    const node = image.current
    if (!manual || !node) return
    let deltaX = 0,
      deltaY = 0,
      tick = 0
    function wheel(e: WheelEvent) {
      if (!node || e.ctrlKey || e.metaKey) return
      e.preventDefault()
      const point = controlPoint(node, e.clientX, e.clientY)
      const factor = e.deltaMode === 0 ? 1 : e.deltaMode === 1 ? 24 : 640
      deltaX += Math.round(e.deltaX * factor)
      deltaY += Math.round(e.deltaY * factor)
      const cap = (delta: number) => Math.max(-2500, Math.min(2500, delta))
      if (!tick)
        tick = window.setTimeout(() => {
          input({ kind: 'scroll', ...point, dx: cap(deltaX), dy: cap(deltaY) })
          tick = deltaX = deltaY = 0
        }, 44)
    }
    node.addEventListener('wheel', wheel, { passive: false })
    return () => {
      node.removeEventListener('wheel', wheel)
      window.clearTimeout(tick)
    }
  }, [manual, input])

  function key(e: KeyboardEvent<HTMLImageElement>) {
    if (!manual) return
    e.stopPropagation()
    if (e.key === 'Escape') {
      e.preventDefault()
      if (preview) e.currentTarget.blur()
      else e.currentTarget.closest<HTMLElement>('.opendawn-browser')?.focus({ preventScroll: true })
      return
    }
    const special =
      e.metaKey || e.ctrlKey
        ? 'ControlOrMeta+' + (e.shiftKey ? 'Shift+' : '') + e.key.toLowerCase()
        : e.shiftKey && e.key === 'Tab'
          ? 'Shift+Tab'
          : e.key
    if (browserKeys.some((k) => k === special)) {
      e.preventDefault()
      input({ kind: 'key', key: special })
    } else if (!e.altKey && !e.metaKey && !e.ctrlKey && e.key.length === 1) {
      e.preventDefault()
      input({ kind: 'type', text: e.key })
    }
  }

  return (
    <img
      ref={image}
      className="db-surface"
      data-control={manual}
      draggable={false}
      alt={
        preview
          ? 'Interactive preview. Click to use the page. Press Escape to release focus.'
          : manual
            ? 'Live browser. Click to interact and use the keyboard. Press Escape to release focus.'
            : 'Live page preview'
      }
      aria-keyshortcuts={manual ? 'Escape' : undefined}
      tabIndex={manual ? 0 : -1}
      src={'data:image/jpeg;base64,' + view.frame}
      onPointerDown={(e) => {
        if (!manual || e.button !== 0) return
        e.currentTarget.focus({ preventScroll: true })
        if (e.pointerType === 'touch')
          touch.current = { x: e.clientX, y: e.clientY, start: e.clientY, dragged: false }
        else {
          e.currentTarget.setPointerCapture(e.pointerId)
          press.current = controlPoint(e.currentTarget, e.clientX, e.clientY)
        }
      }}
      onPointerMove={(e) => {
        if (!manual) return
        const now = Date.now()
        if (now - moved.current < 65) return
        moved.current = now
        const pos = controlPoint(e.currentTarget, e.clientX, e.clientY)
        if (e.pointerType !== 'touch') {
          input({ kind: 'move', ...pos })
          return
        }
        const swipe = touch.current
        if (swipe && Math.abs(swipe.start - e.clientY) > 6) {
          const dy = Math.round(((swipe.y - e.clientY) * e.currentTarget.naturalHeight) / e.currentTarget.height)
          input({ kind: 'scroll', ...pos, dx: 0, dy: Math.max(-2500, Math.min(2500, dy)) })
          swipe.y = e.clientY
          swipe.dragged = true
        }
      }}
      onPointerCancel={() => {
        touch.current = press.current = null
      }}
      onPointerUp={(e) => {
        const swipe = touch.current
        touch.current = null
        const from = press.current
        press.current = null
        if (!manual || e.button !== 0 || swipe?.dragged || (!swipe && !from)) return
        const to = controlPoint(e.currentTarget, e.clientX, e.clientY)
        if (from && Math.hypot(to.x - from.x, to.y - from.y) > 5)
          input({ kind: 'drag', ...from, toX: to.x, toY: to.y })
        else input({ kind: 'click', ...to })
      }}
      onKeyDown={key}
      onPaste={(e) => {
        if (!manual) return
        e.preventDefault()
        e.stopPropagation()
        if (preview) return
        const text = e.clipboardData.getData('text/plain')
        if (text) input({ kind: 'type', text })
      }}
    />
  )
}

function IconButton({
  name,
  onClick,
  disabled,
  children,
}: {
  name: string
  onClick: () => void
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <button type="button" className="db-icon" aria-label={name} title={name} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  )
}

function AddressBar({ view, input, busy }: { view: BrowserView; input: Send; busy: boolean }) {
  const [draft, setDraft] = useState<string>()
  const manual = view.mode === 'manual'
  const mobile = !!view.phone
  return (
    <div className="db-toolbar">
      <IconButton name="Back" disabled={!manual || !view.back || busy} onClick={() => input({ kind: 'back' })}>
        <CaretLeftIcon />
      </IconButton>
      <IconButton
        name="Forward"
        disabled={!manual || !view.forward || busy}
        onClick={() => input({ kind: 'forward' })}
      >
        <CaretRightIcon />
      </IconButton>
      <IconButton name="Reload" disabled={!manual || busy} onClick={() => input({ kind: 'reload' })}>
        <ArrowClockwiseIcon />
      </IconButton>
      <form
        className="db-location"
        onSubmit={(e) => {
          e.preventDefault()
          if (manual && draft?.trim()) input({ kind: 'navigate', url: draft.trim() })
          setDraft(undefined)
          e.currentTarget.querySelector('input')?.blur()
        }}
      >
        {view.url.startsWith('https://') ? <LockSimpleIcon /> : <GlobeSimpleIcon />}
        <input
          aria-label="Page address"
          autoCapitalize="none"
          spellCheck={false}
          autoComplete="off"
          inputMode="url"
          readOnly={!manual || busy}
          placeholder="Website address"
          maxLength={4096}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={() => setDraft(undefined)}
          value={draft ?? view.url}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation()
              e.currentTarget.blur()
            }
          }}
        />
      </form>
      {manual && (
        <IconButton
          name={mobile ? 'Desktop view' : 'Phone view'}
          disabled={busy}
          onClick={() => input({ kind: 'viewport', phone: !mobile })}
        >
          {mobile ? <DesktopIcon /> : <DeviceMobileIcon />}
        </IconButton>
      )}
    </div>
  )
}

function MobileInput({ input, close }: { input: Send; close: () => void }) {
  const text = useRef<HTMLInputElement>(null)
  return (
    <form
      className="db-text"
      onSubmit={(e) => {
        e.preventDefault()
        const control = text.current
        if (control?.value) {
          input({ kind: 'type', text: control.value })
          control.value = ''
          close()
        }
      }}
    >
      <input
        aria-label="Insert text in focused page field"
        type="password"
        autoFocus
        autoComplete="off"
        maxLength={4096}
        ref={text}
        placeholder="Text for selected field"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            close()
          }
        }}
      />
      <button className="db-small" type="submit">
        Insert
      </button>
      <IconButton name="Dismiss keyboard" onClick={close}>
        <XIcon />
      </IconButton>
    </form>
  )
}

export { BrowserCard } from './BrowserCard.tsx'

function Site({ url, active, manual }: { url: string; active: boolean; manual: boolean }) {
  let host = 'Browser'
  let path = ''
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      host = parsed.hostname
      path = parsed.pathname === '/' ? '' : parsed.pathname
    }
  } catch {
    /* no active page */
  }
  return (
    <div className="db-site">
      <div dir="ltr" title={host + path}>
        <strong>{host}</strong>
        {path}
      </div>
      {active && (
        <small>
          <CircleIcon weight="fill" size={7} />
          {manual ? 'You’re in control' : 'Live'}
        </small>
      )}
    </div>
  )
}

export interface BrowserPanelProps {
  sessionId?: string
  step?: string
  autoTake?: boolean
  onClose: () => void
  onHandBack?: (reading: BrowserReading) => void | Promise<void>
}

export function BrowserPanel({ onClose, onHandBack, step, autoTake, sessionId }: BrowserPanelProps) {
  const { view, busy, offline, problem, setProblem, post, input, refresh } = useBrowser(sessionId)
  const [keyboard, setKeyboard] = useState(false)
  const [confirmEnd, setConfirmEnd] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [exploreId, setExploreId] = useState<string>()
  const [guideId, setGuideId] = useState<string>()
  const explore = useRef<HTMLButtonElement>(null)
  const assist = useRef<HTMLButtonElement>(null)
  const root = useRef<HTMLElement>(null)
  const takenFor = useRef<string>(undefined)
  const manual = view?.mode === 'manual'
  const active = manual || view?.mode === 'assistant'
  const exploring = view?.mode === 'assistant' && exploreId === view.id
  const guiding = view?.mode === 'assistant' && guideId === view.id
  const loading = !view || view.mode === 'loading'
  const unavailable = busy || offline
  useEffect(() => {
    if (!autoTake || !active || !view?.sessionId || takenFor.current === view.sessionId) return
    takenFor.current = view.sessionId
    if (!manual) void post('take')
  }, [active, autoTake, manual, post, view?.sessionId])
  useEffect(() => {
    setKeyboard(false)
    setConfirmEnd(false)
  }, [view?.id])
  useEffect(() => {
    function update() {
      setExpanded(document.fullscreenElement === root.current)
    }
    document.addEventListener('fullscreenchange', update)
    return () => document.removeEventListener('fullscreenchange', update)
  }, [])
  async function toggleSize() {
    if (expanded) {
      if (document.fullscreenElement === root.current) await document.exitFullscreen()
      setExpanded(false)
      return
    }
    if (root.current?.requestFullscreen) {
      try {
        await root.current.requestFullscreen()
        return
      } catch {
        /* use panel overlay */
      }
    }
    setExpanded(true)
  }
  async function handBack() {
    const result = await post('hand-back')
    if (!result?.reading) return
    await continueReading(result.reading)
  }
  async function continueReading(reading: BrowserReading) {
    try {
      await onHandBack?.(reading)
    } catch {
      setProblem('Control returned, but OpenDawn could not continue. Try a follow-up in chat.')
    }
  }
  function leaveExplore() {
    setExploreId(undefined)
    window.requestAnimationFrame(() => explore.current?.focus())
  }
  function leaveGuide() {
    setGuideId(undefined)
    window.requestAnimationFrame(() => assist.current?.focus({ preventScroll: true }))
  }
  async function discard() {
    if (await post('close')) onClose()
  }
  const error = offline ? 'Reconnecting to the local browser…' : problem || view?.error
  return (
    <section
      ref={root}
      className="opendawn-browser"
      aria-label="Browser"
      tabIndex={-1}
      data-expanded={expanded}
      data-exploring={exploring}
      data-guiding={guiding}
      data-mode={view?.mode}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || expanded) return
        if (exploring || guiding || manual || confirmEnd) {
          event.preventDefault()
          event.stopPropagation()
          if (exploring) leaveExplore()
          else if (guiding) leaveGuide()
          else setConfirmEnd((show) => !show)
        }
      }}
    >
      <header className="db-title">
        <IconButton name="Close browser panel" onClick={() => (manual ? setConfirmEnd(true) : onClose())}>
          <XIcon />
        </IconButton>
        <Site url={view?.url ?? ''} active={active} manual={manual} />
        {view?.mode === 'assistant' && !exploring && (
          <IconButton
            name="End browser session"
            onClick={() => {
              setGuideId(undefined)
              setConfirmEnd(true)
            }}
          >
            <PowerIcon />
          </IconButton>
        )}
        {active && (
          <IconButton name={expanded ? 'Exit full screen' : 'Full screen'} onClick={() => void toggleSize()}>
            {expanded ? <ArrowsInSimpleIcon /> : <ArrowsOutSimpleIcon />}
          </IconButton>
        )}
      </header>
      {exploring && view ? (
        <ExploreLinks
          key={view.id}
          id={view.id}
          visiting={view.visiting}
          onCancel={leaveExplore}
          onShare={(reading) => {
            leaveExplore()
            void continueReading(reading)
          }}
        />
      ) : (
        <>
          {manual && view && <AddressBar key={view.id} view={view} input={input} busy={unavailable} />}
          <div className="db-frame">
            {active && view?.frame ? (
              <BrowserFrame key={view.id} view={view} input={input} />
            ) : (
              <div className="db-message" role="status">
                {loading || active ? (
                  <>
                    <CircleNotchIcon className="db-spinner" size={25} />
                    Opening browser…
                  </>
                ) : (
                  <>
                    <GlobeSimpleIcon size={30} />
                    <strong>Browser closed</strong>
                    {view?.error || 'Ask OpenDawn to open a website to start a new session.'}
                  </>
                )}
              </div>
            )}
          </div>
          {error && view?.mode !== 'closed' && (
            <div className="db-warning" role="alert">
              {error}
            </div>
          )}
          {manual && keyboard && <MobileInput input={input} close={() => setKeyboard(false)} />}
          {active && (
            <footer className="db-footer">
              {confirmEnd ? (
                <>
                  <strong>End this browser session?</strong>
                  <p>The page and sign-ins will be discarded without sharing the page with OpenDawn.</p>
                  <div className="db-actions">
                    <button type="button" autoFocus className="db-action" onClick={() => setConfirmEnd(false)}>
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="db-action db-end"
                      disabled={offline}
                      onClick={() => void discard()}
                    >
                      End session
                    </button>
                  </div>
                </>
              ) : (
                <>
                  {manual ? (
                    <>
                      <div className="db-note">
                        <p>
                          {view?.restricted
                            ? 'This is a read-only copy. Reload to enable normal browsing. OpenDawn can read the page after handback.'
                            : 'OpenDawn can read the page once you hand it back. Finish or clear any sensitive forms first.'}
                        </p>
                        <IconButton
                          name="Type in selected field"
                          disabled={unavailable}
                          onClick={() => setKeyboard(!keyboard)}
                        >
                          <KeyboardIcon />
                        </IconButton>
                      </div>
                      <div className="db-actions">
                        <button type="button" className="db-action" onClick={() => setConfirmEnd(true)}>
                          End session
                        </button>
                        <button
                          type="button"
                          className="db-action db-primary"
                          disabled={unavailable}
                          onClick={() => void handBack()}
                        >
                          Hand back<span className="db-wide"> to OpenDawn</span>
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      {guiding && view ? (
                        <SuggestStep
                          id={view.id}
                          disabled={unavailable}
                          blocked={!!view.suggestionBlocked}
                          onBack={leaveGuide}
                          onOpened={() => {
                            leaveGuide()
                            refresh()
                          }}
                        />
                      ) : (
                        <>
                          <div className="db-step" role={view?.restricted ? 'status' : undefined}>
                            {view?.restricted ? (
                              <>
                                Read-only page · <bdi>{view.title}</bdi>
                              </>
                            ) : step ? (
                              <>Step: “{step}”</>
                            ) : (
                              view?.title
                            )}
                          </div>
                          <div className="db-context">
                            <button
                              type="button"
                              ref={assist}
                              className="db-explore-button db-guide-button"
                              disabled={unavailable}
                              onClick={() => {
                                setProblem('')
                                setGuideId(view?.id)
                              }}
                            >
                              <CompassIcon size={15} aria-hidden /> Help me navigate
                            </button>
                            <button
                              ref={explore}
                              type="button"
                              className="db-explore-button"
                              disabled={unavailable}
                              onClick={() => {
                                setProblem('')
                                setExploreId(view?.id)
                              }}
                            >
                              <LinkSimpleIcon size={15} /> Explore links
                            </button>
                          </div>
                        </>
                      )}
                      <button
                        type="button"
                        className="db-action db-primary db-take"
                        disabled={unavailable}
                        onClick={() => {
                          setGuideId(undefined)
                          void post('take')
                        }}
                      >
                        Take control
                      </button>
                    </>
                  )}
                </>
              )}
            </footer>
          )}
          {view?.mode === 'loading' && (
            <button type="button" className="db-action db-cancel" onClick={() => void discard()}>
              Cancel
            </button>
          )}
        </>
      )}
    </section>
  )
}
