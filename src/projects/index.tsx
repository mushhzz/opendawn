import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowClockwise,
  ArrowLeft,
  CaretDown,
  CaretRight,
  Check,
  CheckCircle,
  CircleNotch,
  Code,
  Copy,
  FileCode,
  FileText,
  FolderOpen,
  GitDiff,
  Laptop,
  Plus,
  TextAlignLeft,
  WarningCircle,
  X,
  XCircle,
} from '@phosphor-icons/react'
import { parsePatch } from 'diff'
import {
  PROJECT_LIMITS,
  type ProjectChange,
  type ProjectInfo,
  type ProjectListing,
  type ProjectProposal,
} from '../../shared/projects.ts'
import { copyText, cx, Empty, FilterBox, IconButton, Item, Line, Menu, Segments, timeLabel } from '../ui.tsx'
import { request, useApp } from '../workspace.tsx'
import './projects.css'

interface ProjectState {
  project?: ProjectInfo
  listing?: ProjectListing
  warning?: string
  reviews: ProjectProposal[]
}

const units = (n: number) => (n >= 1024 ? (n / 1024).toFixed(n % 1024 ? 1 : 0) + ' KiB' : n + ' B')
const countFiles = (n: number) => n + ' ' + (n === 1 ? 'file' : 'files')
const states = { pending: 'For review', accepted: 'Applied', partial: 'Partly applied', rejected: 'Rejected' }
const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : 'Couldn’t load the project. Try again.'

function SessionPicker() {
  const { data, channel, go, open } = useApp()
  const sessions = data.channels
    .filter((c) => c.kind === 'session' && !c.archived)
    .sort((a, b) => b.updatedAt - a.updatedAt)
  return (
    <Menu
      label="Coding sessions"
      trigger={
        <button className="pj-picker" aria-label={'Switch session, current session ' + channel.title}>
          <Code size={18} />
          <strong className="truncate">{channel.title}</strong>
          <CaretDown size={12} />
        </button>
      }
    >
      {sessions.slice(0, 8).map((c) => (
        <Item
          key={c.id}
          icon={Laptop}
          selected={c.id === channel.id}
          onClick={() => go({ view: 'project', channel: c.id })}
        >
          {c.title}
        </Item>
      ))}
      <Line />
      <Item icon={Plus} onClick={() => open({ name: 'session' })}>
        New session
      </Item>
      <Item icon={Laptop} onClick={() => go({ view: 'sessions' })}>
        All sessions
      </Item>
    </Menu>
  )
}

function PathName({ path }: { path: string }) {
  const index = path.lastIndexOf('/') + 1
  return (
    <span className="pj-path" title={path}>
      <span>{path.slice(0, index)}</span>
      {path.slice(index)}
    </span>
  )
}

