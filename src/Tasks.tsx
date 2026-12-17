import { SidebarToggle } from './controls.tsx'
import { Preparation } from './Preparation.tsx'
import { useState, type ReactNode } from 'react'
import {
  Archive,
  ArrowBendDownLeft,
  ArrowCounterClockwise,
  ArrowRight,
  Bell,
  CalendarBlank,
  CaretDown,
  CaretLeft,
  CaretRight,
  Check,
  CheckCircle,
  Clock,
  ClockCounterClockwise,
  DotsThree,
  Folder,
  FunnelSimple,
  Hash,
  Lightbulb,
  ListChecks,
  ListDashes,
  MagnifyingGlass,
  PencilSimple,
  Play,
  Plus,
  Square,
  Star,
  SunHorizon,
  Trash,
  X,
} from '@phosphor-icons/react'
import {
  type Task,
  type Message,
  type Routine,
  taskLabels,
  taskDeadline,
  isRunning,
  mainId,
  scheduleText,
  artifactLabels,
} from '../shared/app.ts'
import { useApp, useLocal } from './workspace.tsx'
import {
  cx,
  ChannelMark,
  TaskMark,
  FileMark,
  IconButton,
  Item,
  Line,
  Menu,
  Submit,
  elapsed,
  FilterBox,
  Empty,
  Switch,
  timeLabel,
  useAutoSize,
} from './ui.tsx'
import { SourcesRow, Transcript } from './Chat.tsx'
import { WatchesPanel } from './watches/WatchesPanel.tsx'
import { isActiveGoal } from '../shared/goals.ts'
import { Composer } from './Composer.tsx'
import { AccountMenu } from './Navigation.tsx'
import './tasks.css'

function useTaskActions(task: Task) {
  const { data, mutate, route, go, notice, confirm } = useApp()
  const path = '/tasks/' + task.id
  const busy = isRunning(task.status)
  const output = data.messages.find((m) => m.task === task.id && isRunning(m.status))
  const patch = (updates: Partial<Task>) => mutate<Task>(path, updates, 'PATCH')
  const show = () => go({ view: 'task', id: task.id, channel: task.channel })
  const start = async () => {
    if (task.goal) return show()
    const updated = await mutate<Task>(path + '/start')
    if (updated && route.id !== task.id) show()
  }
  const stop = () => output && mutate('/messages/' + output.id + '/stop')
  const close = async (status: 'done' | 'archived') => {
    const work = async () => {
      if (await patch({ status })) {
        if (route.id === task.id) go({ view: 'tasks' }, true)
        notice(
          status === 'done' ? 'Task resolved' : 'Task archived',
          'Reopen',
          () => void patch({ status: 'review' }),
        )
      }
    }
    if (data.approvals.some((a) => a.task === task.id && (a.state === 'pending' || a.state === 'later')))
      confirm(
        'Decline the pending action?',
        'Closing this task also declines any actions waiting for your approval.',
        status === 'done' ? 'Resolve task' : 'Archive',
        work,
      )
    else await work()
  }
  const remove = () =>
    confirm(
      'Delete task?',
      'This deletes the task, its messages and pending requests. Files in Make stay available.',
      'Delete',
      async () => {
        if ((await mutate(path, {}, 'DELETE')) && route.id === task.id) go({ view: 'tasks' }, true)
      },
    )
  return { start, stop, patch, show, remove, close, busy }
}

