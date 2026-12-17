import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Plus } from '@phosphor-icons/react'
import { mainId } from '../../shared/app.ts'
import {
  chatMemoryActive,
  workAttentionLevels,
  workKinds,
  workLinkLimit,
  workMemoryAvailable,
  type WorkAttention,
  type WorkFact,
  type WorkKind,
  type WorkMemory,
  type WorkMemoryChange,
  type WorkMemoryOptions,
  type WorkMemoryState,
} from '../../shared/memory.ts'
import { Switch } from '../ui.tsx'
import { request, useApp } from '../workspace.tsx'
import './work.css'

const path = '/chat-memory/work'
const labels: Record<WorkKind | WorkAttention, string> = {
  client: 'Client',
  person: 'Person',
  project: 'Project',
  goal: 'Goal',
  decision: 'Decision',
  topic: 'Topic',
  normal: 'Normal',
  prioritize: 'Prioritize',
  quiet: 'Quiet',
}
const controls: { key: keyof WorkMemoryOptions; title: string; note: string }[] = [
  {
    key: 'recall',
    title: 'Use work memory in chat',
    note: 'Include matching entries and their direct links in local answers in the same channel.',
  },
  {
    key: 'suggest',
    title: 'Suggest work memories',
    note: 'Let your offline Ollama model check new work statements you type. Review every suggestion first. Turning this off discards pending suggestions and pauses approved ones.',
  },
  {
    key: 'briefs',
    title: 'Work priorities',
    note: 'Use your Prioritize and Quiet choices in local briefs and check-ins in the same channel. No new watches, app access or notifications are enabled.',
  },
]

type Change = (input: WorkMemoryChange, version?: string) => Promise<void>

