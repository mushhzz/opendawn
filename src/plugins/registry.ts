import type {
  AppleService,
  Connector,
  GoogleAccess,
  GoogleService,
  SourceItem,
  SourceKind,
  WorkService,
} from '../../shared/connectors.ts'

import { workService } from '../../shared/connectors.ts'

export const googleServices = ['gmail', 'drive', 'calendar'] as const
export type PluginKey =
  | 'inbox'
  | 'folder'
  | 'examples'
  | 'mcp'
  | 'microsoft'
  | GoogleService
  | WorkService
  | 'apple-calendar'
  | 'apple-reminders'
export type PluginIcon = PluginKey | 'google'

export interface Plugin {
  key: PluginKey
  title: string
  summary: string
  sources: SourceKind[]
  apple?: AppleService
}

const local: SourceKind[] = ['file', 'mail', 'event']

export const catalog: Record<PluginKey, Plugin> = {
  inbox: {
    key: 'inbox',
    title: 'Local inbox',
    summary: 'Drop files, emails and calendar exports into one folder.',
    sources: local,
  },
  folder: {
    key: 'folder',
    title: 'Local folder',
    summary: 'Search files on this computer and draft new notes.',
    sources: local,
  },
  drive: {
    key: 'drive',
    title: 'Google Drive',
    summary: 'Search files and read Docs, Sheets and Slides.',
    sources: ['file'],
  },
  gmail: {
    key: 'gmail',
    title: 'Gmail',
    summary: 'Find emails and prepare replies for review.',
    sources: ['mail'],
  },
  calendar: {
    key: 'calendar',
    title: 'Google Calendar',
    summary: 'Check your schedule and prepare invitations.',
    sources: ['event'],
  },
  'apple-calendar': {
    key: 'apple-calendar',
    title: 'Apple Calendar',
    summary: 'Look up meetings and add events you confirm on your Mac.',
    sources: ['event'],
    apple: 'calendar',
  },
  'apple-reminders': {
    key: 'apple-reminders',
    title: 'Apple Reminders',
    summary: 'See what’s due and add reminders you confirm on your Mac.',
    sources: ['reminder'],
    apple: 'reminders',
  },
  github: {
    key: 'github',
    title: 'GitHub',
    summary: 'Track issues and pull requests in one repository.',
    sources: ['issue'],
  },
  slack: {
    key: 'slack',
    title: 'Slack',
    summary: 'Search a channel and optionally send messages with approval.',
    sources: ['chat'],
  },
  notion: {
    key: 'notion',
    title: 'Notion',
    summary: 'Read notes and decisions from a single page.',
    sources: ['page'],
  },
  hubspot: {
    key: 'hubspot',
    title: 'HubSpot',
    summary: 'Check one CRM company or deal before a call.',
    sources: ['record'],
  },
  calendly: {
    key: 'calendly',
    title: 'Calendly',
    summary: 'Find meetings and appointments you host.',
    sources: ['event'],
  },
  microsoft: {
    key: 'microsoft',
    title: 'Microsoft 365',
    summary: 'Check your Outlook inbox and calendar.',
    sources: ['mail', 'event'],
  },
  mcp: {
    key: 'mcp',
    title: 'MCP server',
    summary: 'Add a server or import tools from Claude Code and Codex.',
    sources: ['tool'],
  },
  examples: {
    key: 'examples',
    title: 'Examples',
    summary: 'Try a sample email, meeting and project checklist.',
    sources: local,
  },
}

export const plugins = Object.values(catalog)
export const kindLabels: Record<SourceKind, string> = {
  file: 'Files',
  mail: 'Email',
  event: 'Events',
  reminder: 'Reminders',
  tool: 'Tools',
  issue: 'Issues & PRs',
  chat: 'Messages',
  page: 'Pages',
  record: 'CRM records',
}

export function getPlugin(id?: string): Plugin | undefined {
  return plugins.find((p) => p.key === id)
}

export function iconFor(connector: Connector): PluginIcon {
  if (connector.apple) return connector.apple === 'calendar' ? 'apple-calendar' : 'apple-reminders'
  if (connector.kind === 'folder') return connector.builtin || 'folder'
  if (connector.kind === 'mcp' || connector.kind === 'microsoft') return connector.kind
  if (workService(connector.kind)) return connector.kind
  const services = connector.google?.services
  return services?.length === 1 ? services[0] : 'google'
}

export function pluginFor(connector: Connector, key: PluginKey) {
  return iconFor(connector) === key || connector.google?.services.some((name) => name === key) === true
}

