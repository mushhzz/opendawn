import { workspaceKey } from './connection.ts'
import {
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useCallback,
  lazy,
  Suspense,
  type Dispatch,
  type SetStateAction,
} from 'react'
import {
  ArrowBendDownLeft,
  ArrowCounterClockwise,
  ArrowsInSimple,
  ArrowsOutSimple,
  CaretLeft,
  ChatCircle,
  CircleNotch,
  ClockCounterClockwise,
  Code,
  Copy,
  DownloadSimple,
  Eye,
  LinkSimple,
  PencilSimple,
  Sparkle,
  Square,
  X,
} from '@phosphor-icons/react'
import {
  type Artifact,
  type ArtifactRevision,
  type Comment,
  type Message,
  artifactLabels,
  isRunning,
} from '../shared/app.ts'

import { useApp, request } from './workspace.tsx'
import {
  cx,
  copyText,
  IconButton,
  Menu,
  Item,
  Line,
  Popover,
  Submit,
  Empty,
  FileMark,
  timeLabel,
  useAutoSize,
} from './ui.tsx'
import RichText from './Markdown.tsx'
import { FileMenu, FileDownloads } from './Make.tsx'
import { ArtifactPreview } from './browser/ArtifactPreview.tsx'
import { Sheet } from './editors/Sheet.tsx'
import { Board, Deck } from './editors/Deck.tsx'
import './files.css'

const DocumentEditor = lazy(() => import('./editors/Document.tsx'))
type FileSnapshot = {
  file: Artifact
  current: ArtifactRevision
  versions: Omit<ArtifactRevision, 'body' | 'artifact' | 'updatedAt'>[]
  comments: Comment[]
}
type Working = { base: number; original: string; text: string; source: boolean }
type FileDrawer = 'history' | 'comments'
const fileInfo = (f: Artifact) => '/artifacts/' + f.id

