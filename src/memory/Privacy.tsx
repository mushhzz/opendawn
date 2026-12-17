import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ArrowUpRight } from '@phosphor-icons/react'
import { chatMemoryActive, offlineMemoryModel, type ChatMemory, type MemoryDecision } from '../../shared/memory.ts'
import { request, useApp } from '../workspace.tsx'
import { Switch } from '../ui.tsx'
import './privacy.css'

function Explain({ title, children }: { title: string; children: ReactNode }) {
  const id = useId()
  const [visible, setVisible] = useState(false)
  return (
    <>
      <button
        className="memory-info"
        type="button"
        aria-expanded={visible}
        aria-controls={id}
        aria-label={(visible ? 'Show less about ' : 'Learn more about ') + title}
        onClick={() => setVisible(!visible)}
      >
        {visible ? 'Show less' : 'Learn more'}
      </button>
      <span className="memory-more" id={id} hidden={!visible}>
        {children}
      </span>
    </>
  )
}

export function HistorySetting({ account = false }: { account?: boolean }) {
  const { data, mutate } = useApp()
  const label = account ? 'Search and reference chats' : 'Reference earlier conversations'
  return (
    <div className="pref-row privacy-setting">
      <div className="pref-copy">
        <div className="pref-label">{label}</div>
        <div className="pref-note">
          Allow OpenDawn to find relevant details in other chats.{' '}
          <Explain title="chat history">
            Relevant messages can go to your selected model, including an online model. Coding sessions, private
            task replies and archived channels stay separate. Switching this off keeps the current conversation in
            context. It turns off memory generation and all work memory options.
          </Explain>
        </div>
      </div>
      <div className="pref-control">
        <Switch
          label={label}
          value={data.settings.history}
          onChange={(history) => mutate('/settings', { history }, 'PATCH')}
        />
      </div>
    </div>
  )
}

export function GenerationSetting() {
  const { data, mutate } = useApp()
  const prefs = data.settings
  const unavailable = !prefs.history
    ? 'Turn on chat history first.'
    : !prefs.memory
      ? 'Turn on Use saved memories in Memory first.'
      : !offlineMemoryModel(prefs)
        ? 'Choose an installed Ollama model in Models.'
        : ''
  return (
    <div className="pref-row privacy-setting">
      <div className="pref-copy">
        <div className="pref-label">Generate memory from chats</div>
        <div className="pref-note">
          {unavailable
            ? (prefs.generateMemory ? 'Paused. ' : '') + unavailable
            : 'Review suggestions based on preferences you type in chat.'}{' '}
          <Explain title="memory generation">
            Only writing style, English spelling, units and time format qualify by default. A local matcher checks
            statements like “I prefer concise answers.” Review them in Memory before use in local Ollama replies in
            that channel. Work suggestions require a separate opt-in there. Turning off generation discards all
            pending suggestions, pauses approved suggestions and turns off work suggestions. Re-enable each option
            to resume.
          </Explain>
        </div>
      </div>
      <div className="pref-control">
        <Switch
          label="Generate memory from chats"
          value={!!prefs.generateMemory}
          disabled={!prefs.generateMemory && !!unavailable}
          onChange={(generateMemory) => mutate('/settings', { generateMemory }, 'PATCH')}
        />
      </div>
    </div>
  )
}

