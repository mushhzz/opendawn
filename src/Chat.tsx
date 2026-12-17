import { GoalCardView } from './goals/GoalCard.tsx'
import { Preparation } from './Preparation.tsx'
import { FollowMenu, FollowNote, CheckBacks, WatchReceipt } from './CheckBacks.tsx'
import { matchingRule } from '../shared/rules.ts'
import { SidebarToggle, TasksMark, PhoneMenu } from './controls.tsx'
import { useEffect, useState, useLayoutEffect, useRef, useMemo, Fragment } from 'react'
import { lazy, Suspense, memo } from 'react'
import {
  ArrowDown,
  ArrowBendUpLeft,
  ArrowsClockwise,
  ArrowClockwise,
  BookmarkSimple,
  Brain,
  CalendarBlank,
  CaretDown,
  CaretRight,
  Check,
  Clock,
  Code,
  Copy,
  DownloadSimple,
  DotsThree,
  Envelope,
  ChatCircle,
  GithubLogo,
  Buildings,
  File,
  FileText,
  FolderOpen,
  GearSix,
  GlobeSimple,
  Heart,
  Lightbulb,
  ListChecks,
  ListPlus,
  MagnifyingGlass,
  PencilSimple,
  Quotes,
  Receipt,
  Smiley,
  Square,
  SquaresFour,
  ThumbsDown,
  ThumbsUp,
  Trash,
  WarningCircle,
  X,
} from '@phosphor-icons/react'
import {
  type Approval,
  type Message,
  type Workspace,
  type Task,
  type Artifact,
  type Citation,
  artifactLabels,
  hasStartSource,
  taskDeadline,
  taskLabels,
  isRunning,
  mainId,
  scheduleText,
} from '../shared/app.ts'
import { useApp, useSmall } from './workspace.tsx'
import { isRemote } from '../shared/goals.ts'
import { EvidenceReview } from './plugins/EvidenceReview.tsx'
import { ToolResults } from './plugins/Tools.tsx'
import {
  cx,
  ChannelMark,
  TaskMark,
  OpenDawnMark,
  FileMark,
  IconButton,
  Item,
  Line,
  Menu,
  Submit,
  Popover,
  timeLabel,
  copyText,
  Empty,
} from './ui.tsx'
import { Attachments, Composer } from './Composer.tsx'
import { VoicePlayback } from './VoicePlayback.tsx'
import { AccountMenu } from './Navigation.tsx'
import { downloadDraft } from './plugins/mailDraft.ts'
import { nativeApple } from './plugins/apple.ts'
import { applePrivacyPath } from '../shared/connectors.ts'
import { BrowserCard, Sources as SearchSources } from './browser/BrowserCard.tsx'

