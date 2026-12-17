import { addresses, mailFields, replyWarning, type MailDraft } from './mailDraft.ts'
import { Temporal } from '@js-temporal/polyfill'
import type { ReviewAction } from '../../shared/app.ts'
import { normalizeBrowserUrl } from '../../shared/browser.ts'
import type { Connector } from '../../shared/connectors.ts'

export interface ReviewProps {
  id?: string
  type?: Exclude<ReviewAction['type'], 'draft_email'>
  connector?: string
  tool?: string
}

type CalendarAction = Extract<ReviewAction, { type: 'create_event' }>
export type CalendarDraft = {
  type: 'create_event'
  connectorId: string
  title: string
  start: string
  end: string
  allDay: boolean
  timeZone: string
  startOffset?: string
  endOffset?: string
  attendees: string
  description: string
  location: string
}
export type ToolDraft = {
  type: 'call_tool'
  connectorId: string
  tool: string
  args: string
}
export type ReminderDraft = {
  type: 'create_reminder'
  connectorId: string
  title: string
  timeZone: string
  schedule: 'none' | 'day' | 'time'
  due: string
  dueOffset?: string
  notes: string
}
export type Draft =
  | MailDraft
  | CalendarDraft
  | ReminderDraft
  | ToolDraft
  | Extract<ReviewAction, { type: 'create_file' | 'open_browser' | 'send_slack_message' }>

const localStamp = (time: Temporal.ZonedDateTime) =>
  time
    .toPlainDateTime()
    .toString({ smallestUnit: time.millisecond ? 'millisecond' : time.second ? 'second' : 'minute' })

function calendarDraft(connectorId: string, zone: string, existing?: CalendarAction): CalendarDraft {
  const timeZone = existing?.timeZone || zone
  const allDay = existing?.start.length === 10
  const next = Temporal.Now.zonedDateTimeISO(timeZone)
    .add({ hours: 1 })
    .with({ minute: 0, second: 0, millisecond: 0, microsecond: 0, nanosecond: 0 })
  const start = existing && !allDay ? Temporal.Instant.from(existing.start).toZonedDateTimeISO(timeZone) : next
  const end =
    existing && !allDay
      ? Temporal.Instant.from(existing.end).toZonedDateTimeISO(timeZone)
      : next.add({ minutes: 30 })
  return {
    type: 'create_event',
    connectorId,
    timeZone,
    allDay,
    title: existing?.title || '',
    start: allDay ? existing.start : localStamp(start),
    // Show the last included date to the user, and send the provider an exclusive end.
    end: allDay ? Temporal.PlainDate.from(existing.end).subtract({ days: 1 }).toString() : localStamp(end),
    startOffset: allDay ? undefined : start.offset,
    endOffset: allDay ? undefined : end.offset,
    attendees: existing?.attendees?.join(', ') || '',
    description: existing?.description || '',
    location: existing?.location || '',
  }
}

export function initialDraft(props: ReviewProps, zone: string, existing?: ReviewAction): Draft {
  const connectorId = existing ? ('connectorId' in existing ? existing.connectorId : '') : props.connector || ''
  const type = existing?.type || props.type || 'send_email'
  switch (type) {
    case 'send_slack_message':
      return { type, connectorId, body: existing?.type === type ? existing.body : '' }
    case 'create_file':
      return existing?.type === 'create_file' ? { ...existing } : { type, connectorId, filename: '', content: '' }
    case 'open_browser':
      return { type, url: existing?.type === type ? existing.url : '' }
    case 'create_event':
      return calendarDraft(connectorId, zone, existing?.type === type ? existing : undefined)
    case 'create_reminder': {
      const current = existing?.type === type ? existing : undefined
      const timeZone = current?.timeZone || zone
      const due = current?.due || ''
      const timed = due.includes('T') ? Temporal.Instant.from(due).toZonedDateTimeISO(timeZone) : undefined
      return {
        type,
        connectorId,
        timeZone,
        title: current?.title || '',
        notes: current?.notes || '',
        schedule: timed ? 'time' : due ? 'day' : 'none',
        due: timed ? localStamp(timed) : due,
        dueOffset: timed?.offset,
      }
    }
    case 'call_tool':
      return {
        type,
        connectorId,
        tool: existing?.type === type ? existing.tool : props.tool || '',
        args: existing?.type === type ? JSON.stringify(existing.args, null, 2) : '{}',
      }
    case 'send_email':
    case 'draft_email': {
      const mail = existing?.type === 'draft_email' || existing?.type === 'send_email' ? existing : undefined
      return {
        type: 'send_email',
        connectorId,
        to: mail?.to.join(', ') || '',
        cc: mail?.cc?.join(', ') || '',
        subject: mail?.subject || '',
        body: mail?.body || '',
        ...(mail?.type === 'send_email' && mail.reply && { reply: mail.reply }),
        ...(mail?.type === 'draft_email' && mail.replyBlocked && { replyBlocked: mail.replyBlocked }),
      }
    }
  }
}

export function toggleAllDay(draft: CalendarDraft): CalendarDraft {
  const start = draft.start.slice(0, 10),
    end = draft.end.slice(0, 10)
  const updated = { ...draft, allDay: !draft.allDay, startOffset: undefined, endOffset: undefined }
  if (draft.allDay) return { ...updated, start: start ? start + 'T09:00' : '', end: end ? end + 'T09:30' : '' }
  const midnight = /T00:00(?::00(?:\.0+)?)?$/.test(draft.end)
  return {
    ...updated,
    start,
    end: midnight && start && end > start ? Temporal.PlainDate.from(end).subtract({ days: 1 }).toString() : end,
  }
}