function Files({
  project,
  listing,
  warning,
  busy,
  saving,
  save,
}: {
  project: ProjectInfo
  listing?: ProjectListing
  warning?: string
  busy: boolean
  saving: boolean
  save: (paths: string[]) => void
}) {
  const { small, compose, go, notice, data, open } = useApp()
  const [filter, setFilter] = useState('')
  const [selectedOnly, setSelectedOnly] = useState(false)
  const selected = project.selected
  const files = listing?.files ?? []
  const sizes = new Map(files.map((f) => [f.path, f.bytes]))
  const missing = selected.filter((path) => !sizes.has(path))
  const bytes = selected.reduce((n, path) => n + (sizes.get(path) ?? 0), 0)
  const paths = [...missing, ...files.map((f) => f.path)]
  const visible = paths.filter(
    (path) =>
      (!selectedOnly || selected.includes(path)) && path.toLowerCase().includes(filter.toLowerCase().trim()),
  )
  const provider = data.settings.model.provider
  const host = provider === 'codex' ? 'Codex' : provider === 'claude' ? 'Claude Code' : undefined
  const disabled = busy || saving || Boolean(warning)
  function update(paths: string[]) {
    if (!paths.length) setSelectedOnly(false)
    save(paths)
  }
  function chat() {
    if (small) go({ view: 'chat' })
    compose({ channel: project.channel, focus: true })
  }
  return (
    <>
      <div className="pj-tools">
        <div className="pj-folder">
          <FolderOpen size={22} weight="duotone" />
          <div>
            <strong className="truncate">{project.name}</strong>
            <span className="truncate selectable" title={project.path}>
              <bdi dir="ltr">{project.path}</bdi>
            </span>
          </div>
          <IconButton
            label="Copy folder path"
            icon={Copy}
            size={16}
            onClick={() => copyText(project.path, notice)}
          />
        </div>
        {Boolean(paths.length) && (
          <>
            <FilterBox placeholder="Search files" value={filter} onChange={setFilter} />
            <div className="pj-selection">
              <button
                className="text-btn"
                aria-pressed={selectedOnly}
                disabled={!selected.length}
                onClick={() => setSelectedOnly(!selectedOnly)}
                aria-label="Show selected files only"
              >
                {selectedOnly && <Check size={13} />}
                {selected.length} of {PROJECT_LIMITS.files} selected
              </button>
              <span>
                {units(bytes)} / {units(PROJECT_LIMITS.bytes)}
              </span>
              <span className="spacer" />
              {saving ? (
                <CircleNotch size={15} className="spinning" aria-label="Saving selection" />
              ) : (
                Boolean(selected.length) && (
                  <button
                    className="text-btn"
                    disabled={disabled}
                    onClick={() => update([])}
                    aria-label="Clear file selection"
                  >
                    Clear
                  </button>
                )
              )}
            </div>
          </>
        )}
      </div>
      <div className="pj-scroll" role="group" aria-label="Project files">
        {warning ? (
          <Empty title="Folder unavailable" icon={WarningCircle}>
            <p>{warning}</p>
            <button className="btn" onClick={() => open({ name: 'session' })}>
              New session
            </button>
          </Empty>
        ) : (
          <>
            {missing.length > 0 && (
              <p className="pj-warning">
                Some selected files are unavailable. Refresh or clear them before sending another message.
              </p>
            )}
            {listing?.truncated && (
              <p className="pj-note">
                Showing a partial list. Start a session in a smaller folder to see more files.
              </p>
            )}
            {visible.map((path) => {
              const checked = selected.includes(path)
              const size = sizes.get(path)
              const limit =
                !checked && (selected.length >= PROJECT_LIMITS.files || bytes + (size ?? 0) > PROJECT_LIMITS.bytes)
              const Icon = /\.(?:txt|md|rst|mdx)$/i.test(path) ? FileText : FileCode
              return (
                <label
                  className={cx('pj-file', checked && 'pj-selected')}
                  key={path}
                  title={limit ? 'This would exceed the project selection limit.' : path}
                >
                  <input
                    type="checkbox"
                    aria-label={'Include ' + path}
                    checked={checked}
                    disabled={disabled || limit}
                    onChange={() => update(checked ? selected.filter((p) => p !== path) : [...selected, path])}
                  />
                  <Icon size={17} />
                  <PathName path={path} />
                  <small>{size === undefined ? 'Unavailable' : units(size)}</small>
                </label>
              )
            })}
            {!visible.length &&
              (paths.length ? (
                <Empty title="No matching files">
                  <button
                    className="btn"
                    onClick={() => {
                      setFilter('')
                      setSelectedOnly(false)
                    }}
                  >
                    Show all files
                  </button>
                </Empty>
              ) : (
                <Empty
                  icon={FileCode}
                  title={project.scratch ? 'Your project is empty' : 'No supported files found'}
                >
                  <p>
                    {project.scratch
                      ? 'Ask OpenDawn to create a file. You’ll see the proposed changes here before anything is written.'
                      : 'Refresh after adding text or source files. Hidden, linked and generated files are excluded.'}
                  </p>
                  <button className="btn" onClick={chat}>
                    {small ? 'Back to chat' : 'Ask OpenDawn'}
                  </button>
                </Empty>
              ))}
          </>
        )}
      </div>
      {Boolean(paths.length) && (
        <footer className="pj-footer">
          {busy && <p role="status">File selection is paused while OpenDawn works.</p>}
          <p className={host ? 'pj-warning' : undefined}>
            {host
              ? host + ' receives selected files online with each new message.'
              : 'Each new message includes the selected files. Check them for private information before sending.'}
          </p>
          {small && (
            <button type="button" className="btn primary" onClick={chat} disabled={saving}>
              Back to chat
            </button>
          )}
        </footer>
      )}
    </>
  )
}

