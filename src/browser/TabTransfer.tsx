import { ArrowRight, CircleNotch, DownloadSimple, FileArrowUp } from '@phosphor-icons/react'
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import {
  parseTabFile,
  tabFileLimit,
  tabFormat,
  tabProblem,
  tabSite,
  tabTextLimit,
  type TabReview,
  type TabSelection,
} from '../../shared/browser-transfer.ts'
import { isRemote, modelLabel, sameModel } from '../../shared/goals.ts'
import type { ModelConfig } from '../../shared/providers.ts'
import { workspaceFetch } from '../connection.ts'
import { Segments } from '../ui.tsx'
import { discardResearch, researchOptions, type ShareResearch } from './SearchResearch.tsx'
import { downloadTabExtension } from './tab-extension.ts'

type Props = {
  goalMode: boolean
  initialRequest?: string
  recipients: ModelConfig[]
  online: boolean
  onResearch: ShareResearch
  back: () => void
  close: () => void
  direct: boolean
}
type Input = 'extension' | 'manual'
const empty: TabSelection = { format: tabFormat, url: '', text: '', title: '', labels: [] }
const modes = [
  { value: 'extension', label: 'From extension' },
  { value: 'manual', label: 'Paste text' },
] as const

async function post<T>(path: 'review' | 'share', body: object, signal: AbortSignal): Promise<T> {
  const response = await workspaceFetch('/api/web-search/tab/' + path, {
    ...researchOptions,
    body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || 'Review the selection again.')
  return data
}

export function TabTransfer({
  initialRequest,
  goalMode,
  online,
  recipients,
  onResearch,
  back,
  close,
  direct,
}: Props) {
  const [mode, changeMode] = useState<Input>('extension')
  const [raw, setRaw] = useState('')
  const [draft, edit] = useState<TabSelection>(empty)
  const [review, setReview] = useState<TabReview>()
  const [chosen, choose] = useState<string[]>([])
  const [question, ask] = useState(initialRequest || 'Summarize the selected text and cite its source.')
  const [consent, allow] = useState('')
  const [error, warn] = useState('')
  const [busy, wait] = useState(false)
  const [expired, setExpired] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const controller = useRef<AbortController | null>(null)
  const staged = useRef('')
  const remote = recipients
    .filter(isRemote)
    .filter((config, i, all) => all.findIndex((other) => sameModel(config, other)) === i)
  const external = online || remote.length > 0
  const named = recipients.map(modelLabel).join(' and ') || 'your local model'
  const hosted = remote.map(modelLabel).join(' and ')
  const approval = JSON.stringify([review?.group, question, chosen, remote])
  const ready =
    !!question.trim() &&
    question.length <= 20000 &&
    !expired &&
    (!external || (remote.length > 0 && approval === consent))
  const complete =
    mode === 'extension' ? !!raw.trim() : !!(draft.title.trim() && draft.url.trim() && draft.text.trim())

  function discard() {
    controller.current?.abort()
    controller.current = null
    if (staged.current) discardResearch(staged.current)
    staged.current = ''
  }
  useEffect(() => discard, [])
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true })
    heading.current?.parentElement?.scrollTo(0, 0)
  }, [mode, review])
  useEffect(() => {
    if (!review || busy) return
    const timer = window.setTimeout(
      () => {
        setExpired(true)
        warn('This review expired. Review the selection again.')
      },
      Math.max(0, review.expiresAt - Date.now()),
    )
    return () => window.clearTimeout(timer)
  }, [review, busy])

  function input(next: Input) {
    if (busy) return
    changeMode(next)
    warn('')
  }
  function revise() {
    discard()
    warn('')
    choose([])
    allow('')
    setExpired(false)
    setReview(undefined)
    changeMode('manual')
  }
  function update(field: 'title' | 'url' | 'text', value: string) {
    edit({ ...draft, [field]: value })
    warn('')
  }

  async function load(entry?: File) {
    if (!entry || controller.current) return
    const control = new AbortController()
    controller.current = control
    wait(true)
    warn('')
    setRaw('')
    try {
      if (!entry.name.toLowerCase().endsWith('.json') || entry.size > tabFileLimit)
        throw new Error('Choose a OpenDawn selection in a JSON file of up to 24 KB.')
      const raw = new TextDecoder('utf-8', { fatal: true }).decode(await entry.arrayBuffer())
      const selection = parseTabFile(raw)
      if (!control.signal.aborted) setRaw(JSON.stringify(selection))
    } catch (reason) {
      if (!control.signal.aborted)
        warn(reason instanceof Error ? reason.message : 'Could not open this selection.')
    } finally {
      if (controller.current === control) {
        controller.current = null
        wait(false)
      }
    }
  }

  async function submit(event: MouseEvent<HTMLButtonElement>) {
    if (!event.isTrusted || busy || controller.current || (review ? !ready : !complete)) return
    const control = new AbortController()
    controller.current = control
    warn('')
    wait(true)
    try {
      if (!review) {
        const selection =
          mode === 'extension'
            ? parseTabFile(raw)
            : {
                ...draft,
                url: tabSite(draft.url.trim()),
                title: draft.title.trim().replace(/\s+/gu, ' '),
                text: draft.text.trim(),
              }
        const problem = tabProblem(selection)
        if (problem) throw new Error(problem)
        const next = await post<TabReview>('review', selection, control.signal)
        if (control.signal.aborted) {
          discardResearch(next.group)
          return
        }
        staged.current = next.group
        edit(selection)
        setRaw('')
        setReview(next)
        return
      }
      const { token } = await post<{ token: string }>(
        'share',
        {
          group: review.group,
          labels: chosen,
          consent: external ? 'online' : 'local',
          recipients: remote,
        },
        control.signal,
      )
      control.signal.throwIfAborted()
      const sent = await onResearch(token, question.trim(), goalMode ? undefined : 'chat')
      if (!sent) throw new Error('OpenDawn couldn’t confirm delivery. Check your conversation before retrying.')
      if (controller.current === control) {
        staged.current = ''
        close()
      }
    } catch (reason) {
      if (!control.signal.aborted) {
        if (review) setExpired(true)
        warn(reason instanceof Error ? reason.message : 'This selection could not be shared.')
      }
    } finally {
      if (controller.current === control) {
        controller.current = null
        wait(false)
      }
    }
  }

  return (
    <>
      <div className="ws-review ws-tab">
        <h3 ref={heading} tabIndex={-1}>
          {review ? 'Review tab selection' : 'Bring in selected text'}
        </h3>
        {!review ? (
          <>
            <p className="ws-notice">
              Choose a passage from a tab you have open. OpenDawn won’t open the site or connect to your browser.
            </p>
            <Segments<Input> label="Selection input" value={mode} choices={modes} onChange={input} />
            {mode === 'extension' ? (
              <>
                <div className="ws-extension">
                  <strong>Chrome and Edge</strong>
                  <p className="ws-notice">
                    Select text on the page, open the OpenDawn extension and choose Review selection. Copy the
                    result or save it as a file.
                  </p>
                  <details>
                    <summary>Get the extension</summary>
                    <ol>
                      <li>Download and unzip the folder.</li>
                      <li>
                        Open <code>chrome://extensions</code> or <code>edge://extensions</code>. Turn on Developer
                        mode.
                      </li>
                      <li>
                        Choose <strong>Load unpacked</strong> and select the folder containing{' '}
                        <code>manifest.json</code>.
                      </li>
                    </ol>
                    <p className="ws-notice">
                      The extension uses temporary access to one tab. It keeps no history and sends no requests.
                      Copies and downloads can persist on your device.
                    </p>
                    <button
                      type="button"
                      className="btn border"
                      onClick={(event) => {
                        if (event.isTrusted) downloadTabExtension()
                      }}
                    >
                      <DownloadSimple size={16} aria-hidden />
                      Download extension
                    </button>
                  </details>
                </div>
                <label className="ws-question">
                  Selection from extension
                  <textarea
                    data-autofocus
                    className="input ws-packed"
                    rows={3}
                    spellCheck={false}
                    autoComplete="off"
                    autoCorrect="off"
                    readOnly={busy}
                    value={raw}
                    maxLength={tabFileLimit}
                    placeholder="Paste the copied selection here"
                    onChange={(e) => {
                      setRaw(e.target.value)
                      warn('')
                    }}
                  />
                </label>
                <input
                  type="file"
                  ref={file}
                  accept=".json,application/json"
                  aria-label="Tab selection file"
                  hidden
                  onChange={(event) => {
                    const entry = event.target.files?.[0]
                    event.target.value = ''
                    void load(entry)
                  }}
                />
                <button
                  type="button"
                  className="btn border"
                  disabled={busy}
                  onClick={(event) => {
                    if (event.isTrusted) file.current?.click()
                  }}
                >
                  <FileArrowUp size={16} aria-hidden />
                  Choose selection file
                </button>
              </>
            ) : (
              <>
                <label className="ws-question">
                  Site address
                  <input
                    className="input"
                    type="url"
                    autoComplete="off"
                    spellCheck={false}
                    dir="ltr"
                    maxLength={4096}
                    placeholder="https://example.org"
                    value={draft.url}
                    readOnly={busy}
                    onChange={(e) => update('url', e.target.value)}
                    onPaste={(e) => {
                      e.preventDefault()
                      const site = tabSite(e.clipboardData.getData('text/plain').trim())
                      update('url', site)
                      if (!site) warn('Use a public HTTP or HTTPS website.')
                    }}
                    onBlur={() => {
                      const site = tabSite(draft.url.trim())
                      if (site && site !== draft.url) update('url', site)
                    }}
                  />
                </label>
                <p className="ws-notice">
                  Only the site address is kept. Page paths, queries and fragments are removed.
                </p>
                <label className="ws-question">
                  Page title
                  <input
                    className="input"
                    autoComplete="off"
                    spellCheck={false}
                    value={draft.title}
                    maxLength={100}
                    readOnly={busy}
                    onChange={(e) => update('title', e.target.value)}
                  />
                </label>
                <label className="ws-question">
                  Selected text
                  <textarea
                    className="input"
                    autoComplete="off"
                    spellCheck={false}
                    rows={6}
                    maxLength={tabTextLimit}
                    value={draft.text}
                    readOnly={busy}
                    onChange={(e) => update('text', e.target.value)}
                    placeholder="Paste only the passage you want to share"
                  />
                </label>
                <p className="ws-notice">
                  {draft.text.length.toLocaleString()} / 2,600 characters. Leave out links, passwords and private
                  details.
                </p>
              </>
            )}
            <p className="ws-notice">
              Review stores a temporary copy on this device for up to five minutes. No model receives it yet.
            </p>
          </>
        ) : (
          <>
            <p className="ws-notice">
              You supplied this excerpt. OpenDawn hasn’t checked the original page. The site address and title will
              appear as a source.
            </p>
            <div className="ws-tab-source">
              <strong>
                <bdi>{review.source.title}</bdi>
              </strong>
              <bdi className="ws-address" dir="ltr">
                {review.source.url}
              </bdi>
              <div className="ws-excerpt" dir="auto" role="region" tabIndex={0} aria-label="Selected tab text">
                {review.source.text}
              </div>
            </div>
            {review.labels.length > 0 && (
              <fieldset className="ws-picks ws-tab-checks">
                <legend>Include link labels</legend>
                <p className="ws-notice">Optional. No link destinations will be shared.</p>
                {review.labels.map(({ label, key }) => (
                  <label key={key}>
                    <input
                      type="checkbox"
                      disabled={busy || expired}
                      checked={chosen.includes(key)}
                      onChange={(e) => {
                        allow('')
                        choose(e.target.checked ? [...chosen, key] : chosen.filter((id) => id !== key))
                      }}
                    />
                    <bdi>{label}</bdi>
                  </label>
                ))}
              </fieldset>
            )}
            {goalMode ? (
              <div className="ws-question">
                <strong>For your plan</strong>
                <span className="ws-goal">{question}</span>
              </div>
            ) : (
              <label className="ws-question">
                Your request
                <textarea
                  className="input"
                  rows={3}
                  maxLength={20000}
                  value={question}
                  readOnly={busy || expired}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(e) => {
                    allow('')
                    ask(e.target.value)
                  }}
                />
              </label>
            )}
            <p className="ws-notice">
              Your request, selected text, title, site and checked labels will go to {named}.
            </p>
            {external ? (
              remote.length ? (
                <div className="ws-picks ws-tab-checks">
                  <label>
                    <input
                      type="checkbox"
                      disabled={busy || expired}
                      checked={approval === consent}
                      onChange={(e) => allow(e.target.checked ? approval : '')}
                    />
                    <span>I agree to send this selection online to {hosted}.</span>
                  </label>
                </div>
              ) : (
                <p role="alert" className="ws-error">
                  The online model changed. Close this review and select the model again.
                </p>
              )
            ) : (
              <p className="ws-notice">Approved for local models only.</p>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="ws-error">
            {error}
          </p>
        )}
      </div>
      <footer className="modal-footer ws-footer">
        <button type="button" className="btn" disabled={busy} onClick={() => (review ? revise() : back())}>
          {review ? 'Edit selection' : direct ? 'Cancel' : 'Back to search'}
        </button>
        {!expired && (
          <button
            type="button"
            className="btn primary"
            disabled={busy || (review ? !ready : !complete)}
            onClick={submit}
          >
            {busy ? (
              <CircleNotch className="spinning" size={15} aria-hidden />
            ) : (
              <ArrowRight size={15} aria-hidden />
            )}
            {review ? (goalMode ? 'Use in plan' : 'Send to chat') : 'Review selection'}
          </button>
        )}
      </footer>
    </>
  )
}
