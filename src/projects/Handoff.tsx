import { useEffect, useId, useRef, useState } from 'react'
import { ArrowRight, CheckCircle, Code, FileCode, PaperPlaneTilt, WarningCircle } from '@phosphor-icons/react'
import type { Compose, Message } from '../../shared/app.ts'
import type { ProjectHandoffContext, ProjectHandoffLink } from '../../shared/projects.ts'
import { request, useApp } from '../workspace.tsx'
import './handoff.css'

const providers = { ollama: 'Ollama', openai: 'OpenAI-compatible server', claude: 'Claude Code', codex: 'Codex' }

function Recipient({ context }: { context: ProjectHandoffContext }) {
  const { model, selected, project } = context
  const online = model.provider === 'codex' || model.provider === 'claude'
  return (
    <>
      <dl className="pj-destination">
        <div>
          <dt>Project</dt>
          <dd>{project}</dd>
        </div>
        <div>
          <dt>Model</dt>
          <dd>
            {providers[model.provider]} · {model.model || 'Default model'}
          </dd>
        </div>
        <div>
          <dt>Selected files</dt>
          <dd>
            {selected.length ? (
              <ul>
                {selected.map((path) => (
                  <li key={path}>
                    <FileCode size={15} aria-hidden />
                    <bdi>{path}</bdi>
                  </li>
                ))}
              </ul>
            ) : (
              'None'
            )}
          </dd>
        </div>
      </dl>
      {online && (
        <p className="pj-handoff-warning">
          <WarningCircle size={16} aria-hidden />
          This online provider can receive your message, session history and selected file contents.
        </p>
      )}
      <p className="pj-handoff-help">
        Only your message moves from this chat. The session uses its own history and selected files. File changes
        still need your approval.
      </p>
    </>
  )
}

interface Props {
  message: string
  link: ProjectHandoffLink
}

/** No project read on chat load. Only explicit review fetches a preview and
 * only the final button sends anything into the recipient session. */
export function ProjectHandoff({ message, link }: Props) {
  const { data, go } = useApp()
  const field = useId()
  const [text, setText] = useState(link.text)
  const [editing, setEditing] = useState(false)
  const [context, setContext] = useState<ProjectHandoffContext>()
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const [delivered, setDelivered] = useState(false)
  const pending = useRef<AbortController | null>(null)
  const edit = useRef<HTMLTextAreaElement>(null)
  const review = useRef<HTMLButtonElement>(null)
  const session = data.channels.find((c) => c.id === link.id && c.kind === 'session' && !c.archived)
  const sent = !!link.sent || delivered
  const renamed = !!session && session.title !== link.title
  const stale =
    !!context &&
    (context.model.provider !== data.settings.model.provider || context.model.model !== data.settings.model.model)
  const problem = error || (stale ? 'The model changed. Check the new model before sending.' : '')
  const available = !!session && !renamed
  useEffect(() => () => pending.current?.abort(), [])
  useEffect(() => {
    if (editing) edit.current?.focus()
  }, [editing])

  async function preview() {
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    setEditing(true)
    setError('')
    setContext(undefined)
    try {
      const details = await request<ProjectHandoffContext>(
        '/projects/' + encodeURIComponent(link.id) + '/context',
        undefined,
        'GET',
        controller.signal,
      )
      if (controller.signal.aborted) return
      if (details.channel !== link.id || details.title !== link.title)
        throw Error('The coding session changed. Start a new handoff.')
      setContext(details)
    } catch (err) {
      if (!controller.signal.aborted)
        setError(err instanceof Error ? err.message : 'Couldn’t review this session.')
    }
  }

  function cancel() {
    if (sending) return
    pending.current?.abort()
    setEditing(false)
    setContext(undefined)
    setError('')
    setText(link.text)
    requestAnimationFrame(() => review.current?.focus())
  }

  async function send() {
    if (sending || sent || !available || !context || problem || !text.trim()) return
    setSending(true)
    try {
      const compose: Compose = {
        channel: link.id,
        text: text.trim(),
        idempotencyKey: message,
        handoff: { message, guard: context.guard },
      }
      await request<Message>('/messages', compose)
      setDelivered(true)
      setContext(undefined)
      setText(link.text)
    } catch (err) {
      setContext(undefined)
      setError(
        err instanceof Error ? err.message : 'Couldn’t send this message. Review the session and try again.',
      )
    } finally {
      setSending(false)
    }
  }
  const open = () => go({ view: 'project', channel: link.id })
  return (
    <section className="message-card pj-handoff" aria-label={'Message to ' + link.title}>
      <header>
        <span className="pj-handoff-icon">
          <Code size={19} aria-hidden />
        </span>
        <span className="card-copy">
          <strong>
            <bdi>{link.title}</bdi>
          </strong>
          <small>Coding session</small>
        </span>
        {sent && (
          <span className="pj-delivered" role="status">
            <CheckCircle size={16} weight="fill" aria-hidden />
            Delivered
          </span>
        )}
      </header>
      {!sent && !available ? (
        <p className="pj-handoff-help">
          {renamed
            ? 'This session was renamed. Ask again using its current name.'
            : 'This coding session is unavailable.'}
        </p>
      ) : sent || !editing ? (
        <>
          <div className="pj-instruction">
            <span>{sent ? 'Original instruction' : 'Message'}</span>
            <p dir="auto">{link.text}</p>
          </div>
          <footer>
            {sent ? (
              session ? (
                <button type="button" className="btn border" onClick={open}>
                  Open session <ArrowRight aria-hidden />
                </button>
              ) : (
                <small>Session unavailable</small>
              )
            ) : (
              <button type="button" ref={review} className="btn border" onClick={preview}>
                Review message <ArrowRight aria-hidden />
              </button>
            )}
          </footer>
        </>
      ) : (
        <>
          <div className="pj-draft">
            <div>
              <label htmlFor={field}>Message to {link.title}</label>
              {text !== link.text && !sending && (
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => {
                    setText(link.text)
                    edit.current?.focus()
                  }}
                >
                  Reset
                </button>
              )}
            </div>
            <textarea
              id={field}
              ref={edit}
              dir="auto"
              rows={4}
              maxLength={20000}
              value={text}
              readOnly={sending}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
                  e.stopPropagation()
                  cancel()
                }
              }}
            />
          </div>
          {context && !problem ? (
            <Recipient context={context} />
          ) : problem ? (
            <p className="pj-handoff-warning" role="alert">
              <WarningCircle size={16} aria-hidden />
              {problem}
            </p>
          ) : (
            <p className="pj-handoff-help" role="status">
              Checking the session and selected files…
            </p>
          )}
          <footer>
            <button type="button" className="btn" disabled={sending} onClick={cancel}>
              Cancel
            </button>
            {problem ? (
              <button type="button" className="btn border" disabled={sending} onClick={preview}>
                Review again
              </button>
            ) : (
              <button
                type="button"
                className="btn primary"
                disabled={sending || !context || !text.trim()}
                onClick={send}
              >
                <PaperPlaneTilt aria-hidden />
                {sending ? 'Sending…' : 'Send to session'}
              </button>
            )}
          </footer>
        </>
      )}
    </section>
  )
}