function Changes({ reviews }: { reviews: ProjectProposal[] }) {
  const { go, data } = useApp()
  return (
    <div className="pj-scroll">
      {reviews.length === 0 && (
        <Empty icon={GitDiff} title="No changes to review">
          <p>Ask OpenDawn to create or edit a file in this session. Review each change here before applying it.</p>
        </Empty>
      )}
      {reviews.map((review) => {
        const pending = review.state === 'pending'
        return (
          <button key={review.id} className="pj-review" onClick={() => go({ view: 'project', id: review.id })}>
            <GitDiff size={18} />
            <span>
              <strong>{review.summary}</strong>
              <small>
                <span className={pending ? 'pj-pending' : undefined}>{states[review.state]}</span> ·{' '}
                {countFiles(review.changes.length)} · {timeLabel(review.createdAt, data.settings.timezone)}
              </small>
            </span>
            <CaretRight size={15} />
          </button>
        )
      })}
    </div>
  )
}

function parseLines(patch: string) {
  try {
    const files = parsePatch(patch)
    const ranges = patch.match(/^@@ .+@@.*$/gm)
    if (files.length === 1 && ranges?.length === files[0].hunks.length)
      return files[0].hunks.flatMap((hunk, index) => {
        let old = hunk.oldStart,
          next = hunk.newStart
        const lines = [
          {
            old: '',
            next: '',
            kind: 'hunk',
            text: ranges[index],
          },
        ]
        for (const line of hunk.lines) {
          const kind = line.startsWith('+')
            ? 'add'
            : line.startsWith('-')
              ? 'remove'
              : line.startsWith(' ')
                ? 'same'
                : 'note'
          lines.push({
            old: kind === 'add' || kind === 'note' ? '' : String(old++),
            next: kind === 'remove' || kind === 'note' ? '' : String(next++),
            text: line,
            kind,
          })
        }
        return lines
      })
  } catch {
    /* Some older releases use a different patch header. Preserve the raw diff. */
  }
  return []
}

const FileDiff = memo(function FileDiff({ change }: { change: ProjectChange }) {
  const lines = useMemo(() => parseLines(change.patch), [change.patch])
  return (
    <pre className="pj-diff" tabIndex={0} aria-label={'Diff for ' + change.path} role="region">
      {!lines.length ? (
        change.patch
      ) : (
        <code>
          {lines.map((line, i) => (
            <span key={i} className={'pj-line pj-' + line.kind}>
              <span aria-hidden="true">{line.old}</span>
              <span aria-hidden="true">{line.next}</span>
              <span>
                {line.text}
                {'\n'}
              </span>
            </span>
          ))}
        </code>
      )}
    </pre>
  )
})