function Toolbar({
  file,
  current,
  expand,
  setExpand,
  working,
  dirty,
  save,
  cancel,
  drawer,
  toggleDrawer,
  editing,
  changeMode,
  begin,
  old,
  restore,
  hasComments,
}: {
  file: Artifact
  current: ArtifactRevision
  expand: boolean
  setExpand: (v: boolean) => void
  working: boolean
  dirty: boolean
  save: () => Promise<void>
  cancel: () => void
  drawer?: FileDrawer
  toggleDrawer: (view: FileDrawer, trigger: HTMLButtonElement) => void
  editing?: Working
  changeMode: () => void
  begin: (source?: boolean) => void
  old: boolean
  restore: () => Promise<void>
  hasComments: boolean
}) {
  const { go, back, open, small, notice } = useApp()
  const markup = ['page', 'motion', 'design'].includes(file.kind)
  return (
    <>
      <header className="panel-head file-heading">
        <IconButton
          icon={CaretLeft}
          size={17}
          label="Back to Make"
          onClick={() => go({ view: 'make', channel: file.channel })}
        />
        <button
          className="file-name"
          aria-label={'Rename ' + file.title}
          title={file.title}
          onClick={() => open({ name: 'rename', type: 'artifacts', id: file.id })}
        >
          <FileMark kind={file.kind} size={16} />
          <span className="truncate">{file.title}</span>
        </button>
        <span className="spacer" />
        <IconButton
          icon={ClockCounterClockwise}
          size={17}
          label="Version history"
          aria-expanded={drawer === 'history'}
          disabled={!!editing}
          onClick={(e) => toggleDrawer('history', e.currentTarget)}
        />
        <IconButton
          icon={ChatCircle}
          size={17}
          label="Comments"
          aria-expanded={drawer === 'comments'}
          className={hasComments ? 'has-dot' : ''}
          onClick={(e) => toggleDrawer('comments', e.currentTarget)}
        />
        <Menu
          align="end"
          label={'Download version ' + current.version}
          trigger={
            <button className="icon-btn" aria-label="Download file" disabled={dirty}>
              <DownloadSimple size={17} />
            </button>
          }
        >
          <FileDownloads file={file} version={current.version} />
          <Line />
          <Item icon={Copy} onClick={() => copyText(current.body, notice)}>
            Copy source
          </Item>
        </Menu>
        <FileMenu panel file={file} disabled={dirty} />
        {!small && (
          <IconButton
            label={expand ? 'Restore split view' : 'Expand file'}
            icon={expand ? ArrowsInSimple : ArrowsOutSimple}
            onClick={() => setExpand(!expand)}
          />
        )}
        <IconButton label="Close file" icon={X} onClick={back} />
      </header>
      <div className="file-subhead">
        <span>
          {editing
            ? dirty
              ? 'Unsaved changes'
              : 'Editing'
            : artifactLabels[file.kind] + ' · Version ' + current.version}
        </span>
        <span className="spacer" />
        {!editing && !old && Boolean(file.webSources?.length || file.sources?.length) && (
          <Popover
            align="end"
            trigger={
              <button type="button" aria-label="File sources" className="btn small">
                <LinkSimple size={14} />
                {!small && 'Sources'}
              </button>
            }
          >
            <div className="file-sources">
              <strong>File sources</strong>
              {file.webReview?.version === current.version && (
                <p className="source-warning">{file.webReview.note}</p>
              )}
              {file.webSources?.map((page, index) => (
                <a key={page.url} href={page.url} rel="noopener noreferrer" target="_blank">
                  <span className="truncate">
                    {index + 1}. {page.title}
                  </span>
                  <small className="truncate">{page.url}</small>
                </a>
              ))}
              {file.sources?.map((s, i) => (
                <button key={s.id} type="button" onClick={() => open({ name: 'source', id: s.id })}>
                  <span className="truncate">
                    {(file.webSources?.length || 0) + i + 1}. {s.title}
                  </span>
                  <small>{s.source}</small>
                </button>
              ))}
            </div>
          </Popover>
        )}
        {old ? (
          <Submit onClick={restore} disabled={working} className="btn small">
            <ArrowCounterClockwise />
            Restore version
          </Submit>
        ) : editing ? (
          <>
            {!markup && (
              <IconButton
                icon={editing.source ? Eye : Code}
                label={editing.source ? 'Visual editor' : 'Source editor'}
                onClick={changeMode}
              />
            )}
            <button className="text-btn" onClick={cancel}>
              Cancel
            </button>
            <Submit
              className="btn small primary"
              onClick={save}
              disabled={working || !dirty || !editing.text.trim()}
            >
              Save
            </Submit>
          </>
        ) : (
          <>
            {!markup && (
              <IconButton
                icon={Code}
                size={17}
                label="Edit source"
                disabled={working}
                onClick={() => begin(true)}
              />
            )}
            <button className="btn small" disabled={working} onClick={() => begin(markup)}>
              <PencilSimple />
              {markup ? 'Edit code' : 'Edit'}
            </button>
          </>
        )}
      </div>
    </>
  )
}
function Editor({
  file,
  body,
  editing,
  source,
  onChange,
  begin,
}: {
  file: Artifact
  body: string
  editing: boolean
  source: boolean
  onChange: (body: string) => void
  begin: () => void
}) {
  const { kind, title } = file
  const props = { editing, title, body, onChange }
  if (editing && source)
    return (
      <textarea
        className="source-editor"
        aria-label="Source editor"
        spellCheck={false}
        autoCapitalize="off"
        value={body}
        onChange={(e) => onChange(e.target.value)}
        autoFocus
        maxLength={900000}
      />
    )
  if (kind === 'sheet' || kind === 'data')
    return <Sheet {...props} chart={kind === 'data'} chartOptions={file.chart} begin={begin} />
  if (kind === 'slides') return <Deck {...props} />
  if (kind === 'whiteboard') return <Board {...props} />
  if (kind === 'page' || kind === 'design' || kind === 'motion')
    return <ArtifactPreview title={title} kind={kind} body={body} />
  return editing ? (
    <Suspense fallback={<div className="empty">Loading editor…</div>}>
      <DocumentEditor body={body} onChange={onChange} />
    </Suspense>
  ) : (
    <div className="paper-scroll">
      <article className="paper-content" onDoubleClick={begin}>
        <RichText text={body} webSources={file.webSources} sources={file.sources} />
      </article>
    </div>
  )
}
function Comments({
  snapshot,
  close,
  refresh,
  ask,
  text,
  setText,
}: {
  snapshot: FileSnapshot
  close: () => void
  refresh: () => void
  ask: (s: string) => void
  text: string
  setText: Dispatch<SetStateAction<string>>
}) {
  const { mutate, data, notice } = useApp()
  const posting = useRef(false)
  const [resolved, setResolved] = useState(false)
  const list = snapshot.comments.filter((c) => c.resolved === resolved).reverse()
  const file = snapshot.file
  const submit = async () => {
    if (!text.trim() || posting.current) return
    posting.current = true
    try {
      if (await mutate(fileInfo(file) + '/comments', { text: text.trim() })) {
        setText((value) => (value === text ? '' : value))
        setResolved(false)
        refresh()
      }
    } finally {
      posting.current = false
    }
  }
  return (
    <section className="file-drawer" aria-label="Comments">
      <div className="drawer-title">
        <strong>Comments</strong>
        <span className="spacer" />
        <IconButton label="Close comments" icon={X} size={16} onClick={close} />
      </div>
      <div className="drawer-inner">
        <textarea
          className="input"
          value={text}
          rows={3}
          placeholder="Add a comment"
          aria-label="Add a comment"
          maxLength={2000}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              if (!e.repeat) void submit()
            }
          }}
          autoFocus
        />
        <div className="dialog-actions">
          <Submit className="btn small primary" onClick={submit} disabled={!text.trim()}>
            Comment
          </Submit>
        </div>
        <div className="tabs">
          <button className={cx(!resolved && 'active')} onClick={() => setResolved(false)}>
            Open
          </button>
          <button className={cx(resolved && 'active')} onClick={() => setResolved(true)}>
            Resolved
          </button>
        </div>
        {list.map((c) => (
          <div className="comment" key={c.id}>
            <div className="row">
              <strong>You</strong>
              <small>{timeLabel(c.createdAt, data.settings.timezone)}</small>
            </div>
            <p className="selectable">{c.text}</p>
            <div className="row">
              {!resolved && (
                <button className="text-btn" onClick={() => ask(c.text)}>
                  <Sparkle size={14} />
                  Ask OpenDawn
                </button>
              )}
              <span className="spacer" />
              <button
                className="text-btn"
                onClick={async () => {
                  if (await mutate('/comments/' + c.id, { resolved: !c.resolved }, 'PATCH')) {
                    refresh()
                    notice(c.resolved ? 'Comment reopened' : 'Comment resolved')
                  }
                }}
              >
                {c.resolved ? 'Reopen' : 'Resolve'}
              </button>
            </div>
          </div>
        ))}
        {!list.length && <p className="pref-note">No {resolved ? 'resolved' : 'open'} comments yet.</p>}
      </div>
    </section>
  )
}
function History({
  snapshot,
  select,
  close,
}: {
  snapshot: FileSnapshot
  select: (v: number) => void
  close: () => void
}) {
  const { data } = useApp()
  return (
    <section className="file-drawer" aria-label="Version history">
      <div className="drawer-title">
        <strong>Version history</strong>
        <span className="spacer" />
        <IconButton label="Close version history" icon={X} size={16} onClick={close} />
      </div>
      <div className="drawer-inner">
        {snapshot.versions.map((v) => (
          <button
            key={v.id}
            className={cx('revision', v.version === snapshot.current.version && 'active')}
            autoFocus={v.version === snapshot.current.version}
            aria-pressed={v.version === snapshot.current.version}
            onClick={() => select(v.version)}
          >
            <span>
              Version {v.version}
              {v.version === snapshot.file.version ? ' · Latest' : ''}
            </span>
            <small>
              {v.by === 'you' ? 'You' : 'OpenDawn'} · {timeLabel(v.createdAt, data.settings.timezone)}
            </small>
          </button>
        ))}
      </div>
    </section>
  )
}
function FileAssistant({
  text,
  setText,
  busy,
  send,
  stop,
}: {
  text: string
  setText: (v: string) => void
  busy?: Message
  send: () => Promise<void>
  stop: () => void
}) {
  const field = useAutoSize(text, 118)
  return (
    <div className="ask-opendawn">
      <div className="file-prompt">
        {busy ? (
          <>
            <CircleNotch size={17} className="spinning" />
            <span className="truncate">{busy.activity || 'Updating file…'}</span>
            <span className="spacer" />
            <IconButton label="Stop editing" icon={Square} size={13} weight="fill" onClick={stop} />
          </>
        ) : (
          <>
            <Sparkle size={17} />
            <textarea
              ref={field}
              rows={1}
              aria-label="Ask OpenDawn to edit"
              placeholder="Ask about this file or make changes"
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={20000}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void send()
                }
              }}
            />
            <IconButton
              label="Send edit request"
              size={17}
              icon={ArrowBendDownLeft}
              disabled={!text.trim()}
              onClick={send}
            />
          </>
        )}
      </div>
    </div>
  )
}

