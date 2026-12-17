import type { ChatLink, Compose, Message } from '../shared/app.ts'
import { parseHandoff } from './projects/handoff.ts'
import type { Projects } from './projects/index.ts'
import { hostedMcp } from '../shared/mcp-catalog.ts'
import { entity, short, type Store } from './store.ts'

interface Shortcut {
  text: string
  link?: ChatLink
  start?: Compose
}
const clean = (s: string) =>
  s
    .trim()
    .replace(/[.!?]+$/, '')
    .trim()
    .replace(/^["“‘']|["”’']$/g, '')
    .trim()
function project(s: Store, text: string, projects?: Projects): Shortcut | undefined {
  const session = text.match(
    /^(start|open|create|begin|launch|resume|return to)\s+(?:(?:a|the|my)\s+)?(new\s+)?(?:(?:claude\s+)?code|coding|codex|cowork|project)\s+session(?:\s+|[,:—-]+\s*|$)(.*)$/i,
  )
  if (!session) return
  const rest = session[3].trim()
  const existing = /^(resume|return to|open)$/i.test(session[1]) && !session[2]
  const detail = rest.match(
    /^(?:(?:called|named|for|about)\s+(.+?))?(?:[\s,:—-]*\b(?:to|and|that will)\s+(.+))?$/i,
  )
  const name = clean(detail?.[1] || '')
  if (existing) {
    const key = (name || clean(rest)).toLowerCase()
    const all = s
      .all('channels')
      .filter((c) => c.kind === 'session' && !c.archived && (!key || c.title.toLowerCase() === key))
    if (all.length === 1)
      return {
        text: 'Open this session to see its files and conversation.',
        link: { type: 'session', id: all[0].id },
      }
    return {
      text:
        all.length > 1
          ? 'There’s more than one match. Choose the session in the sidebar.'
          : 'I couldn’t find an active session by that name. You can start a new one.',
      link: all.length ? undefined : { type: 'newSession', title: short(key, 100) },
    }
  }
  const work = detail?.[2]?.trim()
  if (
    !projects ||
    !detail ||
    /(?:^|[\s"“])(?:[/~]|[a-z]:\\)|\b(?:current|existing|my|this|the)\s+(?:repository|repo|folder|directory|project|workspace|codebase)\b/i.test(
      rest,
    )
  )
    return {
      text: 'Choose the project folder and which files to share before starting work.',
      link: { type: 'newSession', title: short(name, 100) },
    }
  const title = short(name || clean(work || '') || 'New session', 100)
  const channel = s.put('channels', {
    ...entity(),
    title,
    kind: 'session',
    icon: 'code',
    color: 'blue',
    instructions: '',
    archived: false,
    pinned: false,
    lastRead: Date.now(),
  })
  projects.connect(channel.id)
  return {
    text: work
      ? 'I started a local coding session in a new folder. You can review proposed changes there before applying them.'
      : 'I created a local coding session in a new folder.',
    link: { type: 'session', id: channel.id },
    start: work ? { channel: channel.id, text: work } : undefined,
  }
}

/** Route explicit app commands locally. No queries or connected data leave the
 * computer when these cards appear. Only the user can launch a connector. */
export function shortcut(s: Store, c: Compose, projects?: Projects): Shortcut | undefined {
  if (
    c.task ||
    c.past ||
    c.quote ||
    c.skill ||
    c.sourceId ||
    c.attachments?.length ||
    c.artifact ||
    c.kind ||
    c.browser ||
    (c.intent && c.intent !== 'chat')
  )
    return
  const raw = c.text.trim()
  if (s.need('channels', c.channel).kind !== 'session' && /\b(?:tell|ask|send|message|post)\b/i.test(raw)) {
    const match = parseHandoff(raw, s.all('channels'))
    if (match) {
      if (match.status === 'ready')
        return {
          text: 'Review the message and the session’s selected files before sending.',
          link: match.link,
        }
      return {
        text:
          match.status === 'ambiguous'
            ? 'More than one session matches. Open the intended session in the sidebar to send your message.'
            : match.status === 'empty'
              ? 'What would you like me to tell that session? Include its name and your message.'
              : 'I couldn’t find an active coding session by that name. Check the name in the sidebar.',
      }
    }
  }
  const text = raw
    .replace(/^(?:(?:hey )?opendawn[, ]+|please |(?:will|can|would|could) you |i(?:'d|’d) like you to )+/i, '')
    .replace(/[.!?]+$/, '')
  if (!text || /\n/.test(text)) return
  if (
    s.need('channels', c.channel).kind !== 'session' &&
    !/\b(?:do not|don['’]t|never|avoid) (?:open|show|use|list)\b/i.test(text) &&
    /\boauth\b/i.test(text) &&
    /\b(?:list|where|show|browse|find|see|open|available|options|directory|catalog)\b/i.test(text) &&
    !hostedMcp.some((p) => text.toLowerCase().includes(p.name.toLowerCase())) &&
    !/\b(?:code|implementation|example|token|secret|client id)\b/i.test(text)
  )
    return {
      text:
        'Go to Plugins → OAuth for direct sign-ins and ' +
        hostedMcp.length +
        ' hosted MCP services. Apps that need registration are listed separately.',
      link: { type: 'plugins', id: 'oauth', title: 'OAuth connections' },
    }
  if (
    s.need('channels', c.channel).kind !== 'session' &&
    /^(?:(?:clean|clear|tidy)(?: up| out)?|organize|organise|triage|sort|declutter|archive|open|show(?: me)?|review|go through|help me (?:sort|triage|clean|clear))\b.{0,75}\b(?:inbox|recent mail|recent e-?mails|newsletters)\b/i.test(
      text,
    ) &&
    !/\b(?:never|don['’]t|do not|avoid)\s+(?:read|use|open|connect|look|access|check)/i.test(text) &&
    !/\b(?:meeting|schedule|every|today['’]s agenda|invoice|write|draft|summari[sz]e|reply to|report|about|from|for me to|search)\b/i.test(
      text,
    )
  )
    return {
      text: 'I can group your recent mail for review. I won’t archive or delete anything automatically.',
      link: { type: 'inbox' },
    }
  if (/\b(?:never|do not|don['’]t|without|avoid|no need to)\b/i.test(text)) return
  if (s.need('channels', c.channel).kind === 'session') {
    if (
      /^(?:remember (?:that |this )?|forget |save (?:this )?to memory|new rule:|add a rule|what do you (?:remember|know) about me|show (?:me )?my memories|remind me |(?:pause|stop|resume) (?:all )?(?:background work|routines|scheduled tasks))/i.test(
        text,
      )
    )
      return {
        text: 'This coding session keeps its own conversation. Use Everything to manage shared memory, rules and schedules.',
      }
    return
  }
  const handoff = project(s, text, projects)
  if (handoff) return handoff
  if (
    /^(?:open|show|check|review|find|list|pull|import|look (?:at|for)|help me with)\b/i.test(text) &&
    !/\b(?:guide|article|tutorial|template|sample|example|how to|explain|mock|my mail|my files|compare)\b|https?:\/\//i.test(
      text,
    )
  ) {
    if (/\bquickbooks(?: online)?\b/i.test(text) && /\b(?:invoices?|receivables?)\b/i.test(text))
      return {
        text: 'Choose a QuickBooks Online Open Invoices report. I’ll show the CSV here on this device. You can review a separate draft for each reminder.',
        link: { type: 'quickbooks' },
      }
    if (
      /\bdocusign\b/i.test(text) &&
      /\b(?:envelopes?|signatures?|signers?|recipients?|agreements?|status|reports?)\b/i.test(text)
    )
      return {
        text: 'Choose a Docusign Envelope Recipient Report. You can review signature status from the CSV on this device.',
        link: { type: 'docusign' },
      }
  }
  if (
    /^(?:open|show|check|review|find|list|pull|look (?:at|for)|help me with|draft|prepare|write|generate|send)\b/i.test(
      text,
    ) &&
    /\binvoices?\b/i.test(text) &&
    /\b(?:stripe|open|unpaid|outstanding|overdue|past[- ]due|payment reminders?|payment follow[- ]ups?)\b/i.test(
      text,
    ) &&
    !/\b(?:guide|article|tutorial|template|sample|example|how to|explain|mock)\b/i.test(text)
  )
    return {
      text: 'Open Invoices to choose a CSV or check Stripe. You can review each reminder separately before anything goes out.',
      link: { type: 'invoices' },
    }
  if (
    /^(?:open|show|add|browse|list|manage|connect) (?:me )?(?:my |the )?(?:plugins|connectors|integrations|connected apps)$/i.test(
      text,
    )
  )
    return { text: 'Choose the apps and folders you want OpenDawn to use.', link: { type: 'plugins' } }
  if (
    /^(?:open|show|search|import|find|browse) (?:me )?(?:(?:my|the|all|old|past|previous|claude|chatgpt) )+(?:chats|conversations|chat history)$/i.test(
      text,
    )
  )
    return {
      text: 'Search the conversations you’ve imported, or choose a chat export to add.',
      link: { type: 'past' },
    }
  if (
    /^(?:import|open|edit) (?:a |an |my |this |the |an existing )?(?:local )?(?:pdf|presentation|spreadsheet|word|excel|powerpoint|csv|markdown|docx|xlsx|pptx|file|document)(?: file| document| spreadsheet| workbook)?(?: in(?:to)? make)?$/i.test(
      text,
    )
  )
    return { text: 'Choose a file to preview and save an editable copy in Make.', link: { type: 'import' } }
  if (
    /https?:\/\/|\b(?:my|our|the) (?:inbox|projects?|sources?|records?|calendar|mail|e-?mail|meetings?|files?|documents?|contacts?|messages?|notes?)\b/i.test(
      text,
    )
  )
    return
  const search = text.match(
    /^(?:search (?:the )?(?:web|internet|websites|online)(?: for)?|look up online|find online|find (?:me )?(?:research|articles|papers|sources|studies) (?:on|about|for)|research(?: online)?|look (?:on the web|online)(?: for)?|search wikipedia(?: for)?)(?:\s+(.+))?$/i,
  )
  if (
    search &&
    !/^(?:brief|summary|report|paper|plan|proposal|project|this|it|that|the attached)\b/i.test(search[1] || '')
  ) {
    const query = clean(search[1] || '').replace(
      /\s+(?:and|then)\s+(?:write|create|draft|make|put together|prepare|build|summari[sz]e)\b.+$/i,
      '',
    )
    return {
      text: 'Choose a search service and check the query first. I’ll ask before opening a result.',
      link: { type: 'web', query: short(query, 220), request: short(raw, 1400) },
    }
  }
}

/** The originating prompt and link should not be recycled as model evidence. */
export function shortcutMessage(store: Store, c: Compose, input: Message | undefined, card: Shortcut) {
  if (input) store.patch('messages', input.id, { command: true })
  return store.addMessage({
    channel: c.channel,
    role: 'assistant',
    text: card.text,
    link: card.link,
    command: true,
  })
}