function Review({
  review,
  project,
  busy,
  saving,
  decide,
  back,
  selected,
  setSelected,
}: {
  review: ProjectProposal
  project: ProjectInfo
  busy: boolean
  saving: boolean
  decide: (id: string, paths: string[]) => Promise<void>
  back: () => void
  selected: string[]
  setSelected: (paths: string[]) => void
}) {
  const { go, small, confirm } = useApp()
  const pending = review.state === 'pending'
  const [collapsed, setCollapsed] = useState<string[]>([])
  const [wrap, setWrap] = useState(true)
  const blocked = review.changes.some(
    (c) => selected.includes(c.path) && c.operation === 'edit' && !project.selected.includes(c.path),
  )
  const skipped = review.changes.length - selected.length
  return (
    <>
      <div className="pj-review-nav">
        <button className="text-btn" onClick={back}>
          <ArrowLeft size={14} /> All changes
        </button>
        <span className="spacer" />
        <IconButton
          icon={TextAlignLeft}
          size={17}
          aria-pressed={wrap}
          label="Wrap diff lines"
          onClick={() => setWrap(!wrap)}
        />
      </div>
      <div className={cx('pj-scroll', wrap && 'pj-wrap')}>
        <div className="pj-summary">
          <strong>{review.summary}</strong>
          <p title={project.path}>
            {countFiles(review.changes.length)} · {states[review.state]} · {project.name}
          </p>
        </div>
        {review.changes.map((change) => {
          const { path, accepted } = change
          const visible = !collapsed.includes(path)
          const checked = selected.includes(path)
          const Status = accepted ? CheckCircle : XCircle
          return (
            <div key={path} className="pj-change">
              <div className="pj-change-title">
                {pending ? (
                  <input
                    type="checkbox"
                    aria-label={'Apply ' + path}
                    checked={checked}
                    disabled={saving}
                    onChange={() =>
                      setSelected(checked ? selected.filter((p) => p !== path) : [...selected, path])
                    }
                  />
                ) : (
                  <Status
                    size={17}
                    role="img"
                    className={accepted ? 'pj-added' : 'muted'}
                    aria-label={(accepted ? 'Applied ' : 'Rejected ') + path}
                  />
                )}
                <button
                  aria-expanded={visible}
                  aria-label={'Show diff for ' + path}
                  onClick={() =>
                    setCollapsed(visible ? [...collapsed, path] : collapsed.filter((p) => p !== path))
                  }
                >
                  <PathName path={path} />
                  {change.operation === 'add' && <small>New</small>}
                  <span className="pj-count">
                    <span className="pj-added">+{change.additions}</span>{' '}
                    <span className="pj-removed">−{change.deletions}</span>
                  </span>
                  {visible ? <CaretDown size={14} /> : <CaretRight size={14} />}
                </button>
              </div>
              {visible && <FileDiff change={change} />}
            </div>
          )
        })}
      </div>
      <footer className="pj-footer">
        {pending ? (
          <>
            <p role="status">
              {blocked
                ? 'Reselect the affected source files in Files or uncheck their changes.'
                : busy
                  ? 'Wait for the current message to finish before applying changes.'
                  : skipped
                    ? countFiles(skipped) + ' will be rejected when you apply the selection.'
                    : 'Applying writes these files to the project folder.'}
            </p>
            <div className="row">
              <button
                className="btn"
                disabled={saving}
                onClick={() =>
                  confirm(
                    'Reject all changes?',
                    'The files on disk will stay as they are. You can still view this review.',
                    'Reject all',
                    () => decide(review.id, []),
                  )
                }
              >
                Reject all
              </button>
              <span className="spacer" />
              <button
                className="btn primary"
                onClick={() => decide(review.id, selected)}
                disabled={saving || busy || blocked || !selected.length}
              >
                {saving && <CircleNotch className="spinning" size={15} />}Apply {countFiles(selected.length)}
              </button>
            </div>
          </>
        ) : (
          <>
            <p role="status">
              {review.state === 'rejected'
                ? 'No files were changed.'
                : countFiles(review.changes.filter((c) => c.accepted).length) +
                  ' written. Select new files in Files to include them in your next message.'}
            </p>
            {small && (
              <button className="btn" onClick={() => go({ view: 'chat' })}>
                Back to chat
              </button>
            )}
          </>
        )}
      </footer>
    </>
  )
}