function Editor({
  item,
  state,
  onChange,
  cancel,
  busy,
}: {
  item?: WorkMemory
  state: WorkMemoryState
  onChange: Change
  cancel: () => void
  busy: boolean
}) {
  const { data, channel } = useApp()
  const channels = data.channels.filter(
    (c) =>
      (c.kind === 'main' || c.kind === 'channel') &&
      !c.archived &&
      (!c.parent || data.channels.some((p) => p.id === c.parent && p.kind === 'group' && !p.archived)),
  )
  const [scope, setScope] = useState(
    item?.channel || (channels.some((c) => c.id === channel.id) ? channel.id : mainId),
  )
  const [version] = useState(state.version)
  const [kind, setKind] = useState<WorkKind>(item?.kind || 'client')
  const [name, setName] = useState(item?.name || '')
  const [detail, setDetail] = useState(item?.detail || '')
  const [aliases, setAliases] = useState(item?.aliases.join(', ') || '')
  const [links, setLinks] = useState(item?.links || [])
  const [attention, setAttention] = useState<WorkAttention>(item?.attention || 'normal')
  const targets = state.items.filter((i) => i.channel === scope && i.approved && i.id !== item?.id)
  const submit = () => {
    const fact: WorkFact = {
      name,
      kind,
      detail,
      aliases: aliases
        .split(',')
        .map((a) => a.trim())
        .filter(Boolean),
      links,
      attention,
    }
    void onChange(
      item
        ? { action: item.approved ? 'edit' : 'approve', id: item.id, fact }
        : { action: 'add', channel: scope, fact },
      version,
    )
  }
  return (
    <form
      className="work-memory-editor"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <div className="work-memory-fields">
        <label className="field">
          Channel
          <select
            value={scope}
            disabled={!!item}
            onChange={(e) => {
              setScope(e.target.value)
              setLinks([])
            }}
          >
            {channels.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Type
          <select value={kind} onChange={(e) => setKind(e.target.value as WorkKind)}>
            {workKinds.map((k) => (
              <option key={k} value={k}>
                {labels[k]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="field">
        Name or subject
        <input
          required
          autoFocus
          minLength={2}
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={kind === 'topic' ? 'Receipts' : 'Northstar'}
        />
      </label>
      <label className="field">
        Details
        <input
          maxLength={500}
          value={detail}
          onChange={(e) => setDetail(e.target.value)}
          placeholder="What should OpenDawn remember?"
        />
      </label>
      <label className="field">
        Other names or email addresses
        <input maxLength={814} value={aliases} onChange={(e) => setAliases(e.target.value)} />
        <small>Separate up to eight exact matches with commas.</small>
      </label>
      <label className="field">
        Attention
        <select value={attention} onChange={(e) => setAttention(e.target.value as WorkAttention)}>
          {workAttentionLevels.map((a) => (
            <option key={a} value={a}>
              {labels[a]}
            </option>
          ))}
        </select>
        <small>
          {attention === 'normal'
            ? 'Use the usual ranking.'
            : attention === 'quiet'
              ? 'Keep direct matches out of routine alerts. Linked entries keep their own settings.'
              : 'Move matching work and direct links higher in local briefs.'}
          {attention !== 'normal' && !state.options.briefs ? ' Turn on Work priorities to apply this choice.' : ''}
        </small>
      </label>
      {!!targets.length && (
        <fieldset className="work-memory-links">
          <legend>Link related entries</legend>
          {targets.map((entry) => (
            <label key={entry.id}>
              <input
                type="checkbox"
                checked={links.includes(entry.id)}
                disabled={
                  (links.length >= workLinkLimit || entry.links.length >= workLinkLimit) &&
                  !links.includes(entry.id)
                }
                onChange={(e) =>
                  setLinks(e.target.checked ? [...links, entry.id] : links.filter((id) => id !== entry.id))
                }
              />
              <span>
                {entry.name} · {labels[entry.kind]}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {version !== state.version && (
        <div role="alert" className="pref-note">
          Work memory changed. Cancel and reopen the entry to review the changes.
        </div>
      )}
      <div className="memory-actions">
        <button type="button" className="btn" disabled={busy} onClick={cancel}>
          Cancel
        </button>
        <button
          className="btn primary"
          disabled={busy || !data.settings.memory || name.trim().length < 2 || version !== state.version}
        >
          {!item ? 'Save work memory' : item.approved ? 'Save changes' : 'Approve changes'}
        </button>
      </div>
    </form>
  )
}

function Source({ item, source }: { item: WorkMemory; source: NonNullable<WorkMemory['source']> }) {
  const { data, go } = useApp()
  const channel = data.channels.find((c) => c.id === item.channel)
  if (!channel || !data.messages.some((m) => m.id === source.id && m.memoryControl && m.text === source.quote))
    return null
  const at = new Date(source.at)
  return (
    <div className="work-memory-source">
      <div className="pref-note">“{source.quote}”</div>
      <button
        className="memory-source"
        onClick={() => go({ view: 'chat', channel: item.channel, anchor: source.id })}
      >
        <span className="truncate">Open source in {channel.title}</span>
        <span aria-hidden="true">·</span>
        <time dateTime={at.toISOString()}>
          {at.toLocaleDateString(undefined, { timeZone: data.settings.timezone, dateStyle: 'medium' })}
        </time>
        <ArrowUpRight size={13} />
      </button>
    </div>
  )
}

function Entry({
  item,
  state,
  onChange,
  busy,
  edit,
  editing,
}: {
  item: WorkMemory
  state: WorkMemoryState
  onChange: Change
  busy: boolean
  edit: (id?: string) => void
  editing: boolean
}) {
  const { data } = useApp()
  const [confirm, setConfirm] = useState<string>()
  const channel = data.channels.find((c) => item.channel === c.id)
  const links = state.items.filter((i) => item.links.includes(i.id))
  const active = workMemoryAvailable(data.settings, state.local)
  const generated = state.options.suggest && chatMemoryActive(data.settings)
  const paused =
    !active ||
    !item.enabled ||
    (!state.options.recall && !state.options.briefs) ||
    (item.origin === 'suggestion' && !generated)
  const { id } = item
  return (
    <article className="work-memory-entry" aria-label={item.name}>
      <div className="work-memory-heading">
        <div className="pref-copy">
          <div className="pref-label">{item.name}</div>
          <div className="pref-note">
            {labels[item.kind]} · {channel?.title} · {labels[item.attention]}
            {!item.approved
              ? ' · For review'
              : paused
                ? ' · Paused'
                : item.attention !== 'normal' && !state.options.briefs
                  ? ' · Priorities off'
                  : ''}
          </div>
        </div>
        {item.approved && !editing && (
          <Switch
            label={'Enable ' + item.name}
            value={item.enabled}
            disabled={busy || (!data.settings.memory && !item.enabled)}
            onChange={(enabled) => onChange({ action: 'enable', id, enabled })}
          />
        )}
      </div>
      {item.detail && item.detail !== item.source?.quote && <p>{item.detail}</p>}
      {!!item.aliases.length && <p className="pref-note">Also matches {item.aliases.join(', ')}</p>}
      {!!links.length && <p className="pref-note">Linked to {links.map((i) => i.name).join(', ')}</p>}
      {item.source && <Source item={item} source={item.source} />}
      {item.attentionSource && <Source item={item} source={item.attentionSource} />}
      {editing ? (
        <Editor state={state} item={item} onChange={onChange} cancel={() => edit()} busy={busy} />
      ) : confirm ? (
        <>
          <p className="pref-note">Remove this entry and its links? Chat messages will stay in place.</p>
          <div className="memory-actions">
            <button className="btn" disabled={busy} onClick={() => setConfirm(undefined)}>
              Cancel
            </button>
            <button
              className="btn destructive"
              disabled={busy}
              onClick={() => onChange({ action: 'forget', id }, confirm)}
            >
              Remove
            </button>
          </div>
        </>
      ) : (
        <div className="memory-actions">
          <button
            className="btn"
            disabled={busy || !data.settings.memory || (!item.approved && !generated)}
            onClick={() => edit(id)}
          >
            {item.approved ? 'Edit' : 'Review and edit'}
          </button>
          {item.approved ? (
            <button className="btn" disabled={busy} onClick={() => setConfirm(state.version)}>
              Forget
            </button>
          ) : (
            <>
              <button className="btn" disabled={busy} onClick={() => onChange({ action: 'dismiss', id })}>
                Dismiss
              </button>
              <button
                className="btn primary"
                disabled={busy || !generated}
                onClick={() => onChange({ action: 'approve', id })}
              >
                Approve
              </button>
            </>
          )}
        </div>
      )}
    </article>
  )
}

function LocalTrust({ state, onChange, busy }: { state: WorkMemoryState; onChange: Change; busy: boolean }) {
  const { data } = useApp()
  const [confirm, setConfirm] = useState<string>()
  const local = state.local
  if (data.settings.model.provider !== 'openai') return null
  if (!local || local.model !== data.settings.model.model)
    return <p className="pref-note">Choose a named model on a loopback server to allow work memory.</p>
  const allowed = data.settings.history && data.settings.memory
  const save = (value: boolean) => {
    setConfirm(undefined)
    void onChange({ action: 'trust', target: local.fingerprint, value })
  }
  return (
    <div className="work-memory-trust">
      <h4>{local.trusted ? 'Trusted for work memory' : 'Local model access'}</h4>
      <div className="pref-label">{local.model}</div>
      <div className="pref-note">
        {local.origin} · ID {local.fingerprint.slice(0, 12)}
      </div>
      <p className="pref-note">
        Allow only entries you add in Settings or save by instruction. Chat suggestions stay with Ollama. Changing
        the model or server removes trust and turns off these local options.
      </p>
      {!local.trusted && (
        <p className="pref-note">
          Trust this server only if it runs on this computer and never forwards requests. OpenDawn can verify its
          local address, but cannot check what the server does next.
        </p>
      )}
      {confirm === state.version && !local.trusted && allowed && (
        <p className="pref-note">
          Trust this model and server? Recall and priorities will stay off until you choose them.
        </p>
      )}
      <div className="memory-actions">
        {local.trusted ? (
          <button className="btn" disabled={busy} onClick={() => save(false)}>
            Remove trust
          </button>
        ) : confirm === state.version && allowed ? (
          <>
            <button className="btn" disabled={busy} onClick={() => setConfirm(undefined)}>
              Cancel
            </button>
            <button className="btn primary" disabled={busy} onClick={() => save(true)}>
              Confirm local trust
            </button>
          </>
        ) : (
          <button className="btn" disabled={busy || !allowed} onClick={() => setConfirm(state.version)}>
            Trust this local model
          </button>
        )}
      </div>
    </div>
  )
}

export function WorkMemoryPanel() {
  const { data, mutate, notice } = useApp()
  const [state, setState] = useState<WorkMemoryState>()
  const [retry, setRetry] = useState(0)
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [edit, setEdit] = useState<string>()
  const [search, setSearch] = useState('')
  const review = useRef<HTMLDivElement>(null)
  const scrolled = useRef(false)
  useEffect(() => {
    const controller = new AbortController()
    request<WorkMemoryState>(path, undefined, 'GET', controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) {
          setState(result)
          setError(false)
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setState(undefined)
          setError(true)
        }
      })
    return () => controller.abort()
  }, [data.revision, retry])
  useEffect(() => {
    if (!scrolled.current && review.current) {
      scrolled.current = true
      review.current.scrollIntoView({ block: 'nearest' })
    }
  }, [state])
  if (error)
    return (
      <div role="alert" className="pref-row">
        <span className="pref-note">Couldn’t load work memory.</span>
        <button className="btn" onClick={() => setRetry((n) => n + 1)}>
          Try again
        </button>
      </div>
    )
  if (!state) return null
  const change: Change = async (input, version = state.version) => {
    if (busy) return
    setBusy(true)
    try {
      const result = await mutate<WorkMemoryState>(path, { ...input, version })
      if (result) {
        setState(result)
        setEdit(undefined)
        if (input.action !== 'access' && input.action !== 'enable' && input.action !== 'trust') {
          setSearch('')
          notice(
            input.action === 'dismiss'
              ? 'Suggestion dismissed.'
              : input.action === 'forget'
                ? 'Work memory removed.'
                : 'Work memory saved for this channel.',
          )
        }
      } else setRetry((n) => n + 1)
    } finally {
      setBusy(false)
    }
  }
  const active = workMemoryAvailable(data.settings, state.local)
  const pending = state.items.filter((i) => !i.approved)
  const saved = state.items.filter((i) => i.approved)
  const shown = saved.filter((i) =>
    [
      i.name,
      i.detail,
      i.kind,
      i.attention,
      ...i.aliases,
      data.channels.find((c) => c.id === i.channel)?.title || '',
    ].some((v) => v.toLowerCase().includes(search.trim().toLowerCase())),
  )
  const render = (item: WorkMemory) => (
    <Entry
      key={item.id}
      item={item}
      state={state}
      onChange={change}
      busy={busy}
      editing={edit === item.id}
      edit={setEdit}
    />
  )
  return (
    <section aria-label="Work memory" className="work-memory">
      <h3>Work memory</h3>
      <p className="pref-note">
        Save people, clients, projects, decisions and goals by channel. Choose how your local model can use them.
      </p>
      {!active && (
        <p className="pref-note">
          Paused. Turn on saved memories and chat history, then choose an offline Ollama model or trust a local
          OpenAI-compatible model below.
        </p>
      )}
      <LocalTrust state={state} onChange={change} busy={busy} />
      {!!pending.length && (
        <div ref={review} className="work-memory-review">
          <h4>Work suggestions to review</h4>
          {pending.map(render)}
        </div>
      )}
      {controls.map(({ key, title, note }) => {
        const allowed = active && (key !== 'suggest' || chatMemoryActive(data.settings))
        return (
          <div className="pref-row privacy-setting" key={key}>
            <div className="pref-copy">
              <div className="pref-label">{title}</div>
              <div className="pref-note">
                {note}{' '}
                {key === 'suggest' &&
                  data.settings.model.provider === 'ollama' &&
                  !data.settings.generateMemory &&
                  'Turn on Generate memory from chats first.'}
              </div>
            </div>
            <div className="pref-control">
              <Switch
                label={title}
                disabled={busy || (!allowed && !state.options[key])}
                value={state.options[key]}
                onChange={(value) => change({ action: 'access', option: key, value })}
              />
            </div>
          </div>
        )
      })}
      <div className="work-memory-heading">
        <h4>Saved work{saved.length ? ' · ' + saved.length : ''}</h4>
        <button
          className="btn"
          disabled={busy || !data.settings.memory || edit === 'new'}
          onClick={() => setEdit('new')}
        >
          <Plus size={15} />
          Add work memory
        </button>
      </div>
      {edit === 'new' && <Editor state={state} onChange={change} cancel={() => setEdit(undefined)} busy={busy} />}
      {(saved.length >= 5 || !!search) && (
        <input
          type="search"
          className="input"
          aria-label="Search work memory"
          placeholder="Search names, channels or priorities"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      )}
      {shown.map(render)}
      {!shown.length && (
        <p className="pref-note">
          {saved.length
            ? 'No matches.'
            : 'Try “Remember client Northstar” in chat, then “Keep an eye on this client” or “Stop flagging receipts”.'}
        </p>
      )}
      <details>
        <summary>How work memory stays private</summary>
        <p className="pref-note">
          Suggestions use short statements you type in ordinary desktop chats. No scanning earlier chats, pasted
          text, connected apps or attachments. Only you can set priorities. Work memory stays out of drafts, tools,
          online models and the phone feed.
        </p>
        <p className="pref-note">
          Editing or deleting a source removes the linked memory or priority. Moving or archiving a channel removes
          its entries. Disabling history or saved memories turns off all three options. Chat messages remain in
          your workspace export.
        </p>
      </details>
    </section>
  )
}
