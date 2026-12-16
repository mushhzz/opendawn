import { ArrowUpRight, Check, Clock, Envelope, Quotes } from '@phosphor-icons/react'
import { canFollowMessage, type Message } from '../shared/app.ts'
import { useApp } from './workspace.tsx'
import { Item } from './ui.tsx'

const current = (m: Message) => m.followCheck && !['closed', 'activity'].includes(m.followCheck.status)
function useCheck() {
  const { mutate, notice } = useApp()
  return async (m: Message, action: 'message' | 'gmail' | 'tomorrow' | 'close') => {
    const changed = await mutate<Message>('/messages/' + m.id + '/follow-up', { action, updatedAt: m.updatedAt })
    if (!changed) return
    if (action === 'close') return notice('Follow-up closed.')
    notice(
      action === 'tomorrow'
        ? 'I’ll check back in a day.'
        : 'I’ll check back in a brief or check-in after two days.',
      'Undo',
      () => void mutate('/messages/' + m.id + '/follow-up', { action: 'close', updatedAt: changed.updatedAt }),
    )
  }
}

export function FollowMenu({ m }: { m: Message }) {
  const { channel } = useApp()
  const change = useCheck()
  if (!canFollowMessage(m) || channel.kind === 'session' || channel.archived || current(m)) return null
  return (
    <Item icon={Clock} onClick={() => change(m, 'message')}>
      Follow up in two days
    </Item>
  )
}

export function WatchReceipt({ m, connector }: { m: Message; connector: string }) {
  const { confirm, data } = useApp()
  const change = useCheck()
  if (
    current(m) ||
    m.internal ||
    m.followCheck?.status === 'activity' ||
    !data.channels.some((ch) => ch.id === m.channel && !ch.archived && ch.kind !== 'session') ||
    !data.connectors.some((c) => c.id === connector && c.google?.services.includes('gmail'))
  )
    return null
  return (
    <button
      type="button"
      className="btn small watch-receipt"
      onClick={() =>
        confirm(
          'Follow up if this thread goes quiet?',
          'In a brief or check-in after two days, I’ll check Gmail for activity since this message. I’ll read just the IDs, times and labels on this thread. I’ll remind you here if it’s quiet. Nothing will be sent.',
          'Check in two days',
          () => change(m, 'gmail'),
        )
      }
    >
      <Clock size={15} />
      Follow up if quiet
    </button>
  )
}

export function FollowNote({ m }: { m: Message }) {
  const { data } = useApp()
  const change = useCheck()
  const check = m.followCheck
  if (!check || check.status === 'closed') return null
  const when = new Date(check.at).toLocaleString('en-AU', {
    timeZone: data.settings.timezone,
    dateStyle: 'medium',
    timeStyle: 'short',
  })
  return (
    <div className="follow-note">
      <Clock size={14} />
      <span>
        {check.status === 'waiting'
          ? 'Follow up after ' + when
          : check.status === 'activity'
            ? 'Later activity in Gmail'
            : check.status === 'unavailable'
              ? 'Couldn’t check Gmail'
              : 'Follow-up ready'}
      </span>
      {check.status !== 'activity' && (
        <button className="text-btn" onClick={() => change(m, 'close')}>
          {check.status === 'waiting' ? 'Cancel follow-up' : 'Done'}
        </button>
      )}
    </div>
  )
}

export function CheckBacks({ m }: { m: Message }) {
  const { data, go } = useApp()
  const change = useCheck()
  return (
    <>
      {m.quietLinks?.map((link) => {
        const origin = data.messages.find((row) => row.id === link.message)
        const check = origin?.followCheck
        if (!origin || !check || check.id !== link.check || !['shown', 'unavailable'].includes(check.status))
          return null
        const channel = data.channels.find((ch) => ch.id === origin.channel)
        if (
          !channel ||
          channel.archived ||
          channel.kind === 'session' ||
          (!data.settings.history && origin.channel !== m.channel)
        )
          return null
        const mail = check.kind === 'gmail'
        const approval = mail && data.approvals.find((a) => a.id === origin.approval && a.state === 'approved')
        if (mail && (!approval || approval.action.type !== 'send_email')) return null
        const connection =
          approval && approval.action.type === 'send_email' ? approval.action.connectorId : undefined
        const label = mail
          ? check.status === 'unavailable'
            ? 'Couldn’t check the Gmail thread'
            : 'No later activity in this Gmail thread'
          : check.kind === 'promise'
            ? 'Still on your list?'
            : 'You asked me to bring this back'
        const text = approval && approval.action.type === 'send_email' ? approval.action.subject : origin.text
        const Mark = mail ? Envelope : Quotes
        return (
          <section className="message-card check-back" aria-label="Follow-up" key={link.check}>
            <button
              className="check-origin"
              onClick={() => go({ view: 'chat', channel: origin.channel, anchor: origin.id })}
            >
              <Mark size={18} />
              <span>
                <small>{label}</small>
                <strong>
                  {text.slice(0, 240)}
                  {text.length > 240 ? '…' : ''}
                </strong>
              </span>
              <ArrowUpRight size={16} />
            </button>
            <div className="check-controls">
              <small>
                {channel.title} ·{' '}
                {new Date(origin.createdAt).toLocaleDateString('en-AU', {
                  timeZone: data.settings.timezone,
                  month: 'short',
                  day: 'numeric',
                })}
              </small>
              {(!mail ||
                data.connectors.some((c) => c.id === connection && c.google?.services.includes('gmail'))) && (
                <button className="btn small" onClick={() => change(origin, 'tomorrow')}>
                  In a day
                </button>
              )}
              <button className="btn small" onClick={() => change(origin, 'close')}>
                <Check size={13} />
                Done
              </button>
            </div>
          </section>
        )
      })}
    </>
  )
}