export function ProjectPanel() {
  const { route, channel, go, data, small, mutate, notice, open } = useApp()
  const [state, setState] = useState<ProjectState>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [tab, setTab] = useState<'files' | 'changes'>('files')
  const [saving, setSaving] = useState(false)
  const [decisions, setDecisions] = useState<Record<string, string[]>>({})
  const controller = useRef<AbortController | null>(null)
  const endpoint = '/projects/' + encodeURIComponent(channel.id)
  const messages = data.messages.filter((m) => m.channel === channel.id)
  const busy = messages.some((m) => m.status === 'queued' || m.status === 'writing')
  const reviewKey = messages
    .map((m) => m.projectReview)
    .filter(Boolean)
    .join(',')
  const reload = useCallback(async () => {
    controller.current?.abort()
    const current = (controller.current = new AbortController())
    setLoading(true)
    setError('')
    try {
      const response = await request<ProjectState>(endpoint, undefined, 'GET', current.signal)
      if (!current.signal.aborted) setState(response)
    } catch (error) {
      if (!current.signal.aborted) setError(errorMessage(error))
    } finally {
      if (!current.signal.aborted) setLoading(false)
    }
  }, [endpoint])
  useEffect(() => {
    void reload()
    const refresh = () => void reload()
    window.addEventListener('focus', refresh)
    return () => {
      controller.current?.abort()
      window.removeEventListener('focus', refresh)
    }
  }, [reload, reviewKey])
  async function select(paths: string[]) {
    if (saving) return
    setSaving(true)
    setState((old) => (old?.project ? { ...old, project: { ...old.project, selected: paths } } : old))
    const project = await mutate<ProjectInfo>(endpoint, { paths }, 'PUT')
    if (project) setState((old) => old && { ...old, project })
    else await reload()
    setSaving(false)
  }
  async function decide(proposal: string, paths: string[]) {
    if (saving) return
    setSaving(true)
    const result = await mutate<ProjectProposal>(endpoint + '/decide', { proposal, paths })
    if (result) {
      setState(
        (old) =>
          old && { ...old, reviews: old.reviews.map((review) => (review.id === proposal ? result : review)) },
      )
      notice(paths.length ? countFiles(paths.length) + ' applied' : 'Changes rejected')
    }
    await reload()
    setSaving(false)
  }
  const project = state?.project
  const reviews = state?.reviews ?? []
  const pending = reviews.filter((r) => r.state === 'pending').length
  const review = route.id ? reviews.find((r) => r.id === route.id) : undefined
  function switchTab(next: 'files' | 'changes') {
    setTab(next)
    if (route.id) go({ view: 'project' }, true)
  }
  const close = () => go({ view: 'chat' })
  return (
    <section className="panel project-panel" aria-label="Coding project">
      <header className="panel-head">
        {small && <IconButton icon={ArrowLeft} label="Back to session chat" onClick={close} />}
        <SessionPicker />
        <span className="spacer" />
        <IconButton
          icon={loading ? CircleNotch : ArrowClockwise}
          label="Refresh project"
          disabled={saving || loading}
          className={loading ? 'spinning' : undefined}
          onClick={reload}
        />
        {!small && <IconButton icon={X} label="Close project" onClick={close} />}
      </header>
      {error ? (
        <Empty title="Couldn’t refresh the project" icon={WarningCircle}>
          <p role="alert">{error}</p>
          <button className="btn" onClick={reload}>
            Try again
          </button>
        </Empty>
      ) : !state ? (
        <p role="status" className="pj-note">
          Loading project…
        </p>
      ) : !project ? (
        <Empty title="No project connected" icon={FolderOpen}>
          <button className="btn" onClick={() => open({ name: 'session' })}>
            <Plus />
            New session
          </button>
        </Empty>
      ) : (
        <>
          <div className="pj-tabs">
            <Segments
              label="Project view"
              value={route.id ? 'changes' : tab}
              choices={[
                { value: 'files', label: 'Files' },
                { value: 'changes', label: pending ? 'Changes (' + pending + ')' : 'Changes' },
              ]}
              onChange={switchTab}
            />
          </div>
          {route.id ? (
            review ? (
              <Review
                key={review.id}
                review={review}
                project={project}
                selected={decisions[review.id] ?? review.changes.map((c) => c.path)}
                setSelected={(paths) => setDecisions((old) => ({ ...old, [review.id]: paths }))}
                decide={decide}
                busy={busy}
                saving={saving}
                back={() => switchTab('changes')}
              />
            ) : (
              <Empty title={loading ? 'Loading changes…' : 'Review unavailable'}>
                <button className="btn" onClick={() => switchTab('changes')}>
                  All changes
                </button>
              </Empty>
            )
          ) : tab === 'changes' ? (
            <Changes reviews={reviews} />
          ) : (
            <Files
              project={project}
              listing={state.listing}
              warning={state.warning}
              busy={busy}
              saving={saving}
              save={select}
            />
          )}
        </>
      )}
    </section>
  )
}