export function accessLabel(connector: Connector) {
  if (connector.work)
    return (
      (connector.work.slackPosting ? 'Send with approval · ' : 'Read only · ') +
      (connector.work.briefs ? 'Briefings on' : 'On request')
    )
  if (connector.apple) {
    if (connector.appleStatus === 'offline') return 'Open OpenDawn on your Mac'
    if (connector.appleStatus === 'denied') return 'Permission needed on this Mac'
    return connector.appleDestination
      ? 'Ask before creating · ' + connector.appleDestination
      : 'Read only · On this Mac'
  }
  if (connector.kind === 'google')
    return connector.google?.services.map((s) => catalog[s].title).join(', ') || 'Google'
  if (connector.kind === 'mcp') {
    const count = connector.tools?.length || 0
    return (
      (connector.oauth ? 'OAuth · ' : '') + count + (count === 1 ? ' tool' : ' tools') + ' · ' + connector.origin
    )
  }
  return connector.path || 'Local folder'
}

export function includesQuery(query: string, ...parts: (string | undefined)[]) {
  const normalize = (value: string) =>
    value
      .toLowerCase()
      .normalize('NFKD')
      .replace(/\p{Mark}/gu, '')
  const text = normalize(parts.join(' '))
  return normalize(query)
    .trim()
    .split(/\s+/)
    .every((word) => text.includes(word))
}

function includesKind(kinds: SourceKind[], kind?: SourceKind) {
  return (
    !kind ||
    kinds.includes(kind) ||
    (kind === 'mail' && kinds.includes('chat')) ||
    (kind === 'file' && kinds.includes('page'))
  )
}

export function visibleConnections(connections: Connector[], query: string, kind?: SourceKind) {
  return connections.filter(
    (c) =>
      includesKind(c.sources, kind) &&
      includesQuery(
        query,
        c.name,
        accessLabel(c),
        c.kind,
        ...c.sources.map((k) => kindLabels[k]),
        ...(c.tools?.map((t) => t.name) || []),
      ),
  )
}

/** An account is one connection. Work services support adding a different target or account. */
export function connected(c: Connector) {
  return !c.apple || c.appleStatus === 'connected'
}

export function repeatable(key: PluginKey) {
  return key === 'folder' || key === 'mcp' || key === 'microsoft' || workService(key)
}

export function availablePlugins(connections: Connector[], query = '', kind?: SourceKind, includeApple = false) {
  return plugins.filter(
    (p) =>
      (!p.apple || includeApple) &&
      includesKind(p.sources, kind) &&
      (repeatable(p.key) || !connections.some((c) => pluginFor(c, p.key))) &&
      includesQuery(query, p.title, p.summary, ...p.sources.map((k) => kindLabels[k])),
  )
}

export function toggleService(access: GoogleAccess, service: GoogleService): GoogleAccess {
  const services = access.services.includes(service)
    ? access.services.filter((s) => s !== service)
    : [...access.services, service]
  return {
    services,
    sendMail: services.includes('gmail') && !!access.sendMail,
    createEvents: services.includes('calendar') && !!access.createEvents,
    ...(services.includes('gmail') && access.modifyInbox ? { modifyInbox: true } : {}),
  }
}

export function sourceDate(item: SourceItem, timeZone: string, full = false) {
  const { start, end, date, allDay } = item
  if (item.kind === 'reminder' && !item.due) return 'No due date'
  const first = new Date(start || item.due || date)
  if (!Number.isFinite(first.getTime())) return ''
  const last = end ? new Date(end) : undefined
  const range = last && Number.isFinite(last.getTime()) && last > first
  // All-day boundaries are dates, independent of UTC offset. The provider's end date is exclusive.
  if (allDay && range) last.setUTCDate(last.getUTCDate() - 1)
  const options: Intl.DateTimeFormatOptions = {
    timeZone: allDay ? 'UTC' : timeZone,
    month: 'short',
    day: 'numeric',
    year: full ? 'numeric' : undefined,
    ...(allDay ? {} : { hour: 'numeric', minute: '2-digit', timeZoneName: full ? 'short' : undefined }),
  }
  const formatter = new Intl.DateTimeFormat('en-US', options)
  const result = full && range ? formatter.formatRange(first, last) : formatter.format(first)
  if (item.kind === 'reminder') return full ? result : 'Due ' + result
  return allDay ? result + ' · All day' : result
}

export function linkFor(item: SourceItem) {
  if (!item.url) return
  try {
    const url = new URL(item.url)
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href
  } catch {}
}
