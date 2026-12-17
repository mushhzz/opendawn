import { extname } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Connector, ConnectorAction, ConnectorProposal } from '../../shared/connectors.ts'
import { check, ConnectorError, record, singleLine } from './common.ts'
import { validMailbox } from './mail.ts'
import { canReply, disconnectedReply } from './gmail-reply.ts'
import { DATE, instant, zone } from './time.ts'
import { appleProposal } from './apple-actions.ts'

export const FOLDER_EXTENSIONS = [
  '.md',
  '.markdown',
  '.txt',
  '.csv',
  '.tsv',
  '.org',
  '.rst',
  '.vtt',
  '.srt',
  '.eml',
  '.ics',
]

function bodyText(value: unknown, allowEmpty = false): string {
  check(
    typeof value === 'string' &&
      (allowEmpty || value.trim()) &&
      !/[\0\p{Bidi_Control}]/u.test(value) &&
      Buffer.byteLength(value) <= 128 * 1024,
    'Use plain text up to 128 KiB.',
  )
  return value
}

function recipients(input: unknown, optional = false): string[] | undefined {
  if (optional && input === undefined) return undefined
  check(Array.isArray(input) && (optional || input.length) && input.length <= 32, 'Choose up to 32 recipients.')
  return [...new Set(input.map(validMailbox))]
}

export function safeFilename(value: unknown): string {
  const filename = singleLine(value, 180, 'file name')
  check(
    !filename.startsWith('.') &&
      !/[\\/:*?"<>|]/.test(filename) &&
      Buffer.byteLength(filename) <= 240 &&
      !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])\./i.test(filename) &&
      FOLDER_EXTENSIONS.includes(extname(filename).toLowerCase()),
    'Choose a supported file name without folders, special characters or a leading dot.',
  )
  return filename
}

function toolArguments(args: unknown, schema: Record<string, unknown>): Record<string, unknown> {
  check(record(args), 'Provide tool arguments as a JSON object.')
  const data = JSON.stringify(args)
  check(
    Buffer.byteLength(data) <= 32 * 1024 && !/\p{Bidi_Control}/u.test(data),
    'Use tool arguments up to 32 KiB without text direction controls.',
  )
  function validate(value: unknown, expected: unknown, depth: number) {
    check(depth <= 16, 'Tool arguments are nested too deeply.')
    if (record(expected)) {
      const kind = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value
      const types = Array.isArray(expected.type) ? expected.type : [expected.type]
      check(
        expected.type === undefined ||
          types.includes(kind) ||
          (types.includes('integer') && Number.isInteger(value)),
        'The tool arguments do not match the advertised input types.',
      )
      if (Array.isArray(expected.enum)) {
        check(
          expected.enum.some((candidate) => JSON.stringify(candidate) === JSON.stringify(value)),
          'Choose one of the supported tool argument values.',
        )
      }
    }
    if (Array.isArray(value)) {
      for (const item of value) validate(item, record(expected) ? expected.items : undefined, depth + 1)
    } else if (record(value)) {
      const spec = record(expected) ? expected : {}
      const properties = record(spec.properties) ? spec.properties : {}
      if (Array.isArray(spec.required)) {
        check(
          spec.required.every((key) => typeof key === 'string' && Object.hasOwn(value, key)),
          'A required tool argument is missing.',
        )
      }
      for (const [name, item] of Object.entries(value)) {
        check(!['__proto__', 'prototype', 'constructor'].includes(name), 'Unsupported tool argument key.')
        check(
          spec.additionalProperties !== false || Object.hasOwn(properties, name),
          'The tool does not accept an extra argument.',
        )
        validate(item, Object.hasOwn(properties, name) ? properties[name] : undefined, depth + 1)
      }
    }
  }
  const normalized = JSON.parse(data)
  validate(normalized, schema, 0)
  return normalized
}

function datePart(value: string, timeZone: string): string {
  if (DATE.test(value)) return value
  return new Intl.DateTimeFormat('en', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'short',
    timeZone,
  }).format(new Date(instant(value, timeZone)))
}

