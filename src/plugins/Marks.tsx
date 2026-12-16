import {
  CalendarBlank,
  CalendarCheck,
  Buildings,
  EnvelopeSimple,
  Cloud,
  HardDrives,
  FileText,
  FolderSimple,
  GithubLogo,
  SlackLogo,
  NotionLogo,
  MicrosoftOutlookLogo,
  ChatText,
  GitPullRequest,
  ListChecks,
  PlugsConnected,
  Receipt,
  Signature,
  Calculator,
  Tray,
  Notebook,
} from '@phosphor-icons/react'
import type { SourceKind } from '../../shared/connectors.ts'
import type { PluginIcon } from './registry.ts'
const local = {
  google: Cloud,
  gmail: EnvelopeSimple,
  drive: HardDrives,
  calendar: CalendarBlank,
  inbox: Tray,
  github: GithubLogo,
  slack: SlackLogo,
  hubspot: Buildings,
  calendly: CalendarCheck,
  notion: NotionLogo,
  microsoft: MicrosoftOutlookLogo,
  folder: FolderSimple,
  examples: Notebook,
  mcp: PlugsConnected,
  invoices: Receipt,
  docusign: Signature,
  quickbooks: Calculator,
  'apple-calendar': CalendarBlank,
  'apple-reminders': ListChecks,
}
const kinds = {
  file: FileText,
  record: Buildings,
  page: Notebook,
  issue: GitPullRequest,
  chat: ChatText,
  mail: EnvelopeSimple,
  event: CalendarBlank,
  tool: PlugsConnected,
  reminder: ListChecks,
}

export function PluginMark({
  name,
  connected,
}: {
  name: PluginIcon | 'invoices' | 'quickbooks' | 'docusign'
  connected?: boolean
}) {
  const Mark = local[name]
  return (
    <span className={'dp-mark dp-' + name} aria-hidden>
      <Mark weight={name === 'github' || name === 'slack' ? 'fill' : name === 'notion' ? 'regular' : 'duotone'} />
      {connected && <i />}
    </span>
  )
}
export function SourceMark({ kind }: { kind: SourceKind }) {
  const Mark = kinds[kind]
  return (
    <span className={'dp-mark dp-' + kind} aria-hidden>
      <Mark weight="duotone" />
    </span>
  )
}
