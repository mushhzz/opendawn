import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { ArrowRight, Check, Copy, TextT } from '@phosphor-icons/react'
import {
  replacementLimit,
  reviewable,
  selectionLimit,
  type EditBridgeMessage,
  type EditRequest,
  type EditResult,
  type TextOperation,
  type TextSelection,
} from '../../shared/mac-tools.ts'
import { useApp } from '../workspace.tsx'
import { workspaceChange, workspaceFetch } from '../connection.ts'
import './mac-tools.css'

type Bridge = { postMessage(message: EditBridgeMessage): Promise<unknown> }

function nativeBridge() {
  if (typeof window === 'undefined' || window.top !== window) return
  const host = window as Window & { webkit?: { messageHandlers?: { opendawnTextEdit?: Bridge } } }
  const bridge = host.webkit?.messageHandlers?.opendawnTextEdit
  return typeof bridge?.postMessage === 'function' ? bridge : undefined
}

function selected(value: unknown): value is TextSelection {
  const result = value as Partial<TextSelection> | null
  return (
    result?.status === 'selected' &&
    reviewable(result.text, selectionLimit) &&
    typeof result.token === 'string' &&
    /^[\da-f-]{36}$/i.test(result.token) &&
    typeof result.expires === 'number' &&
    Number.isSafeInteger(result.expires) &&
    result.expires > Date.now() &&
    result.expires <= Date.now() + 301000 &&
    typeof result.canReplace === 'boolean'
  )
}

const messages: Record<string, string> = {
  permission:
    'For TextEdit access, open System Settings → Privacy & Security → Accessibility and allow OpenDawn. You can also paste text here without granting access.',
  changed: 'The app, document or selection changed. Choose the text again or copy the suggestion.',
  cancelled: 'Cancelled. No change was made.',
  expired: 'This selection expired. Select the text again or copy the suggestion.',
  unsupported: 'Select one editable passage of plain text in TextEdit or paste it here.',
  unavailable: 'Open the current OpenDawn window and try again. You can also paste text here.',
  uncertain: 'TextEdit could not confirm the change. Check the document before doing anything else.',
  replaced: 'TextEdit accepted the replacement. Check the document before saving.',
}
function status(value: unknown) {
  const code = (value as { status?: unknown } | null)?.status
  return typeof code === 'string' && Object.hasOwn(messages, code) ? code : 'unavailable'
}

async function generate(body: EditRequest, signal: AbortSignal) {
  const response = await workspaceFetch('/api/mac-tools/transform', {
    method: 'POST',
    signal,
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-OpenDawn': '1' },
    body: JSON.stringify(body),
  })
  const result = (await response.json()) as Partial<EditResult> & { error?: string }
  if (!response.ok || !reviewable(result.text, replacementLimit))
    throw new Error(result.error || 'The model returned an unusable edit.')
  return result.text
}

export function MacTools() {
  const [open, setOpen] = useState(false)
  const bridge = nativeBridge()
  if (!bridge) return null
  return (
    <>
      <div className="pref-row">
        <div className="pref-copy">
          <div className="pref-label">Edit text from Mac apps</div>
          <div className="pref-note">Rewrite, proofread or summarize a TextEdit selection on this Mac.</div>
        </div>
        <button type="button" className="btn" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Close editor' : 'Edit text'}
        </button>
      </div>
      {open && <Editor bridge={bridge} />}
    </>
  )
}