function ReviewItem({
  item,
  active,
  onDecide,
  busy,
}: {
  item: ChatMemory
  active: boolean
  onDecide: (decision: MemoryDecision) => Promise<void>
  busy: boolean
}) {
  const { data, go } = useApp()
  const [confirm, setConfirm] = useState(false)
  const channel = data.channels.find((c) => c.id === item.channel)
  if (
    !channel ||
    channel.archived ||
    (channel.parent && !data.channels.some((c) => c.id === channel.parent && !c.archived)) ||
    !data.messages.some(
      (m) => m.id === item.source && m.memoryControl && m.channel === channel.id && m.text === item.quote,
    )
  )
    return null
  const when = new Date(item.at).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: data.settings.timezone,
  })
  const { source, approved, replaces } = item
  return (
    <article className="memory-review" aria-label={item.preference}>
      <div className="pref-copy">
        <div className="pref-label">{item.preference}</div>
        <div className="pref-note">“{item.quote}”</div>
        <button
          className="memory-source"
          type="button"
          onClick={() => go({ view: 'chat', channel: channel.id, anchor: source })}
        >
          <span className="sr-only">Open source in </span>
          <span className="truncate">{channel.title}</span>
          <span aria-hidden="true">·</span>
          <time dateTime={new Date(item.at).toISOString()}>{when}</time>
          <ArrowUpRight size={13} />
        </button>
        {replaces && <div className="pref-note">Replaces “{replaces.preference}” in this channel.</div>}
        {confirm && (
          <div className="pref-note">Remove this preference? The original message will stay in the chat.</div>
        )}
      </div>
      <div className="memory-actions">
        {approved ? (
          confirm ? (
            <>
              <button className="btn" disabled={busy} onClick={() => setConfirm(false)}>
                Cancel
              </button>
              <button
                className="btn destructive"
                disabled={busy}
                onClick={() => onDecide({ source, action: 'forget' })}
              >
                Remove
              </button>
            </>
          ) : (
            <button className="btn" disabled={busy} onClick={() => setConfirm(true)}>
              Forget
            </button>
          )
        ) : (
          <>
            <button className="btn" disabled={busy} onClick={() => onDecide({ source, action: 'dismiss' })}>
              Dismiss
            </button>
            <button
              className="btn primary"
              disabled={busy || !active}
              onClick={() => onDecide({ source, action: 'approve', replaces: replaces?.source })}
            >
              {replaces ? 'Replace' : 'Approve'}
            </button>
          </>
        )}
      </div>
    </article>
  )
}

export function MemoryReview() {
  const { data, mutate, notice, small } = useApp()
  const [rows, setRows] = useState<ChatMemory[]>()
  const section = useRef<HTMLElement>(null)
  const loaded = useRef(false)
  const [error, setError] = useState(false)
  const [retry, setRetry] = useState(0)
  const [busy, setBusy] = useState(false)
  const active = chatMemoryActive(data.settings)
  useEffect(() => {
    const controller = new AbortController()
    request<ChatMemory[]>('/chat-memory', undefined, 'GET', controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) {
          setRows(items)
          setError(false)
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setRows(undefined)
          setError(true)
        }
      })
    return () => controller.abort()
  }, [data.revision, retry])
  useEffect(() => {
    if (!rows || loaded.current) return
    loaded.current = true
    if (small && rows.some((r) => !r.approved)) section.current?.scrollIntoView({ block: 'start' })
  }, [rows, small])
  const decide = async (input: MemoryDecision) => {
    if (busy) return
    setBusy(true)
    try {
      if (await mutate('/chat-memory', input)) {
        notice(
          input.action === 'approve'
            ? 'Preference approved for this channel.'
            : input.action === 'dismiss'
              ? 'Suggestion dismissed.'
              : 'Channel preference removed.',
        )
      } else setRetry((r) => r + 1)
    } finally {
      setBusy(false)
    }
  }
  if (error)
    return (
      <div className="pref-row" role="alert">
        <span className="pref-note">Couldn’t load your channel preferences.</span>
        <button className="btn" onClick={() => setRetry((r) => r + 1)}>
          Try again
        </button>
      </div>
    )
  if (!rows || (!rows.length && !active)) return null
  const pending = rows.filter((r) => !r.approved)
  const approved = rows.filter((r) => r.approved)
  const render = (item: ChatMemory) => (
    <ReviewItem key={item.source} item={item} active={active} onDecide={decide} busy={busy} />
  )
  return (
    <section ref={section} className="memory-review-section" aria-label="Channel preferences">
      {active || pending.length ? (
        <>
          <h3>Suggestions to review</h3>
          <p className="pref-note">
            {pending.length
              ? 'Approval applies to ordinary local replies in the source channel only.'
              : 'No pending suggestions. Try “I prefer concise answers” in a new message.'}
          </p>
          {pending.map(render)}
        </>
      ) : null}
      {!!approved.length && (
        <>
          <h3>Approved channel preferences</h3>
          <p className="pref-note">
            {active
              ? 'Used in ordinary local replies in the original channel.'
              : 'Paused. These stay here until you remove them or resume local memory generation.'}{' '}
            Deleting the original message, moving the channel or archiving it removes its preferences.
          </p>
          {approved.map(render)}
        </>
      )}
    </section>
  )
}