function TaskMenu({ task }: { task: Task }) {
  const { open } = useApp()
  const { start, stop, patch, busy, close, remove } = useTaskActions(task)
  const closed = ['done', 'archived'].includes(task.status)
  return (
    <Menu
      align="end"
      trigger={
        <button className="icon-btn task-options" aria-label={'Options for ' + task.title}>
          <DotsThree size={18} weight="bold" />
        </button>
      }
    >
      {busy ? (
        <Item icon={Square} onClick={stop}>
          {task.goal ? 'Pause goal' : 'Stop task'}
        </Item>
      ) : (
        <>
          {!closed && (
            <Item icon={Check} onClick={() => close('done')}>
              Mark as resolved
            </Item>
          )}
          {closed && (
            <Item icon={ArrowCounterClockwise} onClick={() => patch({ status: 'review' })}>
              Reopen
            </Item>
          )}
          {!task.goal && !['input', 'review'].includes(task.status) && (
            <Item icon={Play} onClick={start}>
              {closed ? 'Run again' : 'Start task'}
            </Item>
          )}
          {!task.goal && !['later', 'input'].includes(task.status) && (
            <Item icon={Clock} onClick={() => patch({ status: 'later' })}>
              Save for later
            </Item>
          )}
        </>
      )}
      <Item icon={Star} onClick={() => patch({ priority: !task.priority })}>
        {task.priority ? 'Remove from Important' : 'Mark as important'}
      </Item>
      <Line />
      <Item icon={PencilSimple} onClick={() => open({ name: 'rename', type: 'tasks', id: task.id })}>
        Rename
      </Item>
      <Item icon={Hash} disabled={busy || !!task.goal} onClick={() => open({ name: 'move', id: task.id })}>
        Move to channel
      </Item>
      {task.routine && (
        <Item icon={CalendarBlank} onClick={() => open({ name: 'routine', id: task.routine })}>
          View schedule
        </Item>
      )}
      <Line />
      {task.status !== 'archived' && (
        <Item icon={Archive} disabled={busy} onClick={() => close('archived')}>
          Archive
        </Item>
      )}
      <Item icon={Trash} danger disabled={busy} onClick={remove}>
        Delete
      </Item>
    </Menu>
  )
}
function TaskRow({ task }: { task: Task }) {
  const { data, go } = useApp()
  const { start, show } = useTaskActions(task)
  const file = data.artifacts.find((f) => f.id === task.artifact)
  const channel = data.channels.find((c) => c.id === task.channel && c.id !== mainId)
  const proposed = task.status === 'suggested'
  const ready = !task.goal && ['suggested', 'later', 'failed', 'stopped'].includes(task.status)
  const status = !proposed && task.status !== 'later'
  return (
    <div className={cx('task-row', 'status-' + task.status, ready && 'can-start', file && 'with-file')}>
      <div className="task-core">
        <button className="task-body" onClick={show}>
          <TaskMark status={task.status} size={19} ring />
          <span className="task-copy">
            <span className="row">
              <strong className="truncate">{task.title}</strong>
              {task.priority && <Star size={12} weight="fill" className="prio" />}
            </span>
            <span className="task-excerpt truncate">
              {task.due && !['done', 'archived'].includes(task.status) && (
                <span className="task-deadline">Due {taskDeadline(task.due, data.settings.timezone)} · </span>
              )}
              {status && (
                <>
                  <span className="status-word">{taskLabels[task.status]}</span>
                  {task.summary && ' · '}
                </>
              )}
              {task.summary || task.prompt}
            </span>
            {channel && (
              <span className="task-channel">
                <ChannelMark channel={channel} size={12} />
                {channel.title}
              </span>
            )}
          </span>
        </button>
        <div className="task-aside">
          {ready ? (
            <Submit onClick={start} className="btn small">
              {['stopped', 'failed'].includes(task.status) ? 'Retry' : 'Start'}
            </Submit>
          ) : (
            <time>{elapsed(task.updatedAt)}</time>
          )}
          <TaskMenu task={task} />
        </div>
      </div>
      {file && (
        <div className="task-file">
          <button
            className={cx('task-mini', file.kind)}
            onClick={() => go({ view: 'file', id: file.id, channel: file.channel })}
          >
            <strong>{file.title}</strong>
            <span>{file.preview.slice(0, 130)}</span>
            <small>
              <FileMark kind={file.kind} size={13} />
              {artifactLabels[file.kind]}
            </small>
          </button>
        </div>
      )}
    </div>
  )
}
function TaskGroup({
  title,
  count,
  children,
  collapsed = false,
}: {
  title: string
  count: number
  children: ReactNode
  collapsed?: boolean
}) {
  const [closed, setClosed] = useLocal('tasks.collapsed.' + title, collapsed)
  if (!count) return null
  return (
    <section className="task-group">
      <button className="tg-head" aria-expanded={!closed} onClick={() => setClosed(!closed)}>
        {title}
        <span>·&nbsp; {count}</span>
        {closed ? <CaretRight /> : <CaretDown />}
      </button>
      {!closed && children}
    </section>
  )
}
function TaskEntry() {
  const { mutate, go, channel, open, notice, small } = useApp()
  const [value, setValue] = useState('')
  const [later, setLater] = useState(false)
  const [working, setWorking] = useState(false)
  const input = useAutoSize(value, 134)
  const start = async () => {
    if (!value.trim() || working) return
    setWorking(true)
    const result = await mutate<Task>('/tasks', { channel: channel.id, prompt: value.trim(), later })
    setWorking(false)
    if (result) {
      setValue('')
      setLater(false)
      if (later) notice('Saved to Up next')
      else go({ view: 'task', id: result.id, channel: result.channel })
    }
  }
  return (
    <div className="task-entry">
      <Menu
        trigger={
          <button className="icon-btn" aria-label="Task options">
            {later ? <Clock size={16} /> : <Plus size={18} />}
          </button>
        }
      >
        <Item
          selected={!later}
          icon={Play}
          onClick={() => {
            setLater(false)
            input.current?.focus()
          }}
        >
          Start immediately
        </Item>
        <Item
          selected={later}
          icon={Clock}
          onClick={() => {
            setLater(true)
            input.current?.focus()
          }}
        >
          Save for later
        </Item>
        <Line />
        <Item icon={CalendarBlank} onClick={() => open({ name: 'routine' })}>
          Schedule a task
        </Item>
        <Item icon={Folder} onClick={() => open({ name: 'sources' })}>
          Add from connected apps
        </Item>
      </Menu>
      <textarea
        id="task-entry"
        aria-label="Add a task"
        rows={1}
        ref={input}
        placeholder={
          later ? 'Save a task for later' : small ? 'Add a task' : 'Add a task and OpenDawn starts on it'
        }
        maxLength={20000}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void start()
          }
        }}
      />
      <IconButton
        label={later ? 'Save task' : 'Start task'}
        icon={ArrowBendDownLeft}
        size={16}
        disabled={!value.trim() || working}
        className={value.trim() ? 'ready' : ''}
        onClick={start}
      />
    </div>
  )
}
export function useRoutineActions(item: Routine) {
  const { mutate, confirm, notice, go, open } = useApp()
  const path = '/routines/' + item.id
  const patch = (fields: Partial<Routine> & { restore?: boolean }) => mutate<Routine>(path, fields, 'PATCH')
  const edit = (history = false) => open({ name: 'routine', id: item.id, history })
  const restore = async () => {
    if (await patch({ restore: true })) notice('Schedule restored')
  }
  const run = async () => {
    const m = await mutate<Message>(path + '/run')
    if (m) {
      if (m.task) go({ view: 'task', channel: m.channel, id: m.task })
      else go({ view: 'chat', channel: m.channel, anchor: m.id })
    }
  }
  const remove = () =>
    confirm(
      'Delete schedule?',
      'You can restore “' +
        item.title +
        '” from Scheduled for the next 14 days. Previous runs will stay in your history.',
      'Delete',
      async () => {
        if (await mutate(path, {}, 'DELETE')) notice('Schedule deleted', 'Undo', restore)
      },
    )
  return { patch, restore, run, remove, edit }
}
function RoutineRow({ item }: { item: Routine }) {
  const { patch, restore, run, remove, edit } = useRoutineActions(item)
  const { data } = useApp()
  const Mark =
    item.kind === 'checkin'
      ? Clock
      : item.kind === 'brief'
        ? SunHorizon
        : item.kind === 'reminder'
          ? Bell
          : CalendarBlank
  const finished = !item.enabled && item.schedule.type === 'once' && item.schedule.at <= Date.now()
  const latest = data.messages.findLast(
    (m) => m.routine === item.id && m.role === 'assistant' && m.status === 'done',
  )
  const zone = data.settings.timezone
  return (
    <div className="routine-entry">
      <button className="task-body" onClick={() => edit()}>
        <Mark size={18} />
        <span className="task-copy">
          <strong className="truncate">{item.title}</strong>
          <span className="task-excerpt">{scheduleText(item.schedule, zone)}</span>
          {latest?.sourceWarning && <span className="task-excerpt">{latest.sourceWarning}</span>}
          {item.enabled && item.next && <span className="task-next">Next · {timeLabel(item.next, zone)}</span>}
        </span>
      </button>
      {item.deletedAt ? (
        <Submit className="btn small" onClick={restore}>
          Restore
        </Submit>
      ) : (
        <>
          {!finished && (
            <Switch value={item.enabled} label={item.title} onChange={(enabled) => patch({ enabled })} />
          )}
          <Menu
            align="end"
            trigger={
              <button className="icon-btn" aria-label={'Schedule options for ' + item.title}>
                <DotsThree weight="bold" size={17} />
              </button>
            }
          >
            <Item icon={Play} onClick={run}>
              Run now
            </Item>
            <Item icon={PencilSimple} onClick={() => edit()}>
              Edit schedule
            </Item>
            <Item icon={ClockCounterClockwise} onClick={() => edit(true)}>
              View history
            </Item>
            <Line />
            <Item icon={Trash} danger onClick={remove}>
              Delete
            </Item>
          </Menu>
        </>
      )}
    </div>
  )
}
function Scheduled({ query, current }: { query: string; current: boolean }) {
  const { data, channel, open, mutate } = useApp()
  const list = data.routines.filter(
    (r) => (!current || r.channel === channel.id) && matches(query, r.title, r.prompt),
  )
  const groups: Record<string, Routine[]> = { Scheduled: [], Paused: [], Completed: [], 'Recently deleted': [] }
  for (const item of list) {
    const key = item.deletedAt
      ? 'Recently deleted'
      : item.enabled
        ? 'Scheduled'
        : item.schedule.type === 'once' && item.schedule.at <= Date.now()
          ? 'Completed'
          : 'Paused'
    groups[key].push(item)
  }
  const background = data.settings.background
  return (
    <>
      <button className="new-routine" onClick={() => open({ name: 'routine' })}>
        <Plus size={17} />
        Schedule a task
      </button>
      {!background && (
        <div className="schedule-pause">
          <span>All schedules are paused.</span>
          <button className="btn small" onClick={() => mutate('/settings', { background: true }, 'PATCH')}>
            Resume
          </button>
        </div>
      )}
      {Object.entries(groups).map(([title, items]) => (
        <TaskGroup key={title} title={title} count={items.length} collapsed={title === 'Completed'}>
          {items
            .sort((a, b) => (a.next || Infinity) - (b.next || Infinity))
            .map((item) => (
              <RoutineRow item={item} key={item.id} />
            ))}
        </TaskGroup>
      ))}
      {!list.length && (
        <Empty title={query ? 'No matching schedules' : 'Nothing scheduled'} icon={CalendarBlank}>
          {!query && <p>Set a reminder or ask for a regular update.</p>}
        </Empty>
      )}
      <footer className="schedule-note">
        Times are in{' '}
        <button className="inline-link" onClick={() => open({ name: 'settings', section: 'General' })}>
          {data.settings.timezone}
        </button>
        . Scheduled tasks run while OpenDawn is running.
      </footer>
    </>
  )
}
const matches = (query: string, ...args: string[]) =>
  !query || args.some((s) => s.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
function groupOf(t: Task) {
  if (t.status === 'done') return 'Resolved'
  if (t.status === 'archived') return 'Archived'
  if (t.priority || t.status === 'input' || t.status === 'review' || t.status === 'failed') return 'Important'
  if (t.status === 'suggested') return 'Suggested'
  if (t.status === 'later') return 'Up next'
  if (t.status === 'stopped') return 'Stopped'
  return 'In progress'
}
export function Tasks() {
  const { data, go, channel, open, small, tasksTab: tab, setTasksTab: setTab, setSidebar } = useApp()
  const [search, showSearch] = useState(false)
  const [filter, setFilter] = useState('')
  const [view, setView] = useState<'all' | 'channel' | 'open' | 'archived'>('all')
  const [oldest, setOldest] = useState(false)
  const scoped = view === 'channel'
  const rows = data.tasks.filter(
    (t) =>
      matches(filter, t.title, t.prompt, t.summary) &&
      (!scoped || t.channel === channel.id) &&
      (view === 'archived' ? t.status === 'archived' : t.status !== 'archived') &&
      (view !== 'open' || t.status !== 'done') &&
      (tab !== 'Suggested' || t.status === 'suggested'),
  )
  const groups: Record<string, Task[]> =
    tab === 'Suggested'
      ? { Suggested: [] }
      : view === 'archived'
        ? { Archived: [] }
        : { Important: [], 'In progress': [], 'Up next': [], Suggested: [], Stopped: [], Resolved: [] }
  for (const t of rows) groups[tab === 'Suggested' ? 'Suggested' : groupOf(t)]?.push(t)
  const unread = data.approvals.some((a) => a.state === 'pending') || data.tasks.some((t) => t.status === 'input')
  return (
    <section className="panel tasks-panel" aria-label="Tasks">
      <header className="tasks-head">
        {small ? (
          <IconButton
            label="Open sidebar"
            icon={ListDashes}
            className="round-btn"
            size={22}
            onClick={() => setSidebar(true)}
          />
        ) : (
          <IconButton
            className={unread ? 'has-dot' : ''}
            label="Hide tasks"
            icon={SidebarToggle}
            size={18}
            onClick={() => go({ view: 'chat' })}
          />
        )}
        <strong>Tasks</strong>
        <span className="spacer" />
        {small && <AccountMenu mobile />}
      </header>
      <div className="tasks-tools">
        {search ? (
          <FilterBox
            focus
            value={filter}
            onChange={setFilter}
            placeholder="Search tasks"
            clear={() => {
              setFilter('')
              showSearch(false)
            }}
          />
        ) : (
          <>
            <div className="tabs">
              {(['All', 'Suggested', 'Scheduled'] as const).map((t) => (
                <button
                  onClick={() => {
                    setTab(t)
                    if (view === 'archived') setView('all')
                  }}
                  aria-pressed={t === tab}
                  className={cx(t === tab && 'active')}
                  key={t}
                >
                  {t}
                </button>
              ))}
            </div>
            <span className="spacer" />
            <Menu
              align="end"
              trigger={
                <button
                  className={cx('icon-btn', (view !== 'all' || oldest) && 'has-dot')}
                  aria-label="Filter tasks"
                >
                  <FunnelSimple size={17} />
                </button>
              }
            >
              <Item selected={view === 'all'} onClick={() => setView('all')}>
                All channels
              </Item>
              <Item selected={scoped} onClick={() => setView('channel')}>
                {channel.title} only
              </Item>
              {tab === 'All' && (
                <>
                  <Item selected={view === 'open'} onClick={() => setView('open')}>
                    Unresolved only
                  </Item>
                  <Item icon={Archive} selected={view === 'archived'} onClick={() => setView('archived')}>
                    Archived
                  </Item>
                </>
              )}
              {tab !== 'Scheduled' && (
                <>
                  <Line />
                  <Item selected={!oldest} onClick={() => setOldest(false)}>
                    Newest first
                  </Item>
                  <Item selected={oldest} onClick={() => setOldest(true)}>
                    Oldest first
                  </Item>
                </>
              )}
            </Menu>
            <IconButton icon={MagnifyingGlass} label="Search tasks" size={18} onClick={() => showSearch(true)} />
          </>
        )}
      </div>
      {tab !== 'Scheduled' && !search && view !== 'archived' && <TaskEntry />}
      {view !== 'all' && (
        <button className="nav-filter" onClick={() => setView('all')}>
          {view === 'channel' ? channel.title + ' only' : view === 'archived' ? 'Archived' : 'Unresolved'}{' '}
          <X size={12} />
        </button>
      )}
      <div className="task-list" key={tab}>
        {tab === 'Scheduled' ? (
          <>
            <WatchesPanel query={filter} current={scoped} unresolved={view === 'open'} />
            <Scheduled query={filter} current={scoped} />
          </>
        ) : (
          <>
            {tab === 'Suggested' && !filter && <Preparation />}
            {Object.entries(groups).map(([title, items]) => (
              <TaskGroup
                key={title}
                title={title}
                count={items.length}
                collapsed={title === 'Resolved' && !filter}
              >
                {items
                  .sort((a, b) =>
                    title === 'Suggested'
                      ? a.createdAt - b.createdAt
                      : (oldest ? 1 : -1) * (a.updatedAt - b.updatedAt),
                  )
                  .map((item) => (
                    <TaskRow task={item} key={item.id} />
                  ))}
              </TaskGroup>
            ))}
            {!rows.length && (
              <Empty
                icon={tab === 'Suggested' ? Lightbulb : ListChecks}
                title={
                  filter
                    ? 'No matching tasks'
                    : tab === 'Suggested'
                      ? 'No suggestions right now'
                      : view === 'archived'
                        ? 'No archived tasks'
                        : 'No tasks here yet'
                }
              >
                {!filter && tab === 'Suggested' && (
                  <>
                    <p>OpenDawn can suggest tasks from your connected apps and local inbox.</p>
                    <button className="btn" onClick={() => open({ name: 'plugins' })}>
                      View plugins
                    </button>
                  </>
                )}
                {!filter && tab === 'All' && view !== 'archived' && (
                  <p>Tell me what to work on in the field above.</p>
                )}
              </Empty>
            )}
          </>
        )}
      </div>
    </section>
  )
}
function WorkStatus({ task }: { task: Task }) {
  const { data, open } = useApp()
  const plan = task.coordination
  const finding = task.finding
  if (!plan || !finding) return null
  const pending = data.approvals.filter(
    (a) => a.task === task.id && ['pending', 'later', 'running'].includes(a.state),
  )
  const updated = pending.find((a) => a.evidenceChange)?.evidenceChange
  const at = Math.max(plan.checkedAt, ...pending.map((a) => a.evidenceChange?.at || a.reviewedEvidence?.at || 0))
  const notes = {
    decision: 'Your decision is needed',
    clarify: 'Check the missing details',
    confirm: 'Waiting for confirmation',
    arrange: 'A call needs arranging',
    reply: 'Review your reply',
    settled: 'Check whether this is settled',
  }
  const actions = { confirm: 'Confirmation', arrange: 'Call', clarify: 'Clarification', update: 'Progress update' }
  const state = updated
    ? 'Check the new mail'
    : pending.some((a) => a.reviewedEvidence)
      ? 'Review the updated drafts'
      : notes[plan.next]
  return (
    <details className="coordination">
      <summary>
        {state}
        {pending.length > 0 && (
          <span>
            {' '}
            · {pending.length} {pending.length === 1 ? 'draft' : 'drafts'}
          </span>
        )}
      </summary>
      <small>
        Checked {timeLabel(at, data.settings.timezone)}
        {task.due && ' · Due ' + taskDeadline(task.due, data.settings.timezone)}
      </small>
      {updated && <SourcesRow items={updated.sources} />}
      {plan.related.map((part) => {
        const source = finding.sources.find((row) => row.id === part.sourceId)
        return (
          source && (
            <div key={part.sourceId}>
              <button className="inline-link" onClick={() => open({ name: 'source', id: part.sourceId })}>
                {part.needs ? actions[part.needs] : 'Context'} · {source.from || source.title}
              </button>
              <p className="selectable">“{part.quote}”</p>
            </div>
          )
        )
      })}
    </details>
  )
}
function Detail({ task }: { task: Task }) {
  const { data, go, small, open } = useApp()
  const { start, close, busy, patch } = useTaskActions(task)
  const [expanded, expand] = useState(false)
  const related = task.objective
    ? data.tasks.filter((t) => t.objective === task.objective && t.channel === task.channel)
    : []
  const messages = data.messages.filter((m) => m.task === task.id && !m.suggestion)
  const closed = ['done', 'archived'].includes(task.status)
  const plan = messages.find((m) => m.id === task.goal)?.goal
  const activeGoal = plan && isActiveGoal(plan.phase)
  const proposed = task.status === 'suggested' || (task.status === 'later' && !messages.length)
  const back = () => go({ view: 'tasks' })
  return (
    <section className="panel task-detail" aria-label="Task details">
      <header className="panel-head">
        <IconButton icon={CaretLeft} label="Back to tasks" size={17} onClick={back} />
        <strong className="truncate" title={task.title}>
          {task.title}
        </strong>
        <span className="spacer" />
        {closed ? (
          <IconButton
            key="reopen"
            icon={ArrowCounterClockwise}
            label="Reopen"
            onClick={() => patch({ status: 'review' })}
          />
        ) : (
          !proposed && (
            <IconButton
              key="resolve"
              icon={CheckCircle}
              label="Mark as resolved"
              disabled={busy}
              onClick={() => close('done')}
            />
          )
        )}
        <TaskMenu task={task} />
        {!small && <IconButton icon={X} label="Close task" onClick={() => go({ view: 'chat' })} />}
      </header>
      {proposed ? (
        <div className="task-proposal">
          <TaskMark status={task.status} size={26} />
          <h2>{task.title}</h2>
          {task.due && (
            <span className="task-deadline">
              <Clock size={15} /> Due {taskDeadline(task.due, data.settings.timezone)}
            </span>
          )}
          <p className="selectable">{task.summary}</p>
          {task.userNote && <p className="selectable">{task.userNote}</p>}
          {task.finding?.needsCheck && (
            <div role="status">
              <p>New mail may change this request. Check the conversation before starting.</p>
              {!task.finding.sources.some((s) => s.id === task.finding?.needsCheck?.source.id) && (
                <SourcesRow items={[task.finding.needsCheck.source]} />
              )}
            </div>
          )}
          {task.finding && <SourcesRow items={task.finding.sources} />}
          {task.prompt !== task.summary && <div className="proposal-prompt selectable">{task.prompt}</div>}
          {task.sourceId && !task.finding && (
            <button className="text-btn" onClick={() => open({ name: 'source', id: task.sourceId! })}>
              View source <ArrowRight />
            </button>
          )}
          <div className="row">
            <Submit onClick={start}>Start task</Submit>
            {task.status === 'suggested' && (
              <button className="btn" onClick={() => patch({ status: 'later' })}>
                Save for later
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          {related.length > 1 && (
            <div className="task-family">
              <Menu
                label="Related tasks"
                trigger={
                  <button className="text-btn" aria-label="Switch related task">
                    <ListChecks size={15} />
                    Task {related.findIndex((t) => t.id === task.id) + 1} of {related.length}
                    <CaretDown size={12} />
                  </button>
                }
              >
                {related.map((t, i) => (
                  <Item
                    key={t.id}
                    selected={t.id === task.id}
                    onClick={() => go({ view: 'task', channel: t.channel, id: t.id })}
                  >
                    {i + 1}. {t.title}
                  </Item>
                ))}
              </Menu>
            </div>
          )}
          <div className="task-progress">
            {!busy && !closed && <WorkStatus task={task} />}
            <button className="progress-toggle" aria-expanded={expanded} onClick={() => expand(!expanded)}>
              <TaskMark status={task.status} />
              <span className="truncate">{busy ? task.summary : taskLabels[task.status]}</span>
              <span className="spacer" />
              <small>
                {task.steps.length} {task.steps.length === 1 ? 'step' : 'steps'}
              </small>
              {expanded ? <CaretDown size={13} /> : <CaretRight size={13} />}
            </button>
            {expanded && (
              <div className="step-log selectable">
                <p>{task.prompt}</p>
                {task.userNote && <p>{task.userNote}</p>}
                {task.due && <p>Due {taskDeadline(task.due, data.settings.timezone)}</p>}
                {task.finding && <SourcesRow items={task.finding.sources} />}
                {task.steps.map((s, i) => (
                  <div key={s.at + '-' + i}>
                    <time>
                      {new Date(s.at).toLocaleTimeString('en-US', {
                        timeZone: data.settings.timezone,
                        hour: 'numeric',
                        minute: '2-digit',
                      })}
                    </time>
                    <span>{s.text}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
          <Transcript messages={messages} task={task} />
          {!activeGoal && <Composer key={task.id} task={task} compact />}
        </>
      )}
    </section>
  )
}
export function TaskDetail() {
  const { data, route, go } = useApp()
  const task = data.tasks.find((t) => t.id === route.id)
  if (!task)
    return (
      <Empty title="This task is no longer here">
        <button className="btn" onClick={() => go({ view: 'tasks' })}>
          Back to tasks
        </button>
      </Empty>
    )
  return <Detail task={task} />
}
