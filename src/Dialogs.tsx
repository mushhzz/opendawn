import { useState, useEffect, useMemo, useRef, type ReactNode, type FormEvent } from 'react'
import {
  BookmarkSimple,
  ChatCircle,
  Code,
  Copy,
  DeviceMobile,
  DownloadSimple,
  FolderSimple,
  KeyReturn,
  MagnifyingGlass,
  X,
} from '@phosphor-icons/react'
import {
  type Channel,
  type ChannelColor,
  type ChannelIcon,
  accents,
  mainId,
  taskLabels,
  artifactLabels,
} from '../shared/app.ts'
import { useApp, type Overlay, type Route } from './workspace.tsx'
import { MailSuggestion } from './plugins/MailSuggestion.tsx'
import {
  cx,
  channelIcons,
  ChannelMark,
  FileMark,
  TaskMark,
  Modal,
  OpenDawnMark,
  IconButton,
  Submit,
  Empty,
  timeLabel,
  copyText,
} from './ui.tsx'
import { RoutineDialog, ChannelChooser } from './RoutineDialog.tsx'
import { WorkflowDialog } from './workflows/WorkflowDialog.tsx'
import { Plugins, Sources, Source, Review } from './plugins/index.tsx'
import { VoiceChat, VoiceMessage } from './voice/index.tsx'
import { InboxDialog } from './Inbox.tsx'
import { GoalEditor } from './goals/GoalEditor.tsx'
import { WebSearch } from './browser/WebSearch.tsx'
import { ImportFile } from './ImportFile.tsx'
import { FolderPicker, useFolderPath } from './FolderPicker.tsx'
import { Settings } from './Settings.tsx'
import { PastDialog, usePastSearch } from './past/Past.tsx'
import './dialogs.css'

type For<K extends Overlay['name']> = Extract<Overlay, { name: K }>