export function FilePanel() {
  const { data, route, go, notice, send, mutate, beforeLeave, small } = useApp()
  const item = data.artifacts.find((a) => a.id === route.id)
  const [snapshot, setSnapshot] = useState<FileSnapshot>()
  const [show, setShow] = useState<FileDrawer>()
  const [comment, setComment] = useState('')
  const [covered, setCovered] = useState(false)
  const workspace = useRef<HTMLDivElement>(null)
  const drawerTrigger = useRef<HTMLButtonElement | null>(null)
  const closeDrawer = () => {
    setShow(undefined)
    drawerTrigger.current?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    const root = workspace.current
    const drawer = root?.querySelector('.file-drawer')
    if (!show || !root || !drawer) return
    // In narrow panels the drawer floats over the editor. Only the controls
    // that remain visible should be available to keyboard users.
    const measure = () => setCovered(getComputedStyle(drawer).position === 'absolute')
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    return () => observer.disconnect()
  }, [show])
  const [expanded, setExpanded] = useState(false)
  const [version, setVersion] = useState<number>()
  const [reload, load] = useState(0)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<Working>()
  const [draft, setDraft] = useState('')
  const [work, setWork] = useState('')
  const [saving, setSaving] = useState(false)
  const firstOpen = useRef('')
  const sending = useRef(false)
  const dirty = !!editing && editing.original !== editing.text
  const openRequest = data.messages.find((m) => m.id === work)
  const busy = openRequest && isRunning(openRequest.status) ? openRequest : undefined
  const current = snapshot?.current
  const old = !!current && !!item && current.version !== item.version
  const refresh = () => load((v) => v + 1)
  const cacheKey = workspaceKey('edit.' + item?.id)
  useEffect(() => {
    if (!item) return
    const ac = new AbortController()
    setError('')
    const path = fileInfo(item)
    if (firstOpen.current !== item.id) {
      firstOpen.current = item.id
      void mutate(path, { open: true }, 'PATCH')
    }
    request<FileSnapshot>(path + (version ? '?version=' + version : ''), undefined, 'GET', ac.signal)
      .then((result) => {
        if (ac.signal.aborted) return
        setSnapshot(result)
      })
      .catch((e) => {
        if (!ac.signal.aborted) setError(e.message)
      })
    return () => ac.abort()
  }, [item?.id, item?.version, version, reload])
  const restored = useRef(false)
  useEffect(() => {
    if (!snapshot || restored.current) return
    restored.current = true
    try {
      const saved = JSON.parse(sessionStorage.getItem(cacheKey) || 'null') as Working | null
      if (saved && typeof saved.text === 'string' && saved.text !== saved.original) {
        setEditing(saved)
        notice('Recovered your unsaved changes.')
      }
    } catch {}
  }, [snapshot])
  useEffect(() => {
    if (!editing) return
    try {
      if (dirty) sessionStorage.setItem(cacheKey, JSON.stringify(editing))
      else sessionStorage.removeItem(cacheKey)
    } catch {}
  }, [editing, dirty])
  const clear = () => {
    setEditing(undefined)
    sessionStorage.removeItem(cacheKey)
    beforeLeave.current = undefined
  }
  const canLeave = useCallback(() => {
    if (!dirty) return true
    if (!window.confirm('Discard your unsaved changes?')) return false
    clear()
    return true
  }, [dirty, cacheKey])
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    beforeLeave.current = canLeave
    window.addEventListener('beforeunload', warn)
    return () => {
      beforeLeave.current = undefined
      window.removeEventListener('beforeunload', warn)
    }
  }, [canLeave])
  const save = async () => {
    if (!item || !editing || saving || !dirty || !editing.text.trim()) return
    setSaving(true)
    const f = await mutate<Artifact>(fileInfo(item), { version: editing.base, body: editing.text }, 'PUT')
    setSaving(false)
    if (f) {
      clear()
      setVersion(undefined)
      refresh()
      notice('Saved version ' + f.version)
    }
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!editing || e.key.toLowerCase() !== 's' || !(e.ctrlKey || e.metaKey)) return
      e.preventDefault()
      void save()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  if (!item || error)
    return (
      <Empty title={error || 'This file is no longer here'}>
        <button className="btn" onClick={() => go({ view: 'make' })}>
          Back to Make
        </button>
      </Empty>
    )
  if (!snapshot || !current)
    return (
      <div className="starting">
        <CircleNotch className="spinning" size={24} />
      </div>
    )
  const begin = (source = false) => {
    if (old || busy) return
    setEditing({ base: current.version, original: current.body, text: current.body, source })
    setShow(undefined)
  }
  const restore = async () => {
    if (!old) return
    const file = await mutate<Artifact>(fileInfo(item), { version: item.version, body: current.body }, 'PUT')
    if (file) {
      setVersion(undefined)
      setShow(undefined)
      refresh()
      notice('Restored version ' + current.version + ' as version ' + file.version)
    }
  }
  const ask = async () => {
    if (!draft.trim() || sending.current || editing || busy) return
    sending.current = true
    const m = await send({ channel: item.channel, artifact: item.id, text: draft.trim() })
    if (m) {
      setDraft('')
      setWork(m.id)
      setVersion(undefined)
    }
    sending.current = false
  }
  const saveCopy = async () => {
    if (!editing) return
    const f = await mutate<Artifact>('/artifacts', {
      body: editing.text,
      title: 'Copy of ' + item.title.slice(0, 148),
      kind: item.kind,
      channel: item.channel,
    })
    if (f) {
      clear()
      go({ view: 'file', id: f.id, channel: f.channel })
    }
  }
  return (
    <section
      className={cx('panel file-panel', expanded && !small && 'expanded-file')}
      aria-label="File"
      onKeyDown={(e) => {
        if (
          show &&
          e.key === 'Escape' &&
          !e.nativeEvent.isComposing &&
          e.currentTarget.contains(e.target as Node)
        ) {
          e.preventDefault()
          e.stopPropagation()
          closeDrawer()
        }
      }}
    >
      <Toolbar
        file={item}
        current={current}
        working={saving || !!busy}
        expand={expanded}
        setExpand={setExpanded}
        drawer={show}
        toggleDrawer={(view, trigger) => {
          drawerTrigger.current = trigger
          setShow(show === view ? undefined : view)
        }}
        editing={editing}
        changeMode={() => editing && setEditing({ ...editing, source: !editing.source })}
        begin={begin}
        old={old && !editing}
        restore={restore}
        dirty={dirty}
        save={save}
        cancel={() => {
          if (canLeave()) clear()
        }}
        hasComments={snapshot.comments.some((c) => !c.resolved)}
      />
      {editing && editing.base !== item.version && (
        <div className="file-warning">
          This file changed while you were editing. Save your changes separately.
          <Submit className="btn small" onClick={saveCopy}>
            Save a copy
          </Submit>
        </div>
      )}
      {old && !editing && (
        <div className="file-warning">
          Viewing an earlier version.
          <button
            className="btn small"
            onClick={() => {
              setVersion(undefined)
              setShow(undefined)
            }}
          >
            View latest
          </button>
        </div>
      )}
      <div className="file-workspace" ref={workspace}>
        <div className="preview-panel" inert={!!show && covered}>
          <Editor
            key={editing ? 'edit-' + editing.base : current.version}
            file={item}
            body={editing ? editing.text : current.body}
            editing={!!editing}
            source={editing?.source || false}
            onChange={(text) => setEditing((s) => s && { ...s, text })}
            begin={() => begin()}
          />
        </div>
        {show === 'comments' && (
          <Comments
            snapshot={snapshot}
            text={comment}
            setText={setComment}
            close={closeDrawer}
            refresh={refresh}
            ask={(s) => {
              setDraft('Address this comment in the file: ' + s)
              setShow(undefined)
              requestAnimationFrame(() =>
                document.querySelector<HTMLTextAreaElement>('.file-prompt textarea')?.focus(),
              )
            }}
          />
        )}
        {show === 'history' && (
          <History
            snapshot={snapshot}
            close={closeDrawer}
            select={(v) => {
              setVersion(v === item.version ? undefined : v)
              if (!expanded || small) closeDrawer()
            }}
          />
        )}
      </div>
      {openRequest?.status === 'done' && openRequest.artifact !== item.id && !editing && (
        <section className="file-answer" aria-label="OpenDawn’s reply">
          <div className="row">
            <Sparkle size={15} />
            <strong>OpenDawn</strong>
            <div className="spacer" />
            {openRequest.artifact ? (
              <button
                type="button"
                className="text-btn"
                onClick={() => go({ view: 'file', channel: openRequest.channel, id: openRequest.artifact! })}
              >
                Open new file
              </button>
            ) : (
              <button
                type="button"
                className="text-btn"
                onClick={() =>
                  go({
                    view: openRequest.task ? 'task' : 'chat',
                    id: openRequest.task,
                    channel: openRequest.channel,
                    anchor: openRequest.id,
                  })
                }
              >
                {openRequest.approval ? 'Review' : 'Open in chat'}
              </button>
            )}
            <button type="button" className="text-btn" onClick={() => setWork('')}>
              Dismiss
            </button>
          </div>
          <RichText text={openRequest.text} sources={openRequest.sources} />
        </section>
      )}
      {openRequest?.status === 'error' && (
        <div className="file-warning danger">
          {openRequest.error}
          <button className="btn small" onClick={() => setWork('')}>
            Dismiss
          </button>
        </div>
      )}
      {!editing && !old && (
        <FileAssistant
          text={draft}
          setText={setDraft}
          busy={busy}
          send={ask}
          stop={() => void mutate('/messages/' + busy?.id + '/stop')}
        />
      )}
    </section>
  )
}