/** Normalize to a closed set of fields so nothing invisible to the reviewer reaches the provider. */
export function propose(connector: Connector, input: ConnectorAction): Omit<ConnectorProposal, 'signature'> {
  check(
    record(input) && connector.actions.includes(input.type) && input.connectorId === connector.id,
    'This action is unavailable for the selected account. Check its permissions.',
    'denied',
  )
  const base = { id: randomUUID(), createdAt: new Date().toISOString() }
  if (connector.kind === 'apple') return { ...base, ...appleProposal(connector, input) }
  const { type, connectorId } = input
  switch (type) {
    case 'create_reminder':
      throw new ConnectorError('Reminders require an Apple Reminders connection.', 'denied')
    case 'send_slack_message': {
      const posting = connector.work?.slackPosting
      check(connector.kind === 'slack' && posting, 'Enable Slack sending and reconnect this channel.', 'denied')
      const body = bodyText(input.body).replace(/\r\n?/g, '\n')
      check(
        body.length <= 4000 && !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(body),
        'Use a plain-text Slack message of up to 4,000 characters.',
      )
      check(
        !/(?:^|\s)@(?:everyone|here|channel)\b|<!(?:everyone|here|channel|subteam)\b/i.test(body),
        'Remove broadcast mentions before posting to Slack.',
      )
      const preview = [
        'From: ' + posting.sender,
        'Channel: ' + posting.channel + ' (' + connector.work!.target + ')',
        posting.visibility + ' channel' + (posting.shared ? ' · Shared with other teams or organizations' : ''),
        '',
        body,
      ].join('\n')
      return {
        ...base,
        title: 'Send Slack message to ' + posting.channel,
        preview,
        action: { type, connectorId, body },
      }
    }
    case 'create_file': {
      const filename = safeFilename(input.filename)
      const content = bodyText(input.content, true)
      return {
        ...base,
        title: 'Create ' + filename,
        preview: 'Folder: ' + connector.path + '\nFile: ' + filename + '\n\n' + content,
        action: { type, connectorId, filename, content },
      }
    }
    case 'send_email': {
      const to = recipients(input.to)!
      const cc = recipients(input.cc, true)
      const subject = singleLine(input.subject, 512, 'subject')
      const body = bodyText(input.body)
      const reply = input.reply
      if (reply) {
        check(canReply(connector, reply.account), disconnectedReply, 'denied')
        check(to.length === 1 && !cc?.length, 'Reply to the original sender only.', 'denied')
      }
      const preview = [
        'From: ' + connector.name,
        ...(reply ? ['Gmail reply to the message received ' + reply.receivedAt] : []),
        'To: ' + to.join(', '),
        ...(cc?.length ? ['Cc: ' + cc.join(', ')] : []),
        'Subject: ' + subject,
        '',
        body,
      ].join('\n')
      return {
        ...base,
        title: 'Send email from ' + connector.name,
        preview,
        action: { type, connectorId, to, cc, subject, body, ...(reply && { reply }) },
      }
    }
    case 'create_event': {
      const title = singleLine(input.title, 512, 'meeting title')
      const { start, end } = input
      const timeZone = zone(input.timeZone)
      check(
        instant(start, timeZone) < instant(end, timeZone) && DATE.test(start) === DATE.test(end),
        'Enter an end after the start, using either two dates or two timestamps.',
      )
      const attendees = recipients(input.attendees, true)
      const location = input.location ? singleLine(input.location, 500, 'location') : undefined
      const description = input.description ? bodyText(input.description) : undefined
      const preview = [
        'Primary calendar: ' + connector.name,
        'Title: ' + title,
        'Start: ' + datePart(start, timeZone),
        (DATE.test(start) ? 'End (exclusive): ' : 'End: ') + datePart(end, timeZone),
        'Time zone: ' + timeZone,
        ...(location ? ['Location: ' + location] : []),
        ...(attendees?.length ? ['Email invitations to: ' + attendees.join(', ')] : ['No invitations']),
        ...(description ? ['', description] : []),
      ].join('\n')
      return {
        ...base,
        title: 'Create calendar event',
        preview,
        action: {
          type,
          connectorId,
          title,
          start,
          end,
          timeZone,
          location,
          description,
          attendees,
        },
      }
    }
    case 'call_tool': {
      const tool = singleLine(input.tool, 128, 'tool name')
      const metadata = connector.tools?.find((value) => value.name === tool)
      check(metadata, 'This tool is unavailable. Reconnect to refresh the tool list.', 'missing')
      const args = toolArguments(input.args, metadata.inputSchema)
      const preview = [
        'Server: ' + connector.name + ' (' + connector.origin + ')',
        'Tool: ' + tool,
        metadata.description,
        '',
        'Arguments:',
        JSON.stringify(args, null, 2),
      ].join('\n')
      return { ...base, title: 'Run ' + tool, preview, action: { type, connectorId, tool, args } }
    }
  }
}