function ChannelDialog({ kind = 'channel', id, parent }: For<'channel'>) {
  const { data, open, mutate, go, notice } = useApp()
  const current = data.channels.find((c) => c.id === id)
  const group = kind === 'group',
    simple = group || kind === 'session'
  const [title, setTitle] = useState(current?.title || '')
  const [purpose, setPurpose] = useState(current?.instructions || '')
  const [icon, setIcon] = useState<ChannelIcon>(current?.icon || 'work')
  const [color, setColor] = useState<ChannelColor>(current?.color || 'orange')
  const [assigned, assign] = useState(current?.parent || parent || '')
  const [showIcons, chooseIcons] = useState(false)
  const [busy, setBusy] = useState(false)
  const close = () => open(null)
  const Icon = channelIcons[icon]
  const parents = data.channels.filter((c) => c.kind === 'group')
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!title.trim() || busy) return
    setBusy(true)
    const body = { kind, title, ...(!simple && { icon, color, instructions: purpose, parent: assigned || null }) }
    const result = await mutate<Channel>('/channels' + (id ? '/' + id : ''), body, id ? 'PATCH' : 'POST')
    setBusy(false)
    if (result) {
      if (!id && !group) go({ view: 'chat', channel: result.id })
      else {
        close()
        if (!id && group)
          notice('Group created', 'Add channel', () => open({ name: 'channel', parent: result.id }))
      }
    }
  }
  return (
    <Modal
      title={(current ? (simple ? 'Rename ' : 'Edit ') : 'New ') + kind}
      className="channel-modal"
      close={close}
    >
      <form className="modal-body stack" onSubmit={submit}>
        {!simple && (
          <div className="channel-icon-choice">
            <button
              type="button"
              className="choose-icon"
              aria-expanded={showIcons}
              onClick={() => chooseIcons(!showIcons)}
            >
              <Icon size={48} weight="duotone" color={accents[color]} />
              Choose an icon
            </button>
            {showIcons && (
              <div className="icon-grid">
                {(Object.keys(channelIcons) as ChannelIcon[]).map((key) => {
                  const Mark = channelIcons[key]
                  return (
                    <button
                      type="button"
                      key={key}
                      aria-label={key + ' icon'}
                      aria-pressed={key === icon}
                      onClick={() => {
                        setIcon(key)
                        chooseIcons(false)
                      }}
                    >
                      <Mark size={23} weight="duotone" color={accents[color]} />
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        )}
        <label className="field">
          Name
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
            maxLength={160}
            data-autofocus
            placeholder={group ? 'Group name' : simple ? 'Session name' : 'Channel name'}
          />
        </label>
        {!simple && (
          <>
            <label className="field">
              Purpose (optional)
              <textarea
                rows={3}
                maxLength={5000}
                placeholder="How should OpenDawn use this channel?"
                value={purpose}
                onChange={(e) => setPurpose(e.target.value)}
              />
            </label>
            {parents.length > 0 && (
              <label className="field">
                Group
                <select value={assigned} onChange={(e) => assign(e.target.value)}>
                  <option value="">None</option>
                  {parents.map((c) => (
                    <option value={c.id} key={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="field">
              Color
              <div className="channel-colors" role="group" aria-label="Channel color">
                {(Object.keys(accents) as ChannelColor[]).map((key) => (
                  <button
                    type="button"
                    aria-label={key}
                    aria-pressed={key === color}
                    key={key}
                    style={{ backgroundColor: accents[key] }}
                    onClick={() => setColor(key)}
                  />
                ))}
              </div>
            </div>
          </>
        )}
        <div className="dialog-actions">
          <button className="btn" type="button" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" disabled={!title.trim() || busy}>
            {current ? 'Save' : 'Create'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
function SessionDialog({ initial }: { initial?: string }) {
  const { open, mutate, send, go, data, small, notice } = useApp()
  const field = useFolderPath()
  const { path, choosing } = field
  const [title, setTitle] = useState(initial || '')
  const [text, setText] = useState('')
  const [existing, setExisting] = useState(false)
  const [busy, setBusy] = useState(false)
  const close = () => open(null)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy || (existing && (choosing || !path.trim()))) return
    const name =
      title.trim() ||
      (existing ? path.trim().split('/').filter(Boolean).at(-1)?.slice(0, 160) : '') ||
      text.trim().slice(0, 52) ||
      'New session'
    setBusy(true)
    const session = await mutate<Channel>('/channels', {
      title: name,
      kind: 'session',
      path: existing ? path.trim() : undefined,
    })
    if (session) {
      if (text.trim() && !existing) await send({ text: text.trim(), channel: session.id })
      go({ channel: session.id, view: small && text.trim() ? 'chat' : 'project' })
      if (existing) notice('Choose files to include in the session.')
    }
    setBusy(false)
  }
  return (
    <Modal title="New session" className="session-dialog" close={close}>
      <form className="modal-body stack" onSubmit={submit}>
        <div className="session-mode">
          <button type="button" aria-pressed={!existing} onClick={() => setExisting(false)}>
            <Code size={20} />
            <strong>Start fresh</strong>
            <small>New local folder</small>
          </button>
          <button type="button" aria-pressed={existing} onClick={() => setExisting(true)}>
            <FolderSimple size={20} />
            <strong>Use a project</strong>
            <small>Choose a folder</small>
          </button>
        </div>
        <label className="field">
          Session name
          <input
            maxLength={160}
            value={title}
            data-autofocus
            placeholder="New session"
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        {existing ? (
          <FolderPicker purpose="project" field={field} disabled={busy} />
        ) : (
          <label className="field">
            What should we work on?
            <textarea
              rows={4}
              placeholder="Build a simple habit tracker in one HTML file"
              value={text}
              maxLength={20000}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
        )}
        <p className="form-note">
          Changes need your approval before OpenDawn writes files.
          {['claude', 'codex'].includes(data.settings.model.provider)
            ? ' Selected files will be sent to your online provider.'
            : ''}
        </p>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || (existing && (choosing || !path.trim()))}>
            {existing ? 'Choose files' : 'Start session'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

type SearchHit = {
  id: string
  type: 'Messages' | 'Channels' | 'Tasks' | 'Files' | 'Past chats'
  title: string
  subtitle: string
  icon: ReactNode
  at: number
  route: Route
}
function excerpt(text: string, term: string) {
  const t = text.replace(/[ \n\t]+/g, ' ').trim()
  const index = term ? t.toLocaleLowerCase().indexOf(term) : 0
  return index > 30 ? '…' + t.slice(index - 25) : t
}
function SearchDialog({ saved = false }: { saved?: boolean }) {
  const { data, go, open, small } = useApp()
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [kind, setKind] = useState<'All' | SearchHit['type']>('All')
  const [limit, setLimit] = useState(32)
  const list = useRef<HTMLDivElement>(null)
  const past = usePastSearch(
    query,
    !saved && Boolean(data.pastCount) && (kind === 'Past chats' || (kind === 'All' && !!query.trim())),
    kind === 'Past chats' ? limit + 1 : 10,
  )
  const visit = (hit: SearchHit) =>
    hit.type === 'Past chats' ? open({ name: 'past', id: hit.id, query }) : go(hit.route)
  const hits = useMemo(() => {
    const term = query.toLocaleLowerCase().trim()
    const words = term.split(/\s+/)
    const results: SearchHit[] = []
    const channels = new Map(data.channels.map((c) => [c.id, c]))
    const add = (hit: SearchHit, extra = '') => {
      const candidate = (hit.title + ' ' + hit.subtitle + ' ' + extra).toLocaleLowerCase()
      if ((kind === 'All' || hit.type === kind) && words.every((w) => candidate.includes(w))) results.push(hit)
    }
    for (const m of data.messages) {
      if ((saved && !m.saved) || m.suggestion || (!m.text && !m.attachments?.length && !m.approval)) continue
      const channel = channels.get(m.channel)
      const title = m.text || data.attachments.find((a) => m.attachments?.includes(a.id))?.name || 'Approval'
      const subtitle =
        (m.role === 'user' ? 'You' : 'OpenDawn') +
        ' · ' +
        (channel?.title || 'Everything') +
        ' · ' +
        timeLabel(m.createdAt, data.settings.timezone)
      const target: Route = m.task
        ? { view: 'task', channel: m.channel, id: m.task, anchor: m.id }
        : { view: 'chat', channel: channel?.archived ? mainId : m.channel, anchor: m.id }
      add(
        {
          id: m.id,
          title: excerpt(title, words[0]),
          subtitle,
          type: 'Messages',
          icon: m.saved ? <BookmarkSimple weight="fill" /> : <ChatCircle />,
          at: m.createdAt,
          route: target,
        },
        title,
      )
    }
    if (!saved) {
      for (const c of data.channels)
        if (c.kind !== 'group' && !c.archived)
          add({
            id: c.id,
            title: c.title,
            subtitle: c.kind === 'session' ? 'Session' : c.instructions || 'Channel',
            type: 'Channels',
            icon: <ChannelMark channel={c} />,
            at: c.updatedAt,
            route: { view: c.kind === 'session' && !small ? 'project' : 'chat', channel: c.id },
          })
      for (const t of data.tasks)
        add(
          {
            id: t.id,
            title: t.title,
            subtitle: taskLabels[t.status] + ' · ' + t.summary,
            type: 'Tasks',
            icon: <TaskMark status={t.status} />,
            at: t.updatedAt,
            route: { view: 'task', channel: t.channel, id: t.id },
          },
          t.prompt,
        )
      for (const f of data.artifacts)
        add({
          id: f.id,
          title: f.title,
          subtitle: artifactLabels[f.kind] + ' · ' + f.preview,
          type: 'Files',
          icon: <FileMark kind={f.kind} />,
          at: f.updatedAt,
          route: { view: 'file', channel: f.channel, id: f.id },
        })
    }
    for (const r of past?.items || [])
      results.push({
        id: r.id,
        title: r.title,
        subtitle: r.origin + ' · ' + r.excerpt,
        type: 'Past chats',
        icon: <ChatCircle />,
        at: r.at,
        route: { view: 'chat', channel: mainId },
      })
    results.sort((a, b) => b.at - a.at)
    return results
  }, [query, kind, data, small, saved, past])
  const visible = hits.slice(0, limit)
  useEffect(() => {
    setIndex(0)
    setLimit(32)
  }, [query, kind])
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [index])
  const close = () => open(null)
  return (
    <Modal title={saved ? 'Saved messages' : 'Search'} className="search-dialog" noHeader close={close}>
      <div
        className="search-title"
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            setIndex((i) =>
              visible.length ? (i + visible.length + (e.key === 'ArrowDown' ? 1 : -1)) % visible.length : 0,
            )
          }
          if (e.key === 'Enter' && visible[index] && e.target instanceof HTMLInputElement) {
            e.preventDefault()
            visit(visible[index])
          }
        }}
      >
        <MagnifyingGlass size={21} />
        <input
          aria-label={saved ? 'Search saved messages' : 'Search everything'}
          placeholder={saved ? 'Search saved messages' : 'Search everything'}
          data-autofocus
          autoComplete="off"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <IconButton label="Close search" icon={X} onClick={close} />
      </div>
      {!saved && (
        <div className="tabs">
          {(
            [
              'All',
              'Messages',
              'Tasks',
              'Files',
              'Channels',
              ...(data.pastCount ? ['Past chats' as const] : []),
            ] as const
          ).map((name) => (
            <button key={name} className={cx(kind === name && 'active')} onClick={() => setKind(name)}>
              {name}
            </button>
          ))}
        </div>
      )}
      <div ref={list} className="search-list" role="listbox" aria-label="Search results">
        {!visible.length && (
          <Empty
            title={saved && !query ? 'No saved messages' : 'No matches'}
            icon={saved ? BookmarkSimple : MagnifyingGlass}
          >
            <p>
              {saved && !query
                ? 'Save messages from the menu on a chat bubble.'
                : 'Try another word or a shorter phrase.'}
            </p>
          </Empty>
        )}
        {visible.map((hit, i) => (
          <button
            key={hit.type + hit.id}
            role="option"
            aria-selected={index === i}
            onMouseMove={() => {
              if (index !== i) setIndex(i)
            }}
            onClick={() => visit(hit)}
          >
            {hit.icon}
            <span>
              <strong className="truncate">{hit.title}</strong>
              <small className="truncate">{hit.subtitle}</small>
            </span>
            {index === i && <KeyReturn size={14} />}
          </button>
        ))}
        {hits.length > limit && (
          <button className="text-btn" onClick={() => setLimit(limit + 32)}>
            Show more
          </button>
        )}
      </div>
      <footer className="search-footer">
        <small>
          {hits.length} {saved ? 'saved ' : ''}
          {hits.length === 1 ? 'result' : 'results'}
        </small>
        <span className="spacer" />
        <button className="text-btn" onClick={() => open({ name: 'search', saved: !saved })}>
          <BookmarkSimple size={14} />
          {saved ? 'Search everything' : 'Saved messages'}
        </button>
      </footer>
    </Modal>
  )
}
function ConfirmDialog({ title, body, label, action }: For<'confirm'>) {
  const { open, notice } = useApp()
  const close = () => open(null)
  return (
    <Modal
      title={title}
      close={close}
      footer={
        <>
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <Submit
            className="btn destructive"
            onClick={async () => {
              try {
                await action()
              } catch (e) {
                notice(e instanceof Error ? e.message : 'Couldn’t complete the action.')
              }
              close()
            }}
          >
            {label}
          </Submit>
        </>
      }
    >
      <div className="modal-body">
        <p>{body}</p>
      </div>
    </Modal>
  )
}
function RenameDialog({ id, type }: For<'rename'>) {
  const { open, data, mutate } = useApp()
  const [title, setTitle] = useState(data[type].find((f) => f.id === id)?.title || '')
  const close = () => open(null)
  return (
    <Modal title={'Rename ' + (type === 'tasks' ? 'task' : 'file')} close={close}>
      <form
        className="modal-body stack"
        onSubmit={async (e) => {
          e.preventDefault()
          if (title.trim() && (await mutate('/' + type + '/' + id, { title }, 'PATCH'))) close()
        }}
      >
        <label className="field">
          Name
          <input
            maxLength={160}
            required
            data-autofocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onFocus={(e) => e.target.select()}
          />
        </label>
        <div className="dialog-actions">
          <button className="btn" type="button" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" disabled={!title.trim()}>
            Save
          </button>
        </div>
      </form>
    </Modal>
  )
}
function MoveDialog({ id }: For<'move'>) {
  const { open, data, mutate, go, route, notice } = useApp()
  const task = data.tasks.find((t) => t.id === id)
  const [target, setTarget] = useState(task?.channel || mainId)
  const close = () => open(null)
  return (
    <Modal
      title="Move to channel"
      close={close}
      footer={
        <>
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <Submit
            disabled={target === task?.channel}
            onClick={async () => {
              if (await mutate('/tasks/' + id, { channel: target }, 'PATCH')) {
                if (route.view === 'task' && route.id === id) go({ view: 'task', channel: target, id }, true)
                else close()
                notice('Task moved')
              }
            }}
          >
            Move
          </Submit>
        </>
      }
    >
      <div className="modal-body">
        <ChannelChooser value={target} onChange={setTarget} />
      </div>
    </Modal>
  )
}
function InfoDialog({ which }: { which: 'phone' | 'about' | 'shortcuts' }) {
  const { open, notice } = useApp()
  const close = () => open(null)
  const keys = [
    ['Search', '⌘ K'],
    ['Settings', '⌘ ,'],
    ['Open or close sidebar', '⇧ ⌘ B'],
    ['Add files', '⌘ U'],
    ['Voice chat', '⌃ ⌘ T'],
    ['Send message', 'Return'],
    ['Insert a line break', '⇧ Return'],
    ['Show commands', '/'],
    ['Close a panel or dialog', 'Esc'],
    ['Keyboard shortcuts', '⌘ /'],
  ]
  return (
    <Modal
      title={
        which === 'phone'
          ? 'OpenDawn on your devices'
          : which === 'shortcuts'
            ? 'Keyboard shortcuts'
            : 'About OpenDawn'
      }
      close={close}
    >
      <div className="modal-body">
        {which === 'phone' ? (
          <div className="info-hero">
            <DeviceMobile size={33} weight="light" />
            <strong>One workspace on this Mac</strong>
            <p>
              Open this address in another browser on this computer, or install it as a web app. A narrow window
              shows the mobile layout.
            </p>
            <button className="btn" onClick={() => copyText(location.origin, notice)}>
              <Copy />
              Copy local address
            </button>
            <p>The server only listens on this Mac. Your phone can’t reach it over Wi-Fi.</p>
          </div>
        ) : which === 'shortcuts' ? (
          <div className="shortcuts">
            {keys.map(([action, key]) => (
              <div className="row" key={key}>
                <span>{action}</span>
                <span className="spacer" />
                {key.split(' ').map((k) => (
                  <kbd key={k}>{k}</kbd>
                ))}
              </div>
            ))}
          </div>
        ) : (
          <div className="info-hero">
            <OpenDawnMark />
            <strong>OpenDawn</strong>
            <p>A personal assistant that runs on your computer. Choose where your requests go in Settings.</p>
            <p>
              Use Tasks for background work, Make for editable files, and Sessions for code changes you can review.
              Type / in chat for commands.
            </p>
            <button className="btn" onClick={() => open({ name: 'settings', section: 'Models' })}>
              Choose a model
            </button>
            <button className="text-btn" onClick={() => open({ name: 'shortcuts' })}>
              Keyboard shortcuts
            </button>
          </div>
        )}
      </div>
    </Modal>
  )
}
function RecordingDialog({ channel, task }: { channel: string; task?: string }) {
  const { data, mutate, online, open, notice } = useApp()
  const [idempotencyKey] = useState(() => crypto.randomUUID())
  const model = data.settings.model
  const previous = useRef(model)
  const label = model.provider === 'claude' ? 'Claude Code' : model.provider === 'codex' ? 'Codex' : undefined
  return (
    <VoiceMessage
      disabled={!online}
      providerLabel={label}
      goalReply={!!task && data.tasks.some((t) => t.id === task && t.goal)}
      onClose={() => open(null)}
      onSend={async (audio, text) => {
        if (model.provider !== previous.current.provider || model.model !== previous.current.model) {
          previous.current = model
          notice('Your model changed. Check the transcript destination before sending again.')
          return false
        }
        // A recording is its own turn. An unsent draft, quote, or file remains in the composer.
        const header = JSON.stringify({ text, channel, task, model, idempotencyKey })
        return Boolean(await mutate('/voice-messages', new Blob([header, '\n', audio])))
      }}
    />
  )
}

export function Dialogs() {
  const { overlay: o, open, data, send, channel, go, route } = useApp()
  if (!o) return null
  switch (o.name) {
    case 'settings':
      return <Settings initial={o.section} />
    case 'voice':
      return <VoiceChat />
    case 'recording':
      return <RecordingDialog key={o.task || o.channel} channel={o.channel} task={o.task} />
    case 'plugins':
      return <Plugins id={o.id} />
    case 'sources':
      return <Sources id={o.id} />
    case 'source':
      return <Source id={o.id} />
    case 'review':
      return <Review key={o.id || o.type} {...o} />
    case 'mailSuggestion':
      return <MailSuggestion key={o.id + o.mode} {...o} />
    case 'move':
      return <MoveDialog {...o} />
    case 'rename':
      return <RenameDialog {...o} />
    case 'channel':
      return <ChannelDialog {...o} />
    case 'confirm':
      return <ConfirmDialog {...o} />
    case 'session':
      return <SessionDialog initial={o.title} />
    case 'routine':
      return <RoutineDialog key={o.id} {...o} />
    case 'workflows':
      return <WorkflowDialog key={o.channel} {...o} />
    case 'past':
      return <PastDialog id={o.id} query={o.query} />
    case 'search':
      return <SearchDialog key={String(o.saved)} saved={o.saved} />
    case 'shortcuts':
    case 'phone':
    case 'about':
      return <InfoDialog which={o.name} />
    case 'inbox':
      return <InboxDialog target={o.channel} />
    case 'goal': {
      const m = data.messages.find((message) => message.id === o.id)
      if (!m?.goal || m.goal.phase !== 'ready') return null
      return <GoalEditor key={m.id + '-' + m.goal.revision} message={m} card={m.goal} />
    }
    case 'webSearch':
      return (
        <WebSearch
          key={JSON.stringify(data.settings.model)}
          initial={o.query}
          initialTab={o.tab}
          recipients={[data.settings.model]}
          initialRequest={o.request}
          providerLabel={
            data.settings.model.provider === 'codex'
              ? 'Codex'
              : data.settings.model.provider === 'claude'
                ? 'Claude Code'
                : undefined
          }
          onResearch={async (token, text, format) => {
            const target = o.channel || channel.id
            const message = await send({
              channel: target,
              text,
              research: token,
              researchModel: data.settings.model,
              researchOutput: format,
            })
            if (message && (target !== channel.id || route.view !== 'chat')) go({ view: 'chat', channel: target })
            return !!message
          }}
          onClose={() => open(null)}
          onChoose={async (url, _title, query) => {
            open(null)
            const purpose =
              o.request && query === o.query ? o.request : 'Summarize what this page says about ' + query + '.'
            const target = o.channel || channel.id
            const message = await send({
              channel: target,
              text: 'Read <' + url + '>. ' + purpose,
              intent: 'browser',
            })
            if (message && (target !== channel.id || route.view !== 'chat')) go({ view: 'chat', channel: target })
          }}
        />
      )
    case 'import':
      return (
        <ImportFile
          selected={o.selected}
          attachment={o.id ? data.attachments.find((f) => f.id === o.id) : undefined}
        />
      )
    case 'image': {
      const file = data.attachments.find((f) => f.id === o.id)
      return (
        <Modal title={file?.name || 'Image'} close={() => open(null)} className="image-dialog">
          <img src={'/api/attachments/' + o.id + '?inline=1'} alt={file?.name} />
          <footer className="modal-footer">
            <a className="btn" href={'/api/attachments/' + o.id} download>
              <DownloadSimple />
              Download
            </a>
          </footer>
        </Modal>
      )
    }
  }
}
