import type { Connectors } from './connectors/index.ts'
import type { SourceItem, SourceKind, SearchOptions, SearchResult } from '../shared/connectors.ts'
import type { Job } from './store.ts'
import { meetingBrief, meetingCandidates } from './meeting.ts'
import { lookupWindow, agendaRequest } from './calendar-query.ts'
export { lookupWindow } from './calendar-query.ts'
import { actionType } from './intent.ts'

const event = /\b(calendar|meetings?|schedule|agenda|appointments?|events?|\.ics)\b/i
const mail = /\b(inbox|e-?mails?|mail|messages?|repl(?:y|ies)|\.eml)\b/i
const file = /\b(files?|folders?|documents?|drive|notes?|attachments?)\b/i
const reminder = /\breminders?\b/i
const noLookup =
  /(?:don['’]t|do not|never|without|avoid)\s+(?:touch(?:ing)?|access(?:ing)?|check(?:ing)?|read(?:ing)?|us(?:e|ing)|search(?:ing)?|open(?:ing)?|look(?:ing)? (?:at|up|in|through))(?: any| my| the| other| connected| available| personal| local)*\s+(?:e-?mail|inbox|calendar|app|file|tool|connection|folder|mail|sources?|drive|notes?|meetings?|reminders?|slack|notion|github|hubspot|calendly|apple calendar|pull requests?|issues?|outlook|microsoft|gmail|google)/i
const related =
  /\b(?:also|related|across|along with|as well as|other|together with|compare|combine|using my|relevant|previous correspondence)\b/i
const lookup =
  /\b(?:(?:my|our|the|recent|latest|yesterday['’]s|today['’]s|tomorrow['’]s|upcoming|new|unread|related|local|connected|last|previous|this week['’]s|next|prior|recently received|sent|important|incoming|shared|open|outstanding|overdue|pending) (?:[\w-]+ ){0,2}(?:inbox|e-?mails?|meetings?|mail|messages?|calendar|agenda|drive|appointments?|events?|files?|notes?|documents?|reminders?|folders?)|inbox|connected (?:apps?|sources?)|google (?:drive|calendar)|today['’]s schedule|my day|in my (?:email|inbox|drive|files?|notes?)|search my|find my)\b/i
const lookupVerb =
  /\b(?:find|show|search|look for|look through|retrieve|locate|check|check for|review|read|summari[sz]e|reply to|respond to|follow up on|what|when|which|any|before|have i|do i have|prepare (?:me )?for|catch me up on)\b/i

const workSources = ['issue', 'chat', 'page', 'record'] as const
const withoutQuotes = (text: string) =>
  text
    .replace(/[“"][^"”\n]{0,500}[”"]/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .trim()

/** A term such as "Outlook" in a Slack search is content, not a second source. */
function requestText(text: string) {
  // “Meeting with Calendly” names a participant. Keep the default meeting-prep consent checks.
  const q = withoutQuotes(text).replace(
    /\b(meeting|appointment|demo|interview|call) with (?:calendly|outlook|hubspot|notion|slack|github|gmail|microsoft 365|apple calendar|google calendar)\b/gi,
    '$1',
  )
  const source =
    /\b(?:github|slack|notion|hubspot|calendly|gmail|outlook|microsoft 365|google calendar|apple calendar|my inbox|my files|my e-?mail)\b/i.exec(
      q,
    )
  if (!source) return q
  const end = source.index + source[0].length
  const topic = q.slice(end).search(/\s+(?:about|named|called|related to|regarding|mentioning|containing|for)\s+/i)
  return topic === -1 ? q : q.slice(0, end + topic)
}

/** A provider named as a source must not silently fall back to another account. */
function accounts(text: string) {
  const q = requestText(text)
  const googleMail = /\bgmail\b/i.test(q)
  const googleCalendar = /\bgoogle calendar\b/i.test(q)
  const appleCalendar = /\bapple calendar\b/i.test(q)
  const outlook = /\b(?:outlook|microsoft (?:365|calendar|mail))\b/i.test(q)
  const calendly = /\bcalendly\b/i.test(q)
  const explicit = googleMail || googleCalendar || appleCalendar || outlook || calendly
  const outlookEvent =
    outlook &&
    event.test(
      q.replace(
        /\b(?:(?:google|apple) calendar|calendly(?:\s+(?:calendar|meetings?|appointments?|events?|schedule|agenda))?)\b/gi,
        '',
      ),
    )
  const outlookText = q.replace(
    /\b(?:slack|gmail)\s+(?:(?:recent|latest|unread|new)\s+)?(?:messages?|e-?mails?|mail|inbox)\b/gi,
    ' ',
  )
  const outlookMail = outlook && (!outlookEvent || mail.test(outlookText))
  const providers = (kind: SourceKind): SearchOptions['provider'][] => {
    if (!explicit || (kind !== 'mail' && kind !== 'event')) return [undefined]
    const result: SearchOptions['provider'][] = []
    if (kind === 'event' ? googleCalendar : googleMail) result.push('google')
    if (kind === 'event' ? outlookEvent : outlookMail) result.push('microsoft')
    if (kind === 'event' && calendly) result.push('calendly')
    if (kind === 'event' && appleCalendar) result.push('apple')
    return result
  }
  return { explicit, outlook, googleMail, outlookMail, calendly, providers }
}
type WorkKind = (typeof workSources)[number]

/** Avoid sending private work context for a generic question about a brand,
 * a quoted mention or a template. More specific data requests stay scoped. */
function workKinds(text: string): WorkKind[] {
  const q = requestText(text)
  if (
    /\b(?:sample|fictional|template|hypothetical|pretend|mock)\b/i.test(q) ||
    /^(?:please )?(?:explain|describe|teach|help me|show me how|how (?:do|does|to|can|should|would)|what (?:is|are) (?:a |an )?(?:github|slack|notion|hubspot)[?!.]*$)/i.test(
      q,
    )
  )
    return []
  if (
    !/\b(?:search|find|show|review|read|list|check|look (?:in|through|at|for|up)|summari[sz]e|compare|catch me up|give me|pull|what['’]?s|what (?:are|is|did|changed|happened)|which|any|when|who|from|based on|using|include|across|recent|latest)\b/i.test(
      q,
    )
  )
    return []
  if (
    !/\b(?:my|our|connected|recent|latest|on|from|in|using|search|check|read|review|across|browse|summari[sz]e|include|look through|look in)\s+(?:the |my |our |connected |recent |latest )*(?:slack|github|notion|hubspot|pull requests?|PRs)\b|\b(?:slack|notion|github|hubspot) (?:deals?|compan(?:y|ies)|messages?|notes?|pages?|posts?|updates?|issues?|pull requests?|PRs|channels?|threads?|repo(?:sitories)?|records?)\b/i.test(
      q,
    )
  )
    return []
  const kinds: WorkKind[] = []
  if (/\bgithub\b|\b(?:my|our|open|recent|pending|latest) (?:pull requests?|PRs)\b/i.test(q)) kinds.push('issue')
  if (/\bslack\b/i.test(q)) kinds.push('chat')
  if (/\bnotion\b/i.test(q)) kinds.push('page')
  if (/\bhubspot\b/i.test(q)) kinds.push('record')
  return kinds
}

function workQuery(text: string): string {
  const quoted = text.match(/[“"]([^"”]{1,100})[”"]/i)
  if (quoted) return quoted[1]
  const number = text.match(/#\d{1,20}\b/)
  if (number) return number[0]
  const topic = (
    text.match(
      /\b(?:about|named|called|related to|regarding|mentioning|containing)\s+([^"”?!,.\n]{1,90})/i,
    )?.[1] ??
    text.match(/\b(?:search|find|look through|check|show) [^?!.:\n]{1,65}?\bfor\s+([^"”?!,.\n]{1,90})/i)?.[1] ??
    text.match(/\b(?:look for|find)\s+([^"”?!,.\n]{1,90})/i)?.[1]
  )?.trim()
  // A brand after "for" is search text. Dropping it would expose every record in the selected source.
  const scopedTopic =
    /\b(?:github|slack|notion|hubspot|calendly|gmail|outlook|microsoft 365|google calendar|apple calendar)\b[^?!.\n]{0,65}\b(?:for|about|named|called|mentioning|containing|regarding)\s+/i.test(
      text,
    )
  if (
    !topic ||
    /^(?:my|our|the|any|all|recent|new|last|this|connected|tomorrow|today|yesterday)\b/i.test(topic) ||
    (!scopedTopic &&
      /^(?:github|slack|notion|hubspot|calendly|bookings?|deals?|compan(?:y|ies)|records?|outlook|microsoft|gmail|google|apple|PRs?|pull requests?|issues?|pages?|messages?)\b/i.test(
        topic,
      ))
  )
    return ''
  return topic
    .split(/\s+(?:in|on|across|and|for|from|using|with|today|tomorrow|yesterday|last|next|this)\b/i)[0]
    .trim()
}

/** Asking to make a document with a Notes column is not consent to read every note. */
export function needsSources(j: Job) {
  const c = j.compose,
    text = c.text
  if (
    noLookup.test(text) ||
    j.research ||
    j.phone ||
    (j.goalThread && !c.sourceId) ||
    /\b(?:without|exclude|except|skip|no)\s+(?:(?:my|our|the|any)\s+)?(?:slack|notion|github|hubspot|calendly|outlook|microsoft|gmail|google|apple calendar)\b/i.test(
      text,
    )
  )
    return false
  if (j.mode === 'brief' || j.mode === 'checkin') return true
  if (j.mode === 'session' || j.mode === 'browser' || j.mode === 'readBrowser') return false
  const subject = requestText(text)
  if (
    !c.sourceId &&
    j.mode === 'answer' &&
    /^(?:(?:can|could|would|will) you |please )*(?:(?:show|tell|teach) (?:me|us) how\b|how (?:do|can|should|would) (?:i|we)\b|how to\b)/i.test(
      subject,
    )
  )
    return false
  if (
    !c.sourceId &&
    /\b(?:github|notion|slack|hubspot|calendly|gmail|outlook|microsoft 365|google calendar|apple calendar)\b/i.test(
      subject,
    ) &&
    (/\b(?:sample|fictional|template|hypothetical|pretend|mock)\b/i.test(subject) ||
      /^(?:please )?(?:explain|describe|teach|help me|show me how|how (?:do|does|to|can|should|would))\b/i.test(
        subject,
      ) ||
      (/^what (?:is|are)\b/i.test(subject) &&
        !/\b(?:my|our|connected|latest|inbox|today|recent|yesterday|upcoming|tomorrow|from|in|on)\b/i.test(
          subject,
        )))
  )
    return false
  if (
    workKinds(text).length &&
    (!(c.attachments?.length || j.reference || c.artifact || c.past) ||
      /\b(?:from|using|in|across|compare with|search|check|along with|as well as)\s+(?:my |our |the )?(?:github|slack|notion|hubspot)\b/i.test(
        text,
      ))
  )
    return true
  if (meetingBrief(text) && !c.attachments?.length && !c.artifact && !c.past && !j.reference) return true
  if (c.sourceId || (j.mode === 'answer' && agendaRequest(text) && !c.attachments?.length)) return true
  // "Find my tasks" does not authorize the generic search of every connected
  // source. Explicitly named providers and source kinds retain their scope.
  if (
    j.mode === 'answer' &&
    /\b(?:tasks?|to[- ]?dos?|action items?)\b/i.test(subject) &&
    !accounts(subject).explicit &&
    !mail.test(subject) &&
    !event.test(subject) &&
    !file.test(subject) &&
    !reminder.test(subject) &&
    !/\bconnected (?:apps?|sources?)\b/i.test(subject)
  )
    return false
  if (
    /^(?:what (?:is|are|makes)|why|how (?:can|do|does|to)|explain|describe)\b/i.test(text.trim()) &&
    !/\b(?:my|our|connected|inbox|from the|in the|in this|on the|today|upcoming|last|next|recent)\b/i.test(text)
  )
    return false
  if (
    (c.attachments?.length || j.reference || c.artifact || c.past) &&
    !/\b(?:from|using|in|across|check|search|compare with|along with|as well as)\s+(?:my |our |the )?(?:inbox|drive|calendar|connected|local|e-?mails?|meetings?|files?|notes?|documents?)\b/i.test(
      text,
    )
  )
    return false
  if (
    accounts(text).explicit &&
    j.mode !== 'action' &&
    /\b(?:my|our|connected|recent|latest|in|on|from|using|search|check|find|show|read|review|summari[sz]e|list|look through)\s+(?:the |my |our |connected |recent |latest )*(?:outlook|microsoft 365|gmail|google calendar|apple calendar|calendly)\b/i.test(
      withoutQuotes(text),
    ) &&
    !/\b(?:sample|fictional|template|hypothetical|pretend|mock)\b/i.test(text)
  )
    return true
  if (j.mode === 'action') {
    const kind = actionType(c)
    if (kind === 'event' || kind === 'reminder' || kind === 'tool') return false
    if (
      !/\b(?:reply|respond|about my|from my|using my|the email|previous|inbox|message from|forward)\b/i.test(text)
    )
      return false
  }
  if (
    j.mode === 'artifact' &&
    !/\b(?:in|on|from|based on|using|summari[sz]ing|about|for|review|before|of|after|include|with|related|around|across|check)\b.{0,35}\b(?:my|our|connected|related|recent|upcoming|last|yesterday['’]s|today['’]s|tomorrow['’]s|calendar|inbox|drive)\b/i.test(
      text,
    )
  )
    return false
  return (
    lookup.test(text) ||
    (lookupVerb.test(text) && (event.test(text) || mail.test(text) || file.test(text) || reminder.test(text)))
  )
}

const generic =
  /^(?:meeting|calendar|weekly|daily|monthly|catch|sync|standup|team|review|planning|call|check|appointment|the|for|and|with|this|today|tomorrow|preparation|discussion|project|kickoff|workshop|brief|agenda|conference|update|status|notes?|files?|documents?|about|from|emails?|our|any|your|recent|related)$/i
function topicWords(title: string) {
  return [
    ...new Set((title.match(/[\p{L}\p{N}][\p{L}\p{N}-]{2,}/gu) || []).filter((term) => !generic.test(term))),
  ].slice(0, 2)
}
function queryFor(text: string) {
  const quoted = text.match(/[“"]([^"”]{2,100})[”"]/i)
  if (quoted) return quoted[1]
  const topic = text
    .match(
      /\b(?:about|named|called|related to|regarding|mentioning|containing|from|search(?: my (?:mail|email|inbox|drive|files|folder))? for|look for|find)\s+([^"”?!,.\n]{2,90})/i,
    )?.[1]
    ?.trim()
  if (!topic || /^(?:my|our|the|any|all|recent|new|last|this|connected|tomorrow|today|yesterday)\b/i.test(topic))
    return ''
  return topic
    .split(/\s+(?:in|across|and|for|from|using|with|today|tomorrow|yesterday|last|next|this)\b/i)[0]
    .trim()
}
type Sources = Pick<Connectors, 'list' | 'search' | 'recent' | 'detail'>
/** Keep provider-specific, date-bounded and topical queries on their original lookup path. */
export function generalMailRequest(j: Job) {
  const { text, sourceId } = j.compose
  return (
    !sourceId &&
    text.length <= 600 &&
    needsSources(j) &&
    mail.test(text) &&
    !accounts(text).explicit &&
    !workKinds(text).length &&
    !queryFor(text) &&
    !event.test(text) &&
    !file.test(text) &&
    !reminder.test(text) &&
    !/\b(?:today|tomorrow|yesterday|last week|this week|next week|connected (?:apps|sources))\b/i.test(text)
  )
}
interface Lookup extends SearchResult {
  meeting?: 'none' | 'choose' | 'ready'
  emptyReminders?: boolean
}
export async function sourcesFor(
  kit: Sources,
  j: Job,
  zone: string,
  signal: AbortSignal,
  includeSent = false,
  mailAlreadyRead = false,
): Promise<Lookup> {
  const c = j.compose
  const none: SearchResult = { items: [], errors: [], truncated: false }
  if (!needsSources(j)) return none
  const brief = j.mode === 'brief' || j.mode === 'checkin'
  const background = brief || !!(j.scheduled || j.scheduledBy || j.routine)
  const chosen = c.sourceId ? await kit.detail(c.sourceId, signal, background) : undefined
  const prep =
    meetingBrief(c.text) &&
    !c.attachments?.length &&
    !c.artifact &&
    !c.past &&
    !j.reference &&
    (!chosen || chosen.kind === 'event') &&
    (j.mode === 'answer' || (j.mode === 'artifact' && c.kind === 'document'))
  if (chosen && (j.goalThread || (!related.test(c.text) && !prep))) return { ...none, items: [chosen] }
  const available = new Set(kit.list().flatMap((source) => source.sources))
  if (!available.size)
    return { ...none, items: chosen ? [chosen] : [], meeting: prep && !chosen ? 'none' : undefined }
  const work = workKinds(c.text)
  const scope = accounts(c.text)
  const meeting = chosen?.kind === 'event'
  const kinds: SourceKind[] = []
  const subject = requestText(c.text)
  const extra = (pattern: RegExp) => pattern.test(subject)
  if (
    brief ||
    prep ||
    scope.calendly ||
    (work.length ? extra(/\b(?:calendar|my meetings?|my agenda)\b/i) : extra(event))
  )
    kinds.push('event')
  if (
    brief ||
    prep ||
    scope.googleMail ||
    scope.outlookMail ||
    (work.length ? extra(/\b(?:inbox|e-?mails?|mail)\b/i) : extra(mail)) ||
    (meeting && /related (?:material|sources|context)/i.test(c.text))
  )
    kinds.push('mail')
  if (
    brief ||
    prep ||
    (work.length || scope.explicit ? extra(/\b(?:drive|my files?|my documents?|local files?)\b/i) : extra(file)) ||
    (meeting && /related (?:material|sources|context)/i.test(c.text))
  )
    kinds.push('file')
  if (brief || (!work.length && !scope.explicit && extra(reminder))) kinds.push('reminder')
  if (
    brief ||
    prep ||
    (!work.length && /\b(?:across|all|my) (?:my |the )?connected (?:apps?|sources?)\b/i.test(c.text))
  )
    kinds.push(...workSources)
  else kinds.push(...work)
  if (!kinds.length && !scope.explicit) kinds.push('mail', 'event', 'file', 'reminder')
  const query = brief || prep ? '' : work.length || scope.explicit ? workQuery(c.text) : queryFor(c.text)
  const automatic = (kind: SourceKind) =>
    background ||
    (prep && (kind === 'mail' || kind === 'event') && !scope.outlook && !(kind === 'event' && scope.calendly)) ||
    (prep && workSources.some((k) => k === kind) && !work.some((k) => k === kind))
  const companies = /\bcompan(?:y|ies)\b/i.test(subject)
  const deals = /\bdeals?\b/i.test(subject)
  const hubspotType = work.includes('record') && companies !== deals ? (companies ? 'company' : 'deal') : undefined
  const now = Date.now()
  const results: SearchResult[] = []
  const fetchKind = async (kind: SourceKind, term: string) => {
    if (brief && mailAlreadyRead && kind === 'mail') return none
    if (!available.has(kind)) return none
    const dateBound =
      kind === 'event' ||
      (!brief &&
        /\b(?:today|tomorrow|yesterday|last week|this week|next week)\b/i.test(c.text) &&
        !meeting &&
        !event.test(c.text))
    const options: SearchOptions = {
      ...(dateBound ? lookupWindow(c.text, zone, now, brief) : {}),
      ...(kind === 'record' && hubspotType ? { hubspotType } : {}),
      kind,
      signal,
      background: automatic(kind),
      timeZone: zone,
      ...(brief && kind === 'mail' && includeSent && { includeSent: true }),
      limit: brief ? (kind === 'mail' && includeSent ? 14 : 8) : prep && kind === 'event' ? 40 : 10,
    }
    const providers = brief ? [undefined] : scope.providers(kind)
    const results = await Promise.all(
      providers.map((provider) => {
        const restricted = provider ? { ...options, provider } : options
        return term || (kind === 'record' && !automatic(kind) && !/\b(?:recent|updated|latest)\b/i.test(c.text))
          ? kit.search(term, restricted)
          : kit.recent(restricted)
      }),
    )
    return {
      items: results.flatMap((r) => r.items),
      errors: results.flatMap((r) => r.errors),
      truncated: results.some((r) => r.truncated),
    }
  }
  // For a pre-read, ground related searches in the actual meeting, not the
  // nearest unrelated records in the inbox. Keep the event first for citations.
  const preRead =
    prep ||
    (!brief &&
      kinds.includes('event') &&
      kinds.some((k) => k === 'mail' || k === 'file') &&
      /\b(?:prepare|pre[- ]?read|brief|related|for (?:the|my) meeting|meeting prep)\b/i.test(c.text))
  let focus = meeting ? chosen : undefined
  if (preRead && !focus) {
    const events = await fetchKind('event', query)
    const words = topicWords(c.text).map((t) => t.toLowerCase())
    if (prep) {
      const matches = meetingCandidates(events.items, c.text, zone, now)
      if (matches.length !== 1)
        return {
          ...events,
          items: matches.slice(0, 10),
          truncated: events.truncated || matches.length > 10,
          meeting: matches.length ? 'choose' : 'none',
        }
      focus = matches[0]
    } else
      focus =
        events.items.find((item) => words.some((t) => item.title.toLowerCase().includes(t))) ??
        (events.items.length === 1 ? events.items[0] : undefined)
    results.push({ ...events, items: focus ? [focus] : events.items })
  }
  const searchTerms = focus ? topicWords(focus.title) : []
  const requested = kinds.filter(
    (kind) =>
      !(kind === 'event' && (meeting || preRead)) &&
      (!chosen || kind !== chosen.kind || /\b(?:other|more|also|compare)\b/i.test(c.text)),
  )
  const rest = await Promise.all(
    requested.map(async (kind) => {
      if (preRead && (!focus || !searchTerms.length) && !query) return none
      const term = focus && searchTerms.length ? searchTerms.join(' ') : query
      const result = await fetchKind(kind, term)
      if (result.items.length || result.errors.length || searchTerms.length < 2) return result
      return fetchKind(kind, searchTerms[0])
    }),
  )
  results.push(...rest)
  const rows = [...(chosen ? [chosen] : []), ...results.flatMap((r) => r.items)].filter(
    (item) => item.kind !== 'tool',
  )
  const distinct = (rows: SourceItem[]) => [...new Map(rows.map((item) => [item.id, item])).values()]
  const items = distinct(rows)
  const errors = results.flatMap((r) => r.errors)
  if (!brief && items.length > 0) {
    const priority = distinct([
      ...(chosen ? [chosen] : []),
      ...results.flatMap((r) => r.items.slice(0, 1)),
      ...items,
    ]).slice(0, 4)
    const detailed = await Promise.all(
      priority.map(async (item) => {
        if (item.id === chosen?.id) return chosen
        try {
          return await kit.detail(item.id, signal, automatic(item.kind))
        } catch {
          signal.throwIfAborted()
          errors.push({ connectorId: item.connectorId, message: 'Source details unavailable.' })
          return item
        }
      }),
    )
    items.splice(0, items.length, ...detailed, ...items.filter((i) => !detailed.some((d) => d.id === i.id)))
  }
  const connected = new Map(kit.list().map((c) => [c.id, c]))
  const current = items.filter((item) => {
    const source = connected.get(item.connectorId)
    return (
      source &&
      ((!background && item.id === chosen?.id) || !automatic(item.kind) || !source.work || source.work.briefs)
    )
  })
  return {
    items: current,
    errors,
    truncated: current.length < items.length || results.some((r) => r.truncated),
    ...(!background &&
      !chosen &&
      !current.length &&
      requested.length === 1 &&
      requested[0] === 'reminder' &&
      /\b(?:apple|icloud|mac(?:os)?|iphone) reminders?\b/i.test(subject) && { emptyReminders: true }),
    ...(prep && focus && { meeting: 'ready' as const }),
  }
}
