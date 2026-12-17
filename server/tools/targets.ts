import type { Connector, ConnectorKind, SourceKind } from '../../shared/connectors.ts'
import {
  available,
  bind,
  ChangedAccess,
  limits,
  linkedRun,
  type Target,
  type ToolScope,
  type TurnContext,
} from './state.ts'

export interface Destination {
  label: string
  source: SourceKind
  accounts: Connector[]
  plugin?: string
}

const read =
  /\b(?:compare|contrast|cross[- ]?check|reconcile|combine|match|correlate|check|search|find|look (?:in|at|for|up|through)|read|open|inspect|review|summari[sz]e|list|show|fetch|get|gather|pull|scan|retrieve|dig into|catch me up|brief me on|what|which|who|when|where|any|how many|latest|recent|changed|happened|blocked|outstanding|tell me more|how about)\b/i
const write =
  /\b(?:send|post|draft|compose|write|notify|announce|share|publish|delete|remove|move|change|edit|update|close|reopen|assign|create|save|add|schedule|book|make|set|start|archive|forward|reply|respond|remind|follow up|turn .{0,35} into|tell (?!me\b)|message #)\b/i
const setup =
  /\b(?:setup|set up|test my|connect|disconnect|reconnect|sign in|enable|disable|configure|install|permissions?|integration|plugins?|connections?|oauth)\b/i

// A lookup-like name does not establish safety. This only narrows the
// choices the model sees. Every selected MCP tool still needs a review.
export function lookupName(name: string, allowNeutral = false) {
  const words = name
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
  return (
    (allowNeutral ||
      words.some((v) =>
        /^(?:read|get|search|list|find|lookup|inspect|retrieve|fetch|query|view|describe|browse|show)$/.test(v),
      )) &&
    !words.some((v) =>
      /^(?:send|post|write|create|remove|delete|update|modify|edit|set|add|share|publish|move|close|assign|execute|run|install|commit|archive|mark|reply|invite|schedule|upload|trigger|forward|notify)$/.test(
        v,
      ),
    )
  )
}

export function readRequest(text: string) {
  return (
    read.test(text) &&
    !write.test(
      text.replace(
        /\b(?:slack|github|linear|latest|last|recent|previous) (?:post|update|change|reply)\b/gi,
        'record',
      ),
    )
  )
}
const follow =
  /\b(?:these|those|them|which ones?|what changed there|(?:read|open|check|compare|inspect|summari[sz]e|review|owns?|about|linked to) it|that (?:one|issue|thread|item|ticket|message|result|update|comparison|report)|its (?:status|details|owner)|the (?:previous|earlier|above|same) (?:results?|issues?|messages?|items?|updates?|tickets?)|(?:first|second|third|fourth|fifth|sixth|seventh|eighth) (?:one|item|source|message|result|issue)|(?:result|source|item) #?M?\d{1,3})\b|\[M?\d{1,3}\]|^(?:please )?tell me more[.?!]?$/i
const sequence =
  /\b(?:then|after that|next look|for each|drill (?:in|down)|dig (?:deeper|into)|(?:and|also) (?:search|find|look|open|inspect|check|fetch|read|retrieve|get|pull|compare)|(?:full|more) details)\b/i
const openRecord =
  /\b(?:(?:then|after that|and|also|next)[, ]+(?:please )?(?:open|read|inspect|drill (?:in|down))|(?:open|read|inspect) (?:it|them|each|both|these|those|the (?:first|second|third|fourth|fifth|sixth|seventh|eighth|most relevant|matching|top)|(?:source|item|result) #?\d+)|(?:full|more|their|its|the) details?)\b|\b(?:read|open|inspect) \[\d+\]/i
const nextLookup =
  /\b(?:then|after that|and|also|next)[, ]+(?:please )?(search|find|look up|check|fetch|retrieve|get|pull)\b/i

/** Only the unquoted request can require a second read. The scope still
 * controls the accounts and the model chooses the actual record or call. */
function followup(text: string, targets: Target[], linkedNative: boolean): ToolScope['followup'] {
  const detail = openRecord.exec(text)
  const single = targets.length === 1 ? targets[0] : undefined
  if (!detail) {
    const next = nextLookup.exec(text)
    if (!single || !next) return
    if (single.source === 'tool') return { kind: 'review' }
    if (/^(?:search|look up)$/i.test(next[1])) return { kind: 'search' }
    return
  }
  const clause = text
    .slice(detail.index, detail.index + 96)
    .replace(/^(?:then|after that|and|also|next)[, ]+/i, '')
    .split(/[.!?,]|\b(?:then|and|before|after|with|about|to find|for)\b/i)[0]
  const linked = linkedNative && follow.test(clause)
  if (!linked && single && single.source === 'tool') return { kind: 'review' }
  const kinds: [RegExp, SourceKind][] = [
    [/\b(?:files?|documents?)\b/i, 'file'],
    [/\b(?:issues?|pull requests?|PRs?)\b/i, 'issue'],
    [/\b(?:e-?mails?|mail)\b/i, 'mail'],
    [/\b(?:events?|meetings?|bookings?)\b/i, 'event'],
    [/\b(?:pages?)\b/i, 'page'],
    [/\b(?:Slack|chats?)\b/i, 'chat'],
  ]
  const source = kinds.find(([noun]) => noun.test(clause))?.[1]
  const each = /\b(?:each|both|all|their details|(?:open|read|inspect) them)\b/i.test(clause)
  return { kind: 'detail', source, each, linked }
}
const personal =
  /\b(?:my|our|connected|recent|latest|today|yesterday|issues?|tickets?|PRs?|pull requests?|messages?|updates?|changes?|changed|happened|threads?|channels?|mentions?|files?|pages?|documents?|e-?mails?|events?|meetings?|bookings?|deals?|companies|tasks?|records?|projects?|notes?|alerts?|comments?|results?|open|blocked|blockers?|overdue|outstanding|source|search|look through|find|did I miss|what(?:'s|’s| is) new|needs attention)\b/i

function refersBack(text: string) {
  const match = follow.exec(text)
  if (!match) return false
  // "Find tickets and compare them to Slack" already contains its own
  // antecedent. Do not add a different topic from the previous answer.
  if (
    /^(?:these|those|them|.* it|its \w+|that \w+|(?:first|second|third|fourth|fifth|sixth|seventh|eighth) \w+)$/i.test(
      match[0],
    ) &&
    /\b(?:find|search|read|look|fetch|list|show|check|retrieve|get|pull)\b.+\b(?:and|then|before|after)\b/i.test(
      text.slice(0, match.index),
    )
  )
    return false
  return true
}

// A channel, account or repository can contain another service's name.
export function intentWords(text: string) {
  return text.replace(
    /[\w.+%-]+@[\w.-]+\.[\w-]+|(?:^|\s)(?:#(?![Mm]?\d+\b)[\p{L}\p{N}_.-]+|[\w.-]+\/[\w.-]+)/gu,
    ' ',
  )
}

/** Topic terms after an explicit source are not additional accounts.
 * A new search clause or a comparison may name another actual source. */
export function destinationText(text: string, servers: string[]) {
  const comparison = /\b(?:compare|contrast|match|cross[- ]?check|reconcile)\b/i.test(text)
  const separator = comparison
    ? /\s+(?=(?:with|against|versus|vs\.?|to)\s+|(?:and |then )?(?:search|find|check|read|scan|look|compare|review|inspect|fetch|open)\s+)/i
    : /\s+(?=(?:and |then )?(?:search|find|check|read|scan|look|compare|review|inspect|fetch|open)\s+)/i
  return text
    .split(separator)
    .map((part) => {
      const topic = part.search(/\s+(?:for|about|regarding|mentioning|containing|related to|named|called)\s+/i)
      if (topic < 0) return part
      const before = part.slice(0, topic)
      if (
        !/\b(?:slack|github|notion|hubspot|calendly|gmail|outlook|google|microsoft|apple|linear|todoist|mcp)\b/i.test(
          before,
        ) &&
        !follow.test(before) &&
        !servers.some((name) => contains(before, name))
      )
        return part
      return before
    })
    .join(' ')
}

function contains(text: string, name: string) {
  if (!name) return false
  const pattern = name.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&')
  return new RegExp('(?<![\\p{L}\\p{N}_])' + pattern + '(?![\\p{L}\\p{N}_])', 'iu').test(text)
}

function native(text: string, list: Connector[], mcp: Destination[]) {
  const choices: Destination[] = []
  const names = intentWords(text)
  const addresses = [
    ...text.matchAll(
      /\b(gmail|google (?:calendar|drive)|(?:microsoft 365|outlook)(?: (?:calendar|mail|inbox|e-?mails?|events?|meetings?))?)\s+(?:account\s+)?([\w.+%-]+@[\w.-]+\.[\w-]+)/gi,
    ),
  ]
  function add(kind: ConnectorKind, source: SourceKind, label: string, plugin: string = kind) {
    let accounts = list.filter((c) => c.kind === kind)
    if (kind === 'apple')
      accounts = accounts.filter((c) => c.apple === (source === 'event' ? 'calendar' : 'reminders'))
    if (kind === 'google' || kind === 'microsoft') {
      // An explicitly selected Gmail account does not override the address
      // next to Google Calendar, or authorize the same address on Outlook.
      const requested = new Set(
        addresses
          .filter(([, service]) => {
            if (kind === 'google') return service.toLowerCase() === label.toLowerCase()
            return (
              /^(?:microsoft 365|outlook)/i.test(service) &&
              (source === 'event') === /\b(?:calendar|events?|meetings?)\b/i.test(service)
            )
          })
          .map(([, , address]) => address.toLowerCase()),
      )
      if (requested.size)
        accounts = accounts.filter(
          (c) => requested.size === 1 && requested.has((c.work?.target || c.name).toLowerCase()),
        )
    }
    if (kind === 'slack') {
      const channels = new Set(
        [...text.matchAll(/(?:^|\s)#([\p{L}_-][\p{L}\p{N}_.-]*)/gu)].map(
          (m) => '#' + m[1].replace(/\.$/, '').toLowerCase(),
        ),
      )
      if (channels.size)
        accounts = accounts.filter(
          (c) =>
            channels.size === 1 &&
            channels.has((c.work?.slackPosting?.channel || c.name.match(/#[^\s]+$/)?.[0] || '').toLowerCase()),
        )
    }
    if (kind === 'github') {
      const repos = new Set(
        [...text.matchAll(/(?:^|\s)([A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+)/g)].map((m) =>
          m[1].replace(/\.$/, '').toLowerCase(),
        ),
      )
      if (repos.size)
        accounts = accounts.filter((c) => repos.size === 1 && repos.has(c.work?.target.toLowerCase() || ''))
    }
    if (kind === 'hubspot') {
      const company = /\bcompan(?:y|ies)\b/i.test(text),
        deal = /\bdeals?\b/i.test(text)
      if (company !== deal)
        accounts = accounts.filter((c) => c.work?.target.startsWith(company ? 'Company ' : 'Deal '))
    }
    const exact =
      (kind === 'google' || kind === 'microsoft') && addresses.length
        ? []
        : accounts.filter(
            (c) =>
              (c.name.toLowerCase() !== label.toLowerCase() && contains(text, c.name)) ||
              (c.work && contains(text, c.work.target)),
          )
    choices.push({
      label,
      source,
      accounts: exact.length ? exact : accounts.filter((c) => available(c, source)),
      plugin,
    })
  }
  if (/\bslack\b/i.test(names)) add('slack', 'chat', 'Slack')
  if (/\bgithub\b/i.test(names)) add('github', 'issue', 'GitHub')
  if (/\bnotion\b/i.test(names) && !mcp.some((d) => d.plugin === 'oauth-notion')) add('notion', 'page', 'Notion')
  if (/\bhubspot\b/i.test(names)) add('hubspot', 'record', 'HubSpot')
  if (/\bcalendly\b/i.test(names)) add('calendly', 'event', 'Calendly')
  if (/\bgmail\b/i.test(names)) add('google', 'mail', 'Gmail', 'gmail')
  if (/\bgoogle calendar\b/i.test(names)) add('google', 'event', 'Google Calendar', 'calendar')
  if (/\bgoogle drive\b/i.test(names)) add('google', 'file', 'Google Drive', 'drive')
  if (/\b(?:outlook|microsoft 365)\b/i.test(names)) {
    const calendar = /\b(?:outlook|microsoft 365) (?:calendar|appointments?|events?|meetings?)\b/i.test(names)
    if (calendar) add('microsoft', 'event', 'Outlook Calendar')
    if (!calendar || /\b(?:outlook|microsoft 365) (?:e-?mails?|inbox|mail)\b/i.test(names))
      add('microsoft', 'mail', 'Outlook Mail')
  }
  if (/\b(?:apple|icloud|mac(?:os)?|iphone) calendar\b/i.test(names))
    add('apple', 'event', 'Apple Calendar', 'apple-calendar')
  if (/\b(?:apple|icloud|mac(?:os)?|iphone) reminders?\b/i.test(names))
    add('apple', 'reminder', 'Apple Reminders', 'apple-reminders')
  if (/\b(?:local (?:folder|files?|documents?)|connected folder)\b/i.test(names))
    add('folder', 'file', 'Local files')
  return choices
}

function problem(text: string, destination?: Destination): ToolScope {
  return {
    kind: 'tools',
    ids: [],
    targets: [],
    problem: { text, link: destination && { type: 'plugins', id: destination.plugin, title: destination.label } },
  }
}

/** The request grants a set of destinations. Within that set the model
 * chooses the next operation using the results of previous operations. */
export function readScope(
  text: string,
  destinations: string,
  list: Connector[],
  servers: Destination[],
  context?: TurnContext,
): ToolScope | undefined {
  if (
    !read.test(text) ||
    setup.test(text) ||
    /\b(?:pricing|features?|alternatives?|pros and cons|tutorial|versus plans?)\b/i.test(text) ||
    /\b(?:sample|template|fictional|imagine|how do|how to|how can|how would|instead|except|without|exclude|skip|not using|don’t|do not)\b/i.test(
      text,
    )
  )
    return
  const choices = [...native(destinations, list, servers), ...servers]
  if (
    choices.length &&
    /\b(?:and|then|after that) (?:please )?(?:send|post|email (?:it|them|the|me)|delete|create|modify|edit|assign|publish|forward|update|notify|share|schedule|reply)\b/i.test(
      text,
    )
  )
    return problem(
      'Ask for the lookup first, then request each message or change separately. I haven’t run any tools.',
    )
  if (!readRequest(text)) return
  let run
  if (context && refersBack(text)) {
    try {
      run = linkedRun(context, text, list)
    } catch (e) {
      if (!(e instanceof ChangedAccess)) throw e
      return problem('That source is no longer available. Please name the source or link a current result.')
    }
  }
  if (!run && (!choices.length || (choices.length === 1 && !sequence.test(text)) || !personal.test(text))) return
  if (choices.length > limits.targets)
    return problem('Please choose up to four services for this comparison. I haven’t read any sources.')
  const targets: Target[] = []
  for (const d of choices) {
    const [c, extra] = d.accounts
    if (!c || !available(c, d.source))
      return problem(
        'I couldn’t find an available ' +
          d.label +
          ' connection with that access. Check it in Plugins and try again.',
        d,
      )
    if (extra)
      return problem(
        'More than one connection matches ' + d.label + '. Include the connection name in your request.',
        d,
      )
    if (!targets.some((v) => v.id === c.id && v.source === d.source)) targets.push(bind(c, d.source, d.label))
  }
  return {
    kind: 'tools',
    targets,
    ids: [...new Set(targets.map((t) => t.id))],
    run,
    followup: followup(text, targets, !!run?.previousNumbers?.length),
  }
}