/** A wall-clock time can have zero, one or two possible offsets during a DST transition. */
export function timeChoices(value: string, zone: string): Temporal.ZonedDateTime[] {
  if (!value) return []
  try {
    const wall = Temporal.PlainDateTime.from(value)
    const earlier = wall.toZonedDateTime(zone, { disambiguation: 'earlier' })
    const later = wall.toZonedDateTime(zone, { disambiguation: 'later' })
    if (!earlier.toPlainDateTime().equals(wall)) return []
    return earlier.equals(later) ? [earlier] : [earlier, later]
  } catch {
    return []
  }
}

function zonedStamp(value: string, zone: string, offset?: string) {
  const choices = timeChoices(value, zone)
  if (!choices.length)
    throw new Error('That time doesn’t exist in the selected time zone. Choose a different time.')
  const time = choices.length === 1 ? choices[0] : choices.find((t) => t.offset === offset)
  if (!time) throw new Error('This time occurs twice. Choose the intended UTC offset.')
  return time.toString({ timeZoneName: 'never', calendarName: 'never' })
}

function calendarAction(draft: CalendarDraft): CalendarAction {
  const { connectorId, title, timeZone, description, location, allDay } = draft
  if (!title.trim()) throw new Error('Enter an event title.')
  if (!draft.start || !draft.end) throw new Error('Choose both the start and end.')
  const attendees = addresses(draft.attendees, 'Guests')
  let start: string, end: string
  if (allDay) {
    start = Temporal.PlainDate.from(draft.start).toString()
    end = Temporal.PlainDate.from(draft.end).add({ days: 1 }).toString()
    if (Temporal.PlainDate.compare(start, end) >= 0)
      throw new Error('The last day must be on or after the first day.')
  } else {
    start = zonedStamp(draft.start, timeZone, draft.startOffset)
    end = zonedStamp(draft.end, timeZone, draft.endOffset)
    if (Temporal.Instant.compare(start, end) >= 0) throw new Error('Choose an end time after the start.')
  }
  return {
    type: 'create_event',
    connectorId,
    title: title.trim(),
    timeZone,
    start,
    end,
    location: location.trim() || undefined,
    description: description.trim() ? description : undefined,
    attendees: attendees.length ? attendees : undefined,
  }
}

export function toolArgs(value: string) {
  let args: unknown
  try {
    args = JSON.parse(value)
  } catch {
    throw new Error('Check the JSON in Arguments. Use double quotes for keys and text.')
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Arguments must be a JSON object.')
  const data = JSON.stringify(args)
  if (new TextEncoder().encode(data).length > 32768) throw new Error('Use up to 32 KiB of tool arguments.')
  return args as Record<string, unknown>
}

export function reviewAction(draft: Draft, connectors: Connector[], extensions: string[]): ReviewAction {
  if (draft.type === 'open_browser') return { type: 'open_browser', url: normalizeBrowserUrl(draft.url) }
  // Only the server can carry an existing reply binding across a body edit.
  if (draft.type === 'send_email' && (!draft.connectorId || replyWarning(draft, connectors)))
    return { type: 'draft_email', ...mailFields(draft) }
  const connector = connectors.find((c) => c.id === draft.connectorId && c.actions.includes(draft.type))
  if (!connector)
    throw new Error('Choose a connected account, folder or tool server with the required permission.')
  if (connector.apple && (!connector.appleDestination || connector.appleStatus !== 'connected'))
    throw new Error('Enable creation in the Mac app first.')
  switch (draft.type) {
    case 'send_slack_message':
      if (connector.kind !== 'slack' || !connector.work?.slackPosting)
        throw new Error('Choose a Slack channel with sending enabled.')
      if (!draft.body.trim()) throw new Error('Write a Slack message first.')
      return { type: draft.type, connectorId: connector.id, body: draft.body }
    case 'send_email': {
      const mail = mailFields(draft)
      if (!mail.to.length) throw new Error('Add a recipient to prepare this email for sending.')
      if (!mail.subject) throw new Error('Add a subject to prepare this email for sending.')
      return { type: 'send_email', connectorId: connector.id, ...mail }
    }
    case 'create_event':
      if (connector.apple && draft.attendees.trim())
        throw new Error('Remove guests before creating an Apple Calendar event.')
      return calendarAction(draft)
    case 'create_reminder': {
      if (connector.apple !== 'reminders') throw new Error('Choose Apple Reminders.')
      if (!draft.title.trim()) throw new Error('Enter a reminder title.')
      if (draft.schedule !== 'none' && !draft.due) throw new Error('Choose a due date or select No date.')
      const due =
        draft.schedule === 'none'
          ? undefined
          : draft.schedule === 'day'
            ? Temporal.PlainDate.from(draft.due).toString()
            : zonedStamp(draft.due, draft.timeZone, draft.dueOffset)
      return {
        type: 'create_reminder',
        connectorId: connector.id,
        title: draft.title.trim(),
        timeZone: draft.timeZone,
        notes: draft.notes.trim() ? draft.notes : undefined,
        due,
      }
    }
    case 'call_tool': {
      if (!connector.tools?.some((tool) => tool.name === draft.tool))
        throw new Error('Choose a tool from the selected server.')
      return { type: 'call_tool', connectorId: connector.id, tool: draft.tool, args: toolArgs(draft.args) }
    }
    case 'create_file': {
      const filename = draft.filename.trim()
      if (
        !filename ||
        filename.startsWith('.') ||
        /[\\/:*?"<>|]/.test(filename) ||
        !extensions.some((ext) => filename.toLowerCase().endsWith(ext))
      )
        throw new Error('Choose a supported file name without folders, special characters or a leading dot.')
      return { ...draft, filename }
    }
  }
}