const Handoff = lazy(() => import('./projects/Handoff.tsx').then((m) => ({ default: m.ProjectHandoff })))
const Markdown = lazy(() => import('./Markdown.tsx'))
export const RichText = memo(function RichText({
  text,
  interactive = true,
  sources,
  webSources,
}: {
  text: string
  interactive?: boolean
  sources?: Citation[]
  webSources?: Message['webSources']
}) {
  const plain = (
    <div className="rich">
      {text.split(/\n\n+/).map((p, i) => (
        <p key={i}>{p}</p>
      ))}
    </div>
  )
  if (!/[#_*\x60~\[|<>@&\\]|https?:|www\.|^ *(?:[+-]|[0-9]+[.)]) /im.test(text)) return plain
  return (
    <Suspense
      fallback={
        <span className="muted" role="status" aria-label="Formatting reply">
          •••
        </span>
      }
    >
      <Markdown {...{ text, interactive, sources, webSources }} />
    </Suspense>
  )
})
export function FileTile({ item }: { item: Artifact }) {
  const { go } = useApp()
  return (
    <button
      className="message-card file-tile"
      onClick={() => go({ view: 'file', channel: item.channel, id: item.id })}
    >
      <span className={cx('file-icon', item.kind)}>
        <FileMark kind={item.kind} size={23} />
      </span>
      <span className="card-copy">
        <strong>{item.title}</strong>
        <small>
          {artifactLabels[item.kind]} · Version {item.version}
        </small>
      </span>
      <CaretRight size={14} className="muted" />
    </button>
  )
}
export function SuggestionCard({ task }: { task: Task }) {
  const { data, go, mutate, notice, setTasksTab } = useApp()
  const count = data.tasks.filter((t) => t.status === 'suggested').length
  async function hide() {
    const r = await mutate('/messages/' + data.messages.find((m) => m.suggestion === task.id)?.id, {}, 'DELETE')
    if (r)
      notice('Suggestion hidden. It’s still in Tasks.', 'View', () => {
        setTasksTab('Suggested')
        go({ view: 'tasks' })
      })
  }
  const start = async () => {
    const result = await mutate<Task>('/tasks/' + task.id + '/start')
    if (result && result.status !== 'done') go({ view: 'task', channel: task.channel, id: task.id })
  }
  return (
    <div className={cx('message-card suggestion-card', count > 1 && 'stacked')}>
      <Lightbulb size={20} />
      <strong>{task.title}</strong>
      <p>{task.summary}</p>
      <div className="row">
        <button className="btn" onClick={hide}>
          Hide
        </button>
        <div className="spacer" />
        <Submit onClick={start}>Start</Submit>
      </div>
    </div>
  )
}
function ApprovalCard({ a, message }: { a: Approval; message: Message }) {
  const { mutate, notice, open, refresh, data } = useApp()
  const action = a.action
  const mail = action.type === 'send_email' || action.type === 'draft_email'
  const draft = action.type === 'draft_email'
  const site = action.type === 'open_browser'
  const reminder = action.type === 'create_reminder'
  const Icon = mail
    ? Envelope
    : site
      ? GlobeSimple
      : reminder
        ? Clock
        : action.type === 'create_event'
          ? CalendarBlank
          : action.type === 'create_file'
            ? FileText
            : SquaresFour
  const pending = a.state === 'pending'
  const timed = pending && action.type === 'send_email' && data.notes.some((n) => n.enabled && n.enforce)
  const [, tick] = useState(0)
  useEffect(() => {
    if (!timed) return
    const recheck = () => tick((t) => t + 1)
    const timer = window.setInterval(recheck, 15000)
    window.addEventListener('focus', recheck)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', recheck)
    }
  }, [timed])
  const blocked =
    pending && (action.type === 'send_email' || action.type === 'create_event')
      ? matchingRule(data.notes, action, data.settings.timezone)
      : undefined
  const label =
    action.type === 'send_email' && action.reply ? 'Gmail reply' : mail ? 'Email' : site ? 'Browser' : a.title
  const content = mail ? action.body : a.preview
  const decide = async (decision: 'approve' | 'decline' | 'later' | 'undo') => {
    const result = await mutate<Approval>('/approvals/' + a.id + '/decide', { decision, updatedAt: a.updatedAt })
    if (!result) return
    if (decision === 'later')
      notice(
        'Saved for later.',
        'Undo',
        () => void mutate('/approvals/' + a.id + '/decide', { decision: 'undo', updatedAt: result.updatedAt }),
      )
    if (result.state === 'failed') notice(result.error || 'Action failed.')
    if (site && result.state === 'approved') await refresh()
  }
  const [full, setFull] = useState(false)
  const download = () => {
    try {
      if (mail) downloadDraft(action)
    } catch (e) {
      notice(e instanceof Error ? e.message : 'Couldn’t download the draft.')
    }
  }
  const gmail = data.connectors.some((c) => c.actions.includes('send_email'))
  const canSuggest = pending && !a.evidenceChange && mail && action.body.length <= 12000
  return (
    <>
      <section
        className={cx('message-card approval-card', mail && 'mail-approval', !pending && 'closed')}
        aria-label={a.title}
      >
        <header className="row">
          <Icon size={mail ? 16 : 18} />
          {!mail && <span>{label}</span>}
          <div className="spacer" />
          {mail && <IconButton label="Download draft" icon={DownloadSimple} size={16} onClick={download} />}
          <IconButton label="Copy draft" icon={Copy} size={16} onClick={() => copyText(a.preview, notice)} />
          {pending && <IconButton label="Later" icon={X} size={17} onClick={() => decide('later')} />}
        </header>
        {mail && <strong className="mail-label">{label}</strong>}
        {mail && a.evidenceChange && (pending || a.state === 'later') && (
          <div className="review-limit" role="status">
            <strong>
              {a.evidenceChange.settled ? 'This may already be settled.' : 'New mail arrived about this draft.'}
            </strong>
            <p>{a.evidenceChange.sources[0]?.snippet}</p>
            {!!a.evidenceChange.conflicts?.length && (
              <p>Several messages have the same time. Check the conversation and start a fresh reply.</p>
            )}
            <SourcesRow items={a.evidenceChange.sources} />
          </div>
        )}
        <div className={mail ? 'mail-paper' : 'review-paper'}>
          {mail && (
            <div className="mail-summary">
              {!draft && (
                <p>
                  From: <span>{a.title.replace(/^Send email from /, '')}</span>
                </p>
              )}
              <p>
                To: <span>{action.to.join(', ') || 'Choose recipient'}</span>
              </p>
              {action.cc?.length ? (
                <p>
                  Cc: <span>{action.cc.join(', ')}</span>
                </p>
              ) : null}
              <strong>{action.subject || 'No subject'}</strong>
            </div>
          )}
          <div className={cx('review-preview', !full && 'limited')}>{content}</div>
          {content.length > 650 && (
            <button className="inline-link" onClick={() => setFull(!full)}>
              {full ? 'Show less' : 'Show full draft'}
            </button>
          )}
        </div>
        {draft && action.replyBlocked && (
          <p className="review-limit" role="status">
            {action.replyBlocked}
          </p>
        )}
        {pending && mail && a.evidenceChange && !a.evidenceChange.conflicts?.length && (
          <EvidenceReview key={a.updatedAt} approval={a} />
        )}
        {blocked && (
          <p className="review-limit" role="status">
            Blocked by your rule “{blocked.body}”{' '}
            <button className="inline-link" onClick={() => open({ name: 'settings', section: 'Rules' })}>
              Review rules
            </button>
          </p>
        )}
        {pending ? (
          <div className="review-buttons">
            <button className="btn decline-review" onClick={() => decide('decline')}>
              Decline
            </button>
            <button className="btn" onClick={() => open({ name: 'review', id: a.id })}>
              Edit
            </button>
            {a.evidenceChange || (draft && action.replyBlocked) ? null : draft ? (
              <button
                className="btn primary"
                onClick={() => open(gmail ? { name: 'review', id: a.id } : { name: 'plugins' })}
              >
                {!gmail
                  ? 'Connect Gmail'
                  : !action.to.length
                    ? 'Add recipient'
                    : !action.subject
                      ? 'Add subject'
                      : 'Choose account'}
              </button>
            ) : (
              <Submit disabled={!!blocked} onClick={() => decide('approve')}>
                {mail
                  ? 'Send'
                  : action.type === 'create_file'
                    ? 'Create file'
                    : action.type === 'create_event'
                      ? 'Create event'
                      : reminder
                        ? 'Create reminder'
                        : 'Allow once'}
              </Submit>
            )}
          </div>
        ) : (
          <div className="review-state">
            {a.state === 'later' ? (
              <>
                Saved for later{' '}
                <button className="btn" onClick={() => decide('undo')}>
                  Review
                </button>
              </>
            ) : a.state === 'running' ? (
              'In progress…'
            ) : a.state === 'declined' ? (
              'Declined'
            ) : a.state === 'failed' ? (
              <span className="danger">{a.error}</span>
            ) : (
              <>
                <Check size={15} />
                {a.result?.message || 'Approved'}
                {a.result?.url && (
                  <a href={a.result.url} rel="noreferrer" target="_blank">
                    Open
                  </a>
                )}
              </>
            )}
          </div>
        )}
        {action.type === 'send_email' && a.state === 'approved' && a.result?.id && (
          <WatchReceipt m={message} connector={action.connectorId} />
        )}
      </section>
      {canSuggest && (
        <div className="quick-replies draft-suggestions" role="group" aria-label="Revise this draft">
          <button
            onClick={() => open({ name: 'mailSuggestion', id: a.id, mode: 'shorten', updatedAt: a.updatedAt })}
          >
            Shorten
          </button>
          <button
            onClick={() => open({ name: 'mailSuggestion', id: a.id, mode: 'personalize', updatedAt: a.updatedAt })}
          >
            Personalize my writing
          </button>
        </div>
      )}
    </>
  )
}
export function SourcesRow({ items }: { items: Citation[] }) {
  const { open } = useApp()
  const [visible, setVisible] = useState(false)
  return (
    <div className="sources-row">
      {items.slice(0, visible ? items.length : 3).map((source, i) => {
        const Icon =
          source.kind === 'mail'
            ? Envelope
            : source.kind === 'event'
              ? CalendarBlank
              : source.kind === 'reminder'
                ? Clock
                : source.kind === 'chat'
                  ? ChatCircle
                  : source.kind === 'issue'
                    ? GithubLogo
                    : source.kind === 'record'
                      ? Buildings
                      : source.kind === 'page'
                        ? FileText
                        : File
        return (
          <button
            key={source.id}
            title={source.source + ' · ' + source.title}
            onClick={() => open({ name: 'source', id: source.id })}
          >
            <Icon size={13} />
            <span className="truncate">
              {i + 1}. {source.title}
            </span>
          </button>
        )
      })}
      {items.length > 3 && (
        <button onClick={() => setVisible(!visible)}>{visible ? 'Show less' : '+' + (items.length - 3)}</button>
      )}
    </div>
  )
}
function FollowUps({ m, compact = false }: { m: Message; compact?: boolean }) {
  const { data, go, mutate, send } = useApp()
  const review = async (a: Approval) => {
    if (
      a.state === 'later' &&
      !(await mutate('/approvals/' + a.id + '/decide', { decision: 'undo', updatedAt: a.updatedAt }))
    )
      return
    const found = data.messages.find((message) => message.approval === a.id)
    if (a.task) go({ view: 'task', id: a.task, channel: a.channel, anchor: found?.id })
    else go({ view: 'chat', channel: a.channel, anchor: found?.id })
  }
  const handle = async (s: Citation, t?: Task) => {
    if (t) {
      if (t.status === 'suggested' && !(await mutate('/tasks/' + t.id + '/start'))) return
      go({ view: 'task', id: t.id, channel: t.channel })
      return
    }
    const out = await send({
      text:
        s.kind === 'mail'
          ? 'Draft a reply to this email.'
          : 'Prepare a concise agenda for this meeting using its details, related email and files.',
      kind: s.kind === 'event' ? 'document' : undefined,
      channel: m.channel,
      sourceId: s.id,
      intent: s.kind === 'mail' ? 'email' : 'task',
    })
    if (out?.task) go({ view: 'task', id: out.task, channel: m.channel })
  }
  const pendingMeeting = m.chooseMeeting && data.tasks.find((t) => t.id === m.task && t.status === 'input')
  const chooseMeeting = async (s: Citation) => {
    if (!pendingMeeting) return
    const result = await send({
      text: pendingMeeting.prompt,
      channel: m.channel,
      task: pendingMeeting.id,
      sourceId: s.id,
      kind: 'document',
    })
    if (result?.task) go({ view: 'task', channel: m.channel, id: result.task })
  }
  const prep = m.sources?.filter((s) => ['event', 'mail'].includes(s.kind)).slice(0, 3) || []
  const hasActions =
    !m.brief?.intro &&
    (m.routine === 'brief' ||
      m.routine === 'checkin' ||
      data.tasks.find((t) => t.id === m.task)?.title === 'Morning brief')
  const actions = (
    <>
      {pendingMeeting && m.sources?.length ? (
        <div className="brief-actions meeting-options">
          {m.sources.map((s) => {
            const date = new Intl.DateTimeFormat('en-AU', {
              timeZone: data.settings.timezone,
              weekday: 'short',
              day: 'numeric',
              month: 'short',
              hour: 'numeric',
              minute: '2-digit',
            }).format(new Date(s.date))
            return (
              <button type="button" key={s.id} onClick={() => void chooseMeeting(s)}>
                <CalendarBlank size={15} />
                <span className="truncate">
                  {s.title}
                  <small className="truncate">
                    {date} · {s.source}
                  </small>
                </span>
                <CaretRight size={12} />
              </button>
            )
          })}
        </div>
      ) : null}
      {m.sources?.length ? <SourcesRow items={m.sources} /> : null}
      {hasActions && prep.length > 0 && (
        <div className="brief-actions">
          {prep.map((s) => {
            const t = data.tasks.find((t) => t.sourceId === s.id && t.status !== 'archived')
            const Mark = s.kind === 'mail' ? Envelope : CalendarBlank
            return (
              <button key={s.id} onClick={() => handle(s, t)}>
                <Mark size={14} />
                <span className="truncate">{s.title}</span>
                <small>
                  {t && t.status !== 'suggested'
                    ? taskLabels[t.status]
                    : s.kind === 'mail'
                      ? 'Draft reply'
                      : 'Prepare'}
                </small>
                <CaretRight size={12} />
              </button>
            )
          })}
        </div>
      )}
    </>
  )
  return (
    <>
      {m.followUps?.map((ref) => {
        const a = data.approvals.find((a) => a.id === ref.approval)
        const t = data.tasks.find((t) => t.id === ref.task)
        if (
          (a && !['pending', 'later'].includes(a.state)) ||
          (!a && (!t || t.status === 'done' || t.status === 'archived'))
        )
          return null
        return (
          <button
            className="message-card file-tile"
            key={ref.approval || ref.task}
            onClick={() => (a ? review(a) : t && go({ view: 'task', id: t.id, channel: t.channel }))}
          >
            <Clock size={17} />
            <span className="card-copy">
              <strong>{a?.title || t?.title}</strong>
              <small>{t?.summary || 'Saved for later'}</small>
            </span>
            <span className="btn small">Review</span>
          </button>
        )
      })}
      {compact && m.sources?.length ? (
        <details className="brief-more">
          <summary>
            <FolderOpen size={15} />
            {m.sources.length} {m.sources.length === 1 ? 'source' : 'sources'}
            {hasActions && prep.length ? ' and actions' : ''}
            <CaretDown />
          </summary>
          {actions}
        </details>
      ) : (
        actions
      )}
    </>
  )
}
function taskVisible(data: Workspace, task: Task) {
  const f = task.finding
  return (
    !f ||
    f.sources.every(
      (ref, n) =>
        (!f.evidence?.[n]?.outgoing || data.settings.sentMailBriefs) &&
        data.connectors.some(
          (c) =>
            c.id === ref.connectorId &&
            c.sources.includes(ref.kind) &&
            (!c.work || c.work.briefs) &&
            (!c.apple || c.appleStatus === 'connected'),
        ),
    )
  )
}
function BriefBody({ m }: { m: Message }) {
  const { data, go, open, mutate } = useApp()
  if (!m.brief) return null
  const more = (m.brief.more || [])
    .map((id) => data.tasks.find((t) => t.id === id && t.status !== 'archived' && t.status !== 'done'))
    .filter((t): t is Task => !!t)
  const earlier = (m.brief.earlier || []).flatMap(({ id, updatedAt }) => {
    const t = data.tasks.find((t) => t.id === id && t.channel === m.channel && t.updatedAt === updatedAt)
    if (!t || t.status !== 'suggested' || !hasStartSource(t)) return []
    return taskVisible(data, t) ? [t] : []
  })
  const start = async (task: Task) => {
    if (await mutate('/tasks/' + task.id + '/start', { updatedAt: task.updatedAt }))
      go({ view: 'task', channel: task.channel, id: task.id })
  }
  return (
    <>
      {m.brief.intro && <p className="brief-intro">{m.brief.intro}</p>}
      {!m.brief.intro && m.brief.calendar && <RichText text={m.brief.calendar} sources={m.sources} />}
      {m.brief.items.length > 0 && (
        <div className={cx('rich brief-list', m.brief.intro && 'with-priorities')}>
          <ul>
            {m.brief.items.map((item, i) => {
              const task = item.task ? data.tasks.find((t) => t.id === item.task) : undefined
              const source = item.source ? m.sources?.[item.source - 1] : undefined
              const message = item.message ? data.messages.find((v) => v.id === item.message) : undefined
              const Icon = message
                ? Quotes
                : source?.kind === 'mail'
                  ? Envelope
                  : source?.kind === 'reminder'
                    ? Clock
                    : FileText
              const label =
                item.title
                  .replace(
                    /\s+(?:needs? (?:your )?approval|requires? (?:an? )?(?:decision|review|approval)|is due)\b.*$/i,
                    '',
                  )
                  .trim() || item.title
              return (
                <li key={i}>
                  {task || source || message ? (
                    <button
                      className="brief-chip"
                      type="button"
                      title={item.title}
                      onClick={() =>
                        task
                          ? go({ view: 'task', id: task.id, channel: task.channel })
                          : message
                            ? go({ view: 'chat', channel: message.channel, anchor: message.id })
                            : source && open({ name: 'source', id: source.id })
                      }
                    >
                      {task ? <TaskMark size={14} status={task.status} /> : <Icon size={14} />}
                      <span className="truncate">{label}</span>
                    </button>
                  ) : (
                    <strong>{item.title}</strong>
                  )}
                  {m.brief?.intro &&
                    task?.status === 'suggested' &&
                    task.channel === m.channel &&
                    task.updatedAt === item.taskUpdatedAt &&
                    !isRemote(data.settings.model) &&
                    taskVisible(data, task) &&
                    hasStartSource(task) && (
                      <button
                        type="button"
                        className="brief-start"
                        aria-label={'Start ' + task.title}
                        onClick={() => start(task)}
                      >
                        Start
                      </button>
                    )}
                  <span className="brief-detail">
                    {!m.brief?.intro && ' · '}
                    {item.detail}
                  </span>
                </li>
              )
            })}
          </ul>
        </div>
      )}
      {more.length > 0 && (
        <div className="brief-related">
          <span>Also in Tasks</span>
          {more.map((t) => (
            <button
              key={t.id}
              className="text-btn"
              type="button"
              onClick={() => go({ view: 'task', id: t.id, channel: t.channel })}
            >
              <TaskMark status={t.status} size={14} />
              <span className="truncate">{t.title}</span>
            </button>
          ))}
        </div>
      )}
      {m.brief.intro && m.brief.calendar && <RichText text={m.brief.calendar} sources={m.sources} />}
      {!!m.brief.earlier?.length && (
        <div className="brief-earlier" role="group" aria-label="Earlier suggestions">
          {earlier.length ? (
            <>
              {(m.brief.items.length > 0 || m.brief.calendar) && <strong>Earlier suggestions</strong>}
              <span className="muted">
                I didn’t recheck every source for {earlier.length === 1 ? 'this task' : 'these tasks'}.
              </span>
              {earlier.map((t) => (
                <button
                  key={t.id}
                  className="list-task"
                  type="button"
                  onClick={() => go({ view: 'task', channel: m.channel, id: t.id })}
                >
                  <TaskMark size={16} status={t.status} />
                  <span className="card-copy">
                    <strong>{t.title}</strong>
                    {(t.priority || t.due) && (
                      <small>
                        {[t.priority && 'Important', t.due && 'Due ' + taskDeadline(t.due, data.settings.timezone)]
                          .filter(Boolean)
                          .join(' · ')}
                      </small>
                    )}
                  </span>
                  <CaretRight size={13} />
                </button>
              ))}
            </>
          ) : (
            <span className="muted">These suggestions have changed since this brief.</span>
          )}
        </div>
      )}
      {m.brief.intro && <Preparation message={m} />}
    </>
  )
}
function AppleAccess({ service }: { service: 'calendar' | 'reminders' }) {
  const { data, refresh, notice, open, send, channel } = useApp()
  const [pending, setPending] = useState(false)
  const apple = data.connectors.find((c) => c.apple === service)
  const bridge = nativeApple()
  const connected = apple?.appleStatus === 'connected'
  const name = service === 'calendar' ? 'Apple Calendar' : 'Apple Reminders'
  const noun = service === 'calendar' ? 'event' : 'reminder'
  async function grant() {
    if (!bridge || pending) return
    setPending(true)
    try {
      const result = await bridge.postMessage(
        apple && connected
          ? { action: 'allowCreation', service, connectorId: apple.id }
          : { action: 'connect', service },
      )
      await refresh()
      if (result.status === 'connected')
        notice(
          connected
            ? 'Creation enabled for this Mac session. Each item still needs approval.'
            : name + ' connected.',
        )
      else if (result.status === 'denied')
        notice('Allow OpenDawn in ' + applePrivacyPath(service) + ' and reconnect.')
      else if (result.status === 'unavailable')
        notice('Choose a writable default calendar or reminder list first.')
      else if (result.status !== 'cancelled') notice('Reload the Mac app to connect ' + name + '.')
    } catch {
      notice('I couldn’t update access. Check ' + name + ' in Plugins.')
    } finally {
      setPending(false)
    }
  }
  return (
    <div className="quick-replies">
      {bridge && (!connected || !apple.appleDestination) && (
        <button type="button" disabled={pending} onClick={grant}>
          {connected ? 'Allow ' + noun + ' creation' : (apple ? 'Reconnect ' : 'Connect ') + name}
        </button>
      )}
      {connected && (
        <button
          type="button"
          disabled={pending}
          onClick={() => send({ channel: channel.id, text: 'Test my ' + name + ' connection', typed: true })}
        >
          Test connection
        </button>
      )}
      <button type="button" onClick={() => open({ name: 'plugins', id: apple?.id || 'apple-' + service })}>
        Open {name} settings
      </button>
    </div>
  )
}
function LaunchCard({ m }: { m: Message }) {
  const { data, open, go, setTasksTab } = useApp()
  const link = m.link!
  if (link.type === 'plugins' && (link.id === 'apple-calendar' || link.id === 'apple-reminders'))
    return <AppleAccess service={link.id === 'apple-calendar' ? 'calendar' : 'reminders'} />
  if (link.type === 'handoff') {
    return (
      <Suspense fallback={<small className="muted">Loading session…</small>}>
        <Handoff message={m.id} link={link} />
      </Suspense>
    )
  }
  if (link.type === 'session') {
    const session = data.channels.find((c) => c.kind === 'session' && c.id === link.id && !c.archived)
    if (!session) return <small className="muted">Session unavailable</small>
    const last = data.messages.findLast((row) => row.channel === session.id && row.role === 'assistant')
    const detail =
      last && isRunning(last.status)
        ? 'Working…'
        : last?.projectReview
          ? 'Review file changes'
          : last?.status === 'error'
            ? 'Needs attention'
            : 'Open coding session'
    return (
      <button
        className="message-card file-tile"
        onClick={() => go({ view: 'project', channel: session.id, id: last?.projectReview })}
      >
        <Code size={21} />
        <span className="card-copy">
          <strong>{session.title}</strong>
          <small>{detail}</small>
        </span>
        <CaretRight />
      </button>
    )
  }
  const [label, Icon, action] = (
    {
      web: [
        'Search the web',
        GlobeSimple,
        () =>
          link.type === 'web' &&
          open({ name: 'webSearch', query: link.query, request: link.request, channel: m.channel }),
      ],
      newSession: [
        'New session',
        Code,
        () => link.type === 'newSession' && open({ name: 'session', title: link.title }),
      ],
      past: ['Past chats', Quotes, () => open({ name: 'past' })],
      memory: ['Review memory', Brain, () => open({ name: 'settings', section: 'Memory' })],
      workflows: [
        link.type === 'workflows' && link.teach
          ? 'Teach a workflow'
          : link.type === 'workflows' && link.id
            ? 'Run workflow'
            : 'Workflows',
        ListChecks,
        () =>
          link.type === 'workflows' &&
          open({ name: 'workflows', channel: m.channel, id: link.id, teach: link.teach }),
      ],
      import: ['Import a copy', FileText, () => open({ name: 'import' })],
      plugins: [
        link.type === 'plugins' && link.title ? 'Open ' + link.title : 'Browse plugins',
        SquaresFour,
        () => open({ name: 'plugins', id: link.type === 'plugins' ? link.id : undefined }),
      ],
      tasks: [
        link.type === 'tasks' && link.tab ? 'View scheduled tasks' : 'Open tasks',
        ListChecks,
        () => {
          setTasksTab(link.type === 'tasks' && link.tab ? link.tab : 'All')
          go({ view: 'tasks', channel: m.channel })
        },
      ],
      inbox: ['Review inbox', Envelope, () => open({ name: 'inbox', channel: m.channel })],
      invoices: ['Review invoices', Receipt, () => open({ name: 'plugins', id: 'invoices' })],
      quickbooks: ['Review QuickBooks report', Receipt, () => open({ name: 'plugins', id: 'quickbooks' })],
      docusign: ['Review Docusign report', FileText, () => open({ name: 'plugins', id: 'docusign' })],
    } as const
  )[link.type]
  return (
    <button className="message-card file-tile" onClick={action}>
      <Icon size={20} />
      <span className="card-copy">
        <strong>{label}</strong>
        {link.type === 'web' && link.query && <small className="truncate">{link.query}</small>}
      </span>
      <CaretRight />
    </button>
  )
}
function TaskListCard({ m }: { m: Message }) {
  const { data, go, mutate } = useApp()
  const list = m.taskList
  const focus = m.taskFocus
  const rows = list?.rows ?? (focus ? [focus] : undefined)
  if (!rows?.length) return null
  const latest = data.messages.findLast((row) => row.channel === m.channel && !row.internal)?.id === m.id
  return (
    <div
      className="message-card chat-task-list"
      role="group"
      aria-label={list ? 'Tasks in this chat' : 'Task details'}
    >
      <ol>
        {rows.map(({ id, updatedAt }, index) => {
          const t = data.tasks.find((t) => t.id === id && t.channel === m.channel && t.status !== 'archived')
          const number = <span className="list-position">{list ? index + 1 : focus?.position}</span>
          if (!t || !taskVisible(data, t))
            return (
              <li key={id}>
                {number}
                <span className="muted">Task no longer available here</span>
              </li>
            )
          const start =
            t.updatedAt === updatedAt &&
            !isRemote(data.settings.model) &&
            (t.status === 'suggested' || t.status === 'later') &&
            hasStartSource(t)
          const info = [
            taskLabels[t.status],
            t.priority && 'Important',
            t.due && 'Due ' + taskDeadline(t.due, data.settings.timezone),
            t.finding?.needsCheck && 'Check new mail first',
          ]
            .filter(Boolean)
            .join(' · ')
          const evidence =
            focus?.id === id && focus.updatedAt === updatedAt && t.updatedAt === updatedAt && t.finding
          return (
            <li key={id}>
              {number}
              <button
                type="button"
                className="list-task"
                onClick={() => go({ view: 'task', id, channel: m.channel })}
              >
                <TaskMark size={16} status={t.status} />
                <span className="card-copy">
                  <strong>{t.title}</strong>
                  <small>{info}</small>
                </span>
              </button>
              {start && (
                <Submit className="brief-start" onClick={() => mutate('/tasks/' + id + '/start', { updatedAt })}>
                  Start
                </Submit>
              )}
              {evidence && (
                <div className="task-evidence">
                  <small>From the saved source{evidence.sources.length === 1 ? '' : 's'}</small>
                  <p>{evidence.sources[0]?.snippet || t.summary}</p>
                  <SourcesRow items={evidence.sources} />
                </div>
              )}
            </li>
          )
        })}
      </ol>
      {latest && list && list.offset + list.rows.length < list.total && (
        <Submit className="text-btn" onClick={() => mutate('/messages/' + m.id + '/more-tasks')}>
          Show more tasks <CaretRight size={13} />
        </Submit>
      )}
    </div>
  )
}
function TaskPlan({ ids }: { ids: string[] }) {
  const { data, go } = useApp()
  const parts = ids
    .map((id) => data.tasks.find((t) => t.id === id && t.status !== 'archived'))
    .filter((t): t is Task => !!t)
  if (!parts.length) return null
  return (
    <div className="message-card task-plan" role="group" aria-label="Related tasks">
      {parts.map((t) => (
        <button key={t.id} onClick={() => go({ view: 'task', id: t.id, channel: t.channel })}>
          <TaskMark status={t.status} size={17} />
          <span className="truncate">{t.title}</span>
          <small>{taskLabels[t.status]}</small>
          <CaretRight size={13} />
        </button>
      ))}
    </div>
  )
}
function useRetry(m: Message) {
  const { mutate, open, data } = useApp()
  const retry = () => {
    if (!m.searchReading) {
      void mutate('/messages/' + m.id + '/retry')
      return
    }
    const prompt = data.tasks.find((t) => t.id === m.task)?.prompt
    open({ name: 'webSearch', request: prompt, channel: m.channel })
  }
  return { retry, label: m.searchReading ? 'Search again' : 'Retry' }
}

function MessageActions({ m }: { m: Message }) {
  const { retry, label } = useRetry(m)
  const { notice, compose, mutate, confirm, go, route, channel } = useApp()
  const react = (reaction: string) => mutate('/messages/' + m.id, { reaction }, 'PATCH')
  const reply = () => {
    if (route.view === 'task' && m.task !== route.id) go({ view: 'chat', channel: m.channel })
    compose({ channel: route.view === 'task' ? m.channel : channel.id, quote: m.id })
  }
  return (
    <div className="message-actions">
      {!m.memoryControl && <IconButton icon={ArrowBendUpLeft} label="Reply" size={15} onClick={reply} />}
      {m.text && (
        <IconButton icon={Copy} label="Copy message" size={15} onClick={() => copyText(m.text, notice)} />
      )}
      <Popover
        align="center"
        trigger={
          <button className="icon-btn" aria-label="React">
            <Smiley size={15} />
          </button>
        }
      >
        <div className="row">
          {Object.entries(reactionIcons).map(([key, I]) => (
            <IconButton
              key={key}
              label={key}
              icon={I}
              weight={m.reactions?.includes(key) ? 'fill' : 'regular'}
              onClick={() => react(key)}
            />
          ))}
        </div>
      </Popover>
      <Menu
        align="end"
        trigger={
          <button className="icon-btn" aria-label="Message options">
            <DotsThree size={16} weight="bold" />
          </button>
        }
      >
        <Item icon={BookmarkSimple} onClick={() => mutate('/messages/' + m.id, { saved: !m.saved }, 'PATCH')}>
          {m.saved ? 'Remove bookmark' : 'Save message'}
        </Item>
        <FollowMenu m={m} />
        {m.text && (
          <Item
            icon={ListPlus}
            onClick={async () => {
              const task = await mutate<Task>('/tasks', {
                channel: m.channel,
                prompt: m.text.slice(0, 20000),
                later: true,
              })
              if (task)
                notice('Saved to Up next', 'View', () => go({ view: 'task', id: task.id, channel: task.channel }))
            }}
          >
            Save as task
          </Item>
        )}
        {m.role === 'assistant' &&
          m.model &&
          !m.approval &&
          !m.memoryControl &&
          !m.command &&
          !m.toolResults?.length && (
            <Item icon={ArrowClockwise} onClick={retry}>
              {label}
            </Item>
          )}
        {m.role === 'user' && (
          <Item icon={PencilSimple} onClick={() => compose({ channel: channel.id, text: m.text })}>
            Edit as new message
          </Item>
        )}
        <Line />
        <Item
          danger
          icon={Trash}
          onClick={() =>
            confirm(
              'Delete message?',
              m.voice
                ? 'This removes the recording and its transcript from local history and search.'
                : 'This removes the message from local history and search.',
              'Delete',
              () => mutate('/messages/' + m.id, {}, 'DELETE'),
            )
          }
        >
          Delete
        </Item>
      </Menu>
      <small>{new Date(m.createdAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</small>
    </div>
  )
}
const reactionIcons = {
  'thumbs-up': ThumbsUp,
  'thumbs-down': ThumbsDown,
  heart: Heart,
  check: Check,
  laugh: Smiley,
  idea: Lightbulb,
}

export function Bubble({
  m,
  detail = false,
  afterBrief = false,
}: {
  m: Message
  detail?: boolean
  afterBrief?: boolean
}) {
  const { data, go, open, send, mutate, setTasksTab, small, route } = useApp()
  const { retry, label: retryLabel } = useRetry(m)
  const task = m.task && data.tasks.find((t) => t.id === m.task)
  const a = m.approval && data.approvals.find((a) => a.id === m.approval)
  const artifact = m.artifact && data.artifacts.find((f) => f.id === m.artifact)
  const routine = m.routine && data.routines.find((r) => r.id === m.routine)
  const suggestion = data.tasks.find((t) => t.id === m.suggestion && t.status === 'suggested')
  const quote = m.quote && data.messages.find((q) => q.id === m.quote)
  const own = m.role === 'user',
    busy = isRunning(m.status)
  const [full, setFull] = useState(false)
  const compact = small && m.compactText
  const long = m.text.length > 2600 || m.text.split('\n').length > 40
  if (m.suggestion && !suggestion) return null
  const tabIndex = route.anchor === m.id ? -1 : undefined
  if (m.role === 'notice')
    return (
      <div data-message={m.id} tabIndex={tabIndex} className="timestamp">
        {m.text}
      </div>
    )
  const choose = (option: string) => {
    if (option === 'Open plugins') open({ name: 'plugins' })
    else if (option === 'Add a task') {
      setTasksTab('All')
      go({ view: 'tasks' })
      requestAnimationFrame(() => document.getElementById('task-entry')?.focus())
    } else void send({ channel: m.channel, text: option, task: m.task })
  }
  return (
    <div
      className={cx('message', own && 'own', busy && 'busy')}
      data-message={m.id}
      tabIndex={tabIndex}
      data-brief={m.brief ? 'true' : undefined}
      data-suggestion={suggestion ? 'true' : undefined}
    >
      {task && !detail && !own && (
        <button className="task-link" onClick={() => go({ view: 'task', id: task.id, channel: task.channel })}>
          {m.brief && task.status === 'done' ? (
            <span className="brief-done">
              <Check size={13} weight="bold" />
            </span>
          ) : (
            <TaskMark status={task.status} size={14} />
          )}
          <span className="truncate">{task.title}</span>
        </button>
      )}
      {quote && (
        <div className="quote-block">
          <Quotes size={14} />
          <span className="truncate">{quote.text}</span>
        </div>
      )}
      {m.attachments?.length ? <Attachments ids={m.attachments} /> : null}
      {m.searchReading && !!m.webSources?.length && (
        <div className="opendawn-browser-card">
          <SearchSources sources={m.webSources} />
        </div>
      )}
      {m.browser && (
        <BrowserCard
          title={m.browserTitle || 'Browser'}
          url={m.browser}
          sources={m.webSources}
          sessionId={m.browserSession}
          onOpen={(manual) => go({ view: 'browser', channel: m.channel, id: m.id, manual })}
        />
      )}
      {m.text && (
        <div
          className={cx(
            'bubble',
            m.introduction && 'intro',
            m.watchDraft && 'watch-draft',
            long && !full && !busy && 'is-long',
          )}
        >
          {own && m.voice && <VoicePlayback id={m.id} voice={m.voice} />}
          <div className="bubble-body">
            {own ? (
              <div className="user-text">{m.text}</div>
            ) : m.brief ? (
              <BriefBody m={m} />
            ) : (
              <RichText
                text={compact && !full ? compact : m.text}
                sources={m.sources}
                webSources={m.searchReading ? m.webSources : undefined}
              />
            )}
          </div>
          {(long || compact) && !busy && (
            <button className="show-toggle" aria-expanded={full} onClick={() => setFull(!full)}>
              {full ? 'Show less' : 'Show more'}
            </button>
          )}
        </div>
      )}
      {busy && !m.text && !m.goal && (
        <div className="working-pill">
          <OpenDawnMark busy />
          <span>{m.activity || 'Working'}</span>
          {m.task && (
            <IconButton
              label="Stop task"
              icon={Square}
              weight="fill"
              size={11}
              onClick={() => mutate('/messages/' + m.id + '/stop')}
            />
          )}
        </div>
      )}
      {m.status === 'error' && (
        <div className="message-error">
          <WarningCircle size={16} />
          <span>{m.error || 'No response.'}</span>
          {m.model && (
            <>
              <button className="btn small" onClick={retry}>
                {retryLabel}
              </button>
              <button className="text-btn" onClick={() => open({ name: 'settings', section: 'Models' })}>
                Models
              </button>
            </>
          )}
        </div>
      )}
      {m.status === 'stopped' && (
        <div className="row stopped">
          Stopped{' '}
          <button className="btn small" onClick={retry}>
            {retryLabel}
          </button>
        </div>
      )}
      {m.link && <LaunchCard m={m} />}
      {(m.taskList || m.taskFocus) && <TaskListCard m={m} />}
      {m.plan && <TaskPlan ids={m.plan} />}
      {m.goal && <GoalCardView message={m} card={m.goal} />}
      {suggestion &&
        (small && afterBrief ? (
          <details className="brief-more">
            <summary>
              <Lightbulb size={15} />
              Suggested next step
              <CaretDown />
            </summary>
            <SuggestionCard task={suggestion} />
          </details>
        ) : (
          <SuggestionCard task={suggestion} />
        ))}
      {artifact && <FileTile item={artifact} />}
      {m.watchDraft &&
        !a &&
        m.sources?.length === 1 &&
        data.connectors.some(
          (c) =>
            c.id === m.sources?.[0].connectorId &&
            c.kind === 'google' &&
            c.google?.sendMail &&
            c.google.services.includes('gmail') &&
            c.sources.includes('mail') &&
            c.actions.includes('send_email'),
        ) && (
          <div className="brief-actions watch-reply">
            <Submit
              className="btn"
              onClick={() => mutate('/messages/' + m.id + '/review-reply', { updatedAt: m.updatedAt })}
            >
              <Envelope size={15} />
              <span>
                Review Gmail reply
                <small>Read the original and check the thread. You choose whether to send.</small>
              </span>
            </Submit>
          </div>
        )}
      {a && <ApprovalCard a={a} message={m} />}
      {m.followCheck && <FollowNote m={m} />}
      {routine && (!task || task.routine !== routine.id) && (
        <div className="routine-status">
          <Clock size={16} />
          <span>
            {!data.settings.background
              ? 'Scheduled work paused'
              : !routine.enabled
                ? routine.schedule.type === 'once' && routine.last
                  ? 'Completed'
                  : 'Paused'
                : routine.next
                  ? 'Next run · ' + timeLabel(routine.next, data.settings.timezone)
                  : scheduleText(routine.schedule, data.settings.timezone)}
          </span>
        </div>
      )}
      {m.projectReview && (
        <button
          className="message-card file-tile"
          onClick={() => go({ view: 'project', channel: m.channel, id: m.projectReview })}
        >
          <Code size={21} />
          <span className="card-copy">
            <strong>Review file changes</strong>
            <small>Inspect the diff and choose which edits to apply</small>
          </span>
          <CaretRight />
        </button>
      )}
      {m.past?.length && !busy ? (
        <div className="sources-row">
          {m.past.map((chat) => (
            <button
              key={chat.id}
              onClick={() => open({ name: 'past', id: chat.id })}
              title={'From ' + chat.origin + ' · ' + chat.title}
            >
              <Quotes size={14} />
              <span className="truncate">{chat.title}</span>
            </button>
          ))}
        </div>
      ) : null}
      {m.sourceWarning && !busy && (
        <p className="source-warning" role="status">
          {m.sourceWarning}
        </p>
      )}
      {!m.goal && !busy && (m.followUps?.length || m.sources?.length) ? (
        <FollowUps m={m} compact={small && !!m.brief} />
      ) : null}
      {!busy && m.toolResults?.length ? <ToolResults message={m} /> : null}
      {!!m.quietLinks?.length && <CheckBacks m={m} />}
      {m.choices && (
        <div className="quick-replies">
          {m.choices.map((option) => (
            <button key={option} onClick={() => choose(option)}>
              {option}
            </button>
          ))}
        </div>
      )}
      {Boolean(m.reactions?.length || m.saved) && (
        <div className="message-reactions">
          {m.saved && <BookmarkSimple weight="fill" size={13} />}
          {m.reactions?.map((r) => {
            const Icon = reactionIcons[r as keyof typeof reactionIcons]
            return (
              Icon && (
                <button
                  key={r}
                  aria-label={'Remove ' + r}
                  onClick={() => mutate('/messages/' + m.id, { reaction: r }, 'PATCH')}
                >
                  <Icon size={14} weight="fill" />
                </button>
              )
            )
          })}
        </div>
      )}
      {!busy && !suggestion && !m.goal && !(own && task && task.goal && m.text === task.prompt) && (
        <MessageActions m={m} />
      )}
    </div>
  )
}
const pageSize = 64
type Conversation = { messages: Message[]; task?: Task }
export function Transcript(props: Conversation) {
  const { channel, route } = useApp()
  return <MessageWindow key={[channel.id, props.task?.id, route.anchor].join('/')} {...props} />
}
function MessageWindow({ messages, task }: Conversation) {
  const { data, route, channel, small, go } = useApp()
  const scroller = useRef<HTMLDivElement>(null),
    list = useRef<HTMLDivElement>(null)
  const sticky = useRef(true)
  const welcome = useRef(false)
  const [down, setDown] = useState(false)
  const last = messages.at(-1)
  const [range, setRange] = useState(() => {
    const at = route.anchor ? messages.findIndex((m) => m.id === route.anchor) : -1
    const start = at < 0 ? Math.max(0, messages.length - pageSize) : Math.max(0, at - pageSize / 2)
    return { start, end: at < 0 || at + pageSize / 2 >= messages.length ? Infinity : at + pageSize / 2 }
  })
  const start = Math.min(range.start, Math.max(0, messages.length - 1))
  const more = range.end < messages.length
  const before = useRef<{ node: HTMLElement; y: number } | undefined>(undefined)
  const newestUser = messages.findLast((m) => m.role === 'user')
  const previousUser = useRef(newestUser)
  const initialLast = useRef(last?.id)
  function earlier() {
    const node = list.current?.querySelector<HTMLElement>('[data-message]')
    if (!node || !start || before.current) return
    before.current = { node, y: node.getBoundingClientRect().top }
    setRange({ ...range, start: Math.max(0, start - pageSize) })
  }
  useLayoutEffect(() => {
    if (before.current && scroller.current) {
      const { node, y } = before.current
      scroller.current.scrollTop += node.getBoundingClientRect().top - y
      before.current = undefined
    }
  }, [start])
  const jump = (smooth = false) => {
    const el = scroller.current
    if (!el) return
    if (smooth && route.anchor) {
      go({ ...route, anchor: undefined }, true)
      return
    }
    if (more && smooth) {
      setRange({ start: Math.max(0, messages.length - pageSize), end: Infinity })
      requestAnimationFrame(() => (el.scrollTop = el.scrollHeight))
    } else {
      let top = el.scrollHeight
      if (!smooth && !task) {
        const end = list.current?.lastElementChild
        const focus = end?.hasAttribute('data-suggestion') ? end.previousElementSibling : end
        // Keep the first decision clear of the floating header in a long brief.
        if (focus?.hasAttribute('data-brief'))
          top =
            el.scrollTop + focus.getBoundingClientRect().top - el.getBoundingClientRect().top - (small ? 8 : 80)
      }
      el.scrollTo({ top, behavior: smooth ? 'smooth' : 'instant' })
    }
    sticky.current = true
    setDown(false)
  }
  useLayoutEffect(() => {
    if (!list.current || !scroller.current) return
    const viewport = scroller.current
    const initial =
      small &&
      messages.some((m) => m.introduction) &&
      messages.every((m) => m.introduction || m.onboarding || m.suggestion)
    welcome.current = initial
    if (initial) {
      scroller.current.scrollTop = 0
      sticky.current = false
      setDown(scroller.current.scrollHeight > scroller.current.clientHeight + 20)
    } else jump()
    // Scrolling during delivery can resize an observed scrollbar or update
    // sticky controls in WebKit. Coalesce changes before the next paint.
    // On a width change WebKit can deliver a scroll event from the old
    // layout between React's measurement and the first resized frame. Keep
    // following the latest turn until that frame, unless the user scrolls.
    let settling = !initial && !route.anchor && !more
    const interacted = () => {
      settling = false
      welcome.current = false
    }
    const inputs = ['wheel', 'touchstart', 'pointerdown', 'keydown']
    for (const event of inputs) viewport.addEventListener(event, interacted, { passive: true })
    let frame = 0
    const ro = new ResizeObserver(() => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        const el = scroller.current
        if (sticky.current || settling) jump()
        else if (el) setDown(el.scrollHeight - el.scrollTop - el.clientHeight > 32)
        settling = false
      })
    })
    ro.observe(list.current)
    ro.observe(scroller.current)
    return () => {
      ro.disconnect()
      cancelAnimationFrame(frame)
      for (const event of inputs) viewport.removeEventListener(event, interacted)
    }
  }, [channel.id, task?.id, small])
  useLayoutEffect(() => {
    // A short request can complete before the next state read, skipping the
    // queued frame. Follow the user turn even when a suggestion is already last.
    const sent =
      newestUser &&
      newestUser.id !== previousUser.current?.id &&
      newestUser.createdAt >= (previousUser.current?.createdAt || 0)
    previousUser.current = newestUser
    const firstBrief = welcome.current && last?.brief && !route.anchor && !more
    if (sent || firstBrief || (last?.id !== initialLast.current && last?.status === 'queued')) {
      welcome.current = false
      initialLast.current = last?.id
      if (route.anchor) {
        go({ ...route, anchor: undefined }, true)
        return
      }
      if (more || messages.length - start > pageSize * 2)
        setRange({ start: Math.max(0, messages.length - pageSize), end: Infinity })
      jump()
    } else if (sticky.current) jump()
  }, [last?.id, last?.text, last?.status, newestUser?.id])
  useEffect(() => {
    const anchor = route.anchor
    if (!anchor) return
    const target = scroller.current?.querySelector<HTMLElement>('[data-message="' + CSS.escape(anchor) + '"]')
    if (!target) return
    sticky.current = false
    target.scrollIntoView({ block: 'center' })
    // Keyboard navigation focuses the destination panel while its content loads.
    if (document.activeElement === target.closest('.stage,.panel-wrap')) target.focus({ preventScroll: true })
    target.classList.add('highlight')
    const t = setTimeout(() => target.classList.remove('highlight'), 1600)
    return () => clearTimeout(t)
  }, [route])
  return (
    <div className="transcript-shell">
      <div
        className="transcript"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget
          sticky.current = !more && el.scrollHeight - el.scrollTop - el.clientHeight < 68
          setDown(!sticky.current)
          if (el.scrollTop < 120 && start > 0 && !sticky.current) earlier()
        }}
      >
        <div
          ref={list}
          className="transcript-body"
          role="log"
          aria-label={task ? 'Task conversation' : 'Conversation'}
        >
          {!messages.length && (
            <Empty title={task ? task.title : channel.title} icon={channel.kind === 'session' ? Code : undefined}>
              {channel.instructions && <p>{channel.instructions}</p>}
              {task ? (
                <p>{task.summary}</p>
              ) : (
                <p>
                  {channel.kind === 'session'
                    ? 'Select project files or ask me to create something new.'
                    : 'Send a message to start a conversation.'}
                </p>
              )}
            </Empty>
          )}
          {start > 0 && (
            <button className="btn small history-more" onClick={earlier}>
              Load earlier messages
            </button>
          )}
          {messages.slice(start, range.end).map((m, i) => {
            const prior = i ? messages[start + i - 1] : undefined
            const stamp =
              !m.introduction &&
              !m.suggestion &&
              (!prior || prior.introduction || m.createdAt - prior.createdAt > 30 * 60000)
            return (
              <Fragment key={m.id}>
                {stamp && (
                  <time className="timestamp" dateTime={new Date(m.createdAt).toISOString()}>
                    {timeLabel(m.createdAt, data.settings.timezone)}
                  </time>
                )}
                <Bubble m={m} detail={!!task} afterBrief={!!prior?.brief} />
              </Fragment>
            )
          })}
          {more && (
            <button
              className="btn small history-more"
              onClick={() => setRange({ ...range, end: range.end + pageSize })}
            >
              Load newer messages
            </button>
          )}
        </div>
      </div>
      {(down || more) && (
        <IconButton label="Scroll to bottom" className="jump-down" icon={ArrowDown} onClick={() => jump(true)} />
      )}
    </div>
  )
}
export function Header() {
  const { data, channel, go, open, route, sidebar, setSidebar, small, mutate } = useApp()
  const narrow = useSmall(1030)
  const working = data.messages.some((m) => m.channel === channel.id && isRunning(m.status))
  const extra = channel.kind !== 'main'
  const split = ['tasks', 'task', 'project', 'browser', 'sessions', 'file'].includes(route.view)
  return (
    <header className="chat-header">
      <div className="header-top">
        {(!sidebar || narrow) && (
          <IconButton
            label="Open sidebar"
            className={small ? 'mobile-side' : ''}
            icon={small ? PhoneMenu : SidebarToggle}
            size={small ? 23 : 18}
            onClick={() => setSidebar(true)}
          />
        )}
        {extra && !small && (
          <Menu
            trigger={
              <button className="head-title">
                <ChannelMark channel={channel} />
                <span className="truncate">{channel.title}</span>
                <CaretDown size={12} />
              </button>
            }
          >
            <Item
              icon={PencilSimple}
              onClick={() => open({ name: 'channel', kind: channel.kind, id: channel.id })}
            >
              Edit {channel.kind}
            </Item>
            {channel.kind === 'session' && (
              <Item icon={Code} onClick={() => go({ view: 'project' })}>
                Project files
              </Item>
            )}
            <Item icon={MagnifyingGlass} onClick={() => open({ name: 'search' })}>
              Search
            </Item>
          </Menu>
        )}
      </div>
      {small && extra ? (
        <button
          className="head-title"
          onClick={() => open({ name: 'channel', kind: channel.kind, id: channel.id })}
        >
          <ChannelMark channel={channel} />
          <span className="truncate">{channel.title}</span>
          <CaretDown size={12} />
        </button>
      ) : (
        <Menu
          align="center"
          trigger={
            <button aria-label="OpenDawn status" className="logo-btn">
              <OpenDawnMark busy={working} />
            </button>
          }
        >
          <div className="menu-identity">
            <OpenDawnMark busy={working} />
            <div>
              <strong>{working ? 'Working' : 'OpenDawn'}</strong>
              <small>
                {data.settings.model.model || 'Default'} · {data.settings.model.provider}
              </small>
            </div>
          </div>
          <Item icon={GearSix} onClick={() => open({ name: 'settings', section: 'Models' })}>
            Choose model
          </Item>
          <Item
            icon={ArrowsClockwise}
            onClick={() => mutate('/settings', { background: !data.settings.background }, 'PATCH')}
          >
            {data.settings.background ? 'Pause background work' : 'Resume background work'}
          </Item>
          <Item icon={CalendarBlank} onClick={() => go({ view: 'tasks' })}>
            Tasks and routines
          </Item>
        </Menu>
      )}
      <div className="header-top end">
        {small ? (
          <AccountMenu mobile />
        ) : (
          !split && (
            <>
              {channel.kind === 'session' && (
                <IconButton icon={Code} label="Project files" onClick={() => go({ view: 'project' })} />
              )}
              <IconButton
                className={data.connectors.every((c) => c.builtin) ? 'suggest-plugin' : ''}
                icon={SquaresFour}
                label="Plugins"
                onClick={() => open({ name: 'plugins' })}
              />
              <IconButton icon={TasksMark} size={18} label="Show tasks" onClick={() => go({ view: 'tasks' })} />
            </>
          )
        )}
      </div>
    </header>
  )
}
export function Chat() {
  const { channel, data } = useApp()
  const messages = useMemo(() => {
    const sessions = new Set(data.channels.filter((c) => c.kind === 'session').map((c) => c.id))
    const suggestions = new Set(data.tasks.filter((t) => t.status === 'suggested').map((t) => t.id))
    return data.messages.filter(
      (m) =>
        (channel.id === mainId ? !sessions.has(m.channel) : m.channel === channel.id) &&
        !m.internal &&
        (!m.suggestion || suggestions.has(m.suggestion)),
    )
  }, [channel.id, data.messages, data.channels, data.tasks])
  return (
    <section className="chat" aria-label="Chat">
      <Header />
      <Transcript messages={messages} />
      <Composer key={channel.id} />
    </section>
  )
}