type Busy = 'capture' | 'apply' | 'generate'
function Editor({ bridge }: { bridge: Bridge }) {
  const { data } = useApp()
  const model = data.settings.model
  const local = model.provider === 'ollama' && !!model.model
  const [capture, setCapture] = useState<TextSelection>()
  const [manual, setManual] = useState(false)
  const [pasted, setPasted] = useState('')
  const [operation, setOperation] = useState<TextOperation>('rewrite')
  const [after, setAfter] = useState('')
  const [sourceModel, setSourceModel] = useState('')
  const [message, setMessage] = useState('')
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState<Busy>()
  const [copied, setCopied] = useState(false)
  const sequence = useRef(0)
  const running = useRef<AbortController | undefined>(undefined)
  const current = useRef(bridge)
  current.current = bridge
  const input = capture?.text ?? pasted
  const valid = reviewable(input, selectionLimit)
  const activeModel = local && model.model === sourceModel

  function release() {
    sequence.current++
    running.current?.abort()
    running.current = undefined
    void current.current.postMessage({ action: 'cancel', app: 'textedit' }).catch(() => {})
  }
  function clear() {
    release()
    setCapture(undefined)
    setPasted('')
    setAfter('')
    setFailure('')
    setMessage('')
    setCopied(false)
    setBusy(undefined)
  }
  useEffect(() => {
    const reset = () => clear()
    window.addEventListener(workspaceChange, reset)
    window.addEventListener('pagehide', reset)
    window.addEventListener('opendawn-clear-selection', reset)
    return () => {
      release()
      window.removeEventListener(workspaceChange, reset)
      window.removeEventListener('pagehide', reset)
      window.removeEventListener('opendawn-clear-selection', reset)
    }
  }, [])
  useEffect(() => {
    if (!capture) return
    const timer = setTimeout(
      () => {
        clear()
        setMessage('This selection expired. Choose text again to continue.')
      },
      Math.max(0, capture.expires - Date.now()),
    )
    return () => clearTimeout(timer)
  }, [capture])

  async function select(event: MouseEvent<HTMLButtonElement>) {
    if (!event.isTrusted || busy) return
    clear()
    setManual(false)
    setBusy('capture')
    const step = ++sequence.current
    try {
      const result = await bridge.postMessage({ action: 'capture', app: 'textedit' })
      if (step !== sequence.current) return
      if (selected(result)) {
        setCapture(result)
        return
      }
      const code = status(result)
      if (code === 'cancelled') setMessage(messages[code])
      else {
        setFailure(messages[code])
        setManual(true)
      }
    } catch {
      if (step === sequence.current) {
        setFailure(messages.unavailable)
        setManual(true)
      }
    } finally {
      if (step === sequence.current) setBusy(undefined)
    }
  }
  async function edit() {
    if (busy || !local || !valid) return
    const step = ++sequence.current
    const controller = new AbortController()
    running.current = controller
    setBusy('generate')
    setAfter('')
    setCopied(false)
    setFailure('')
    setMessage('')
    try {
      const text = await generate({ text: input, operation, model: model.model }, controller.signal)
      if (sequence.current !== step) return
      setAfter(text)
      setSourceModel(model.model)
      if (text === input) setMessage('The model suggested no changes.')
    } catch (error) {
      if (sequence.current === step && !controller.signal.aborted)
        setFailure(error instanceof Error ? error.message : 'The local edit failed.')
    } finally {
      if (step === sequence.current) {
        running.current = undefined
        setBusy(undefined)
      }
    }
  }
  async function apply(event: MouseEvent<HTMLButtonElement>) {
    if (!event.isTrusted || busy || !capture?.canReplace || !activeModel || !after || input === after) return
    const step = ++sequence.current
    setBusy('apply')
    setFailure('')
    setMessage('')
    try {
      const result = await bridge.postMessage({
        action: 'apply',
        app: 'textedit',
        token: capture.token,
        text: after,
      })
      if (step !== sequence.current) return
      const code = status(result)
      if (code !== 'cancelled') setCapture({ ...capture, canReplace: false })
      if (code === 'cancelled' || code === 'replaced') setMessage(messages[code])
      else setFailure(messages[code])
    } catch {
      if (step === sequence.current) {
        setCapture({ ...capture, canReplace: false })
        setFailure(messages.uncertain)
      }
    } finally {
      if (step === sequence.current) setBusy(undefined)
    }
  }
  async function copy() {
    const step = sequence.current
    try {
      await navigator.clipboard.writeText(after)
      if (step === sequence.current) setCopied(true)
    } catch {
      if (step === sequence.current) setFailure('Select the suggestion and copy it manually.')
    }
  }
  const progress =
    busy === 'generate'
      ? 'Editing on this Mac…'
      : busy === 'apply'
        ? 'Switch to the original TextEdit document. Review both passages in the floating panel.'
        : busy === 'capture'
          ? 'Switch to TextEdit, select text and use the floating panel to review it.'
          : ''
  return (
    <section className="mac-tools" aria-label="Local text editor">
      <div className="mac-tool-actions">
        <TextT aria-hidden size={20} />
        <strong>TextEdit</strong>
        <span className="spacer" />
        <button type="button" className="btn border" data-opendawn-text="capture" disabled={!!busy} onClick={select}>
          {capture ? 'Select again…' : 'Choose selection…'}
        </button>
        {!manual && !capture && (
          <button type="button" className="btn" disabled={!!busy} onClick={() => setManual(true)}>
            Paste instead
          </button>
        )}
      </div>
      {!capture && !manual && (
        <p>
          Choose one passage in TextEdit, then review it before sharing. The Mac panel only reads text when you
          ask. You can paste instead without Accessibility access.
        </p>
      )}
      {manual && !capture && (
        <label>
          Original text · Up to {selectionLimit.toLocaleString()} characters
          <textarea
            className="input"
            value={pasted}
            rows={4}
            maxLength={selectionLimit}
            spellCheck={false}
            placeholder="Paste or type a passage"
            disabled={!!busy}
            onChange={(e) => {
              setPasted(e.target.value)
              setAfter('')
              setCopied(false)
              setMessage('')
              setFailure('')
            }}
          />
        </label>
      )}
      {capture && <Passage title="Original selection" value={capture.text} />}
      {capture && !capture.canReplace && !after && (
        <p>This TextEdit field supports review only. Copy the suggestion to use it.</p>
      )}
      {capture?.canReplace && (
        <p>
          Only this passage can be replaced. Access ends when you close this editor or at{' '}
          {new Date(capture.expires).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.
        </p>
      )}
      {(manual || capture) && (
        <>
          <p>
            {local
              ? 'The original text goes only to ' + model.model + ' on this Mac. It stays out of chats and memory.'
              : 'Choose a local Ollama model under Models before creating a suggestion.'}
          </p>
          {input && !valid && (
            <p role="alert">Use one passage of plain text, up to {selectionLimit.toLocaleString()} characters.</p>
          )}
          <div className="mac-tool-actions">
            <select
              aria-label="Editing action"
              value={operation}
              disabled={!!busy}
              onChange={(e) => {
                setOperation(e.target.value as TextOperation)
                setAfter('')
                setFailure('')
                setMessage('')
                setCopied(false)
              }}
            >
              <option value="rewrite">Rewrite for clarity</option>
              <option value="proofread">Proofread</option>
              <option value="summarize">Summarize</option>
            </select>
            <button
              className="btn primary"
              type="button"
              disabled={!!busy || !valid || !local}
              onClick={() => void edit()}
            >
              {after ? 'Try again' : 'Create suggestion'}
              <ArrowRight aria-hidden size={14} />
            </button>
          </div>
        </>
      )}
      {after && (
        <>
          <Passage title="Suggestion" value={after} />
          {capture?.canReplace && input !== after && (
            <p>
              Check names, dates and meaning. Replacing a selection can change formatting. TextEdit may save
              changes automatically.
            </p>
          )}
          {!activeModel && <p>The selected model changed. Create a new suggestion to continue.</p>}
          <div className="mac-tool-actions">
            <button type="button" className="btn" disabled={!!busy} onClick={copy}>
              {copied ? <Check aria-hidden size={14} /> : <Copy aria-hidden size={14} />}
              {copied ? 'Copied' : 'Copy suggestion'}
            </button>
            {capture?.canReplace && input !== after && (
              <button
                type="button"
                className="btn border"
                data-opendawn-text="apply"
                disabled={!!busy || !activeModel}
                onClick={apply}
              >
                Review in TextEdit…
              </button>
            )}
          </div>
        </>
      )}
      {(progress || message) && <p role="status">{progress || message}</p>}
      {failure && <p role="alert">{failure}</p>}
      {(capture || manual || busy) && (
        <div className="mac-tool-actions">
          {busy === 'generate' && (
            <button type="button" className="btn" onClick={() => running.current?.abort()}>
              Stop editing
            </button>
          )}
          <button
            type="button"
            className="btn"
            onClick={() => {
              clear()
              setManual(false)
            }}
          >
            {busy ? 'Cancel and clear' : 'Clear'}
          </button>
        </div>
      )}
    </section>
  )
}

function Passage({ title, value }: { title: string; value: string }) {
  return (
    <div className="mac-passage">
      <strong>{title}</strong>
      <div tabIndex={0} role="region" aria-label={title} dir="auto">
        {value}
      </div>
    </div>
  )
}
