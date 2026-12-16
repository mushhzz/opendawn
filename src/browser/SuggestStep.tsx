import { CircleNotchIcon, ArrowRightIcon } from '@phosphor-icons/react'
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { navigationTopicLimit, type BrowserSuggestion } from '../../shared/browser.ts'
import { request } from './useBrowser.ts'

type Props = {
  id: string
  blocked: boolean
  disabled: boolean
  onBack: () => void
  onOpened: () => void
}

const source = {
  ollama: 'Suggested by local Ollama',
  fallback: 'Matched by keywords because Ollama returned no usable choice',
  rules: 'Matched by keywords',
}

export function SuggestStep({ id, blocked, disabled, onBack, onOpened }: Props) {
  const [topic, setTopic] = useState('')
  const [ollama, setOllama] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [proposal, setProposal] = useState<BrowserSuggestion>()
  const current = useRef<AbortController | undefined>(undefined)
  const held = useRef<string | undefined>(undefined)
  const box = useRef<HTMLInputElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const unavailable = busy || disabled || blocked || (!proposal && !topic.trim())

  function discard() {
    current.current?.abort()
    current.current = undefined
    const key = held.current
    held.current = undefined
    if (key) void request('cancel-suggestion', { id, action: { key } }, AbortSignal.timeout(4000)).catch(() => {})
  }

  useEffect(() => discard, [id])
  useLayoutEffect(() => {
    const target = proposal || blocked || busy ? heading.current : box.current
    target?.focus({ preventScroll: true })
    heading.current?.parentElement?.scrollTo(0, 0)
  }, [proposal, blocked, busy])
  useEffect(() => {
    if (!proposal || busy) return
    const timer = window.setTimeout(
      () => {
        discard()
        setProposal(undefined)
        setError('This suggestion expired. Ask for a fresh one.')
      },
      Math.max(0, proposal.expiresAt - Date.now()),
    )
    return () => window.clearTimeout(timer)
  }, [proposal, busy])

  function back() {
    discard()
    if (proposal || busy) {
      setBusy(false)
      setProposal(undefined)
      setError('')
    } else onBack()
  }
  async function submit(event: MouseEvent<HTMLButtonElement>) {
    if (!event.isTrusted || current.current || unavailable) return
    const controller = new AbortController()
    current.current = controller
    setBusy(true)
    setError('')
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(27_000)])
    try {
      if (!proposal) {
        const choice = await request<BrowserSuggestion>(
          'suggest',
          { id, action: { topic: topic.trim(), ollama } },
          signal,
        )
        if (current.current !== controller) {
          void request('cancel-suggestion', { id, action: { key: choice.key } }, AbortSignal.timeout(4000)).catch(
            () => {},
          )
          return
        }
        held.current = choice.key
        setProposal(choice)
      } else {
        await request('approve-suggestion', { id, action: { key: proposal.key } }, signal)
        if (current.current !== controller) return
        held.current = undefined
        onOpened()
      }
    } catch (reason) {
      if (current.current !== controller) return
      setProposal(undefined)
      held.current = undefined
      setError(
        signal.aborted
          ? 'This step timed out. Check the current page before trying again.'
          : reason instanceof Error
            ? reason.message
            : 'Couldn’t reach the browser.',
      )
    } finally {
      if (current.current === controller) {
        current.current = undefined
        setBusy(false)
      }
    }
  }
  return (
    <div className="db-guide">
      <h3 tabIndex={-1} ref={heading}>
        {proposal ? 'Review next step' : 'Help me navigate'}
      </h3>
      {blocked ? (
        <p>
          Suggestions are unavailable after typing on a website. Open a fresh public page from chat to start again.
        </p>
      ) : proposal ? (
        <div className="db-guide-choice">
          <strong>
            <bdi>{proposal.title}</bdi>
          </strong>
          <bdi dir="ltr" className="db-guide-url">
            {proposal.url}
          </bdi>
          <p>
            {source[proposal.source]}. {proposal.rationale}
          </p>
          <p>
            Replace this tab with a read-only copy. Request this page and up to 16 same-site scripts or styles. No
            cookies or redirects.
          </p>
        </div>
      ) : (
        <>
          <label className="db-guide-topic">
            What are you looking for?
            <input
              ref={box}
              type="text"
              autoComplete="off"
              spellCheck={false}
              autoCorrect="off"
              placeholder="Pricing, features, documentation…"
              maxLength={navigationTopicLimit}
              value={topic}
              disabled={busy}
              onChange={(e) => {
                setTopic(e.target.value)
                setError('')
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.preventDefault()
              }}
            />
          </label>
          <label className="db-guide-model">
            <input
              type="checkbox"
              disabled={busy}
              checked={ollama}
              onChange={(e) => setOllama(e.target.checked)}
            />
            Use local Ollama
          </label>
          <p>
            {ollama
              ? 'Ollama receives the topic and visible public link labels. If unavailable, OpenDawn matches keywords.'
              : 'Match keywords to visible links on this site. No model request.'}{' '}
            Review the link before opening.
          </p>
        </>
      )}
      {!!error && (
        <div className="db-guide-error" role="alert">
          {error}
        </div>
      )}
      <div className="db-actions">
        <button type="button" className="db-action" onClick={back}>
          {busy ? 'Stop' : 'Back'}
        </button>
        {!blocked && (
          <button type="button" className="db-action db-primary" disabled={unavailable} onClick={submit}>
            {busy ? (
              <CircleNotchIcon size={15} className="db-spinner" aria-hidden />
            ) : (
              <ArrowRightIcon size={15} aria-hidden />
            )}
            {busy ? (proposal ? 'Opening…' : 'Finding a link…') : proposal ? 'Open page' : 'Suggest next step'}
          </button>
        )}
      </div>
    </div>
  )
}
