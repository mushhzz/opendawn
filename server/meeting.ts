import type { SourceItem } from '../shared/connectors.ts'
import { short } from './store.ts'
import { zoned } from './time.ts'

/** Require a request to prepare for an actual meeting. Meeting templates and
 * questions about preparing one should never cause a calendar lookup. */
export function meetingBrief(text: string) {
  const q = text.trim().replace(/^(?:(?:please|hey opendawn,?|could you|can you|would you|will you) )+/i, '')
  if (
    !/\b(?:meeting|appointment|call|interview|demo)\b/i.test(q) ||
    /\b(?:template|sample|example|fictional|hypothetical|don't|don’t|never|do not|without|pretend|mock|avoid|only|instead of)\b/i.test(
      q,
    )
  )
    return false
  const prep =
    /^(?:(?:help (?:me|us) )?(?:prepare|prep)(?: me| us)? for|brief (?:me|us) (?:on|for|before|about)|(?:prepare|create|write|put together|pull together|compile|give me|make|draft|generate)\b.{0,54}\b(?:brief|briefing|pre[- ]?read|agenda|meeting prep))\b/i.test(
      q,
    )
  return (
    prep &&
    /\b(?:(?:my|our|this|that|today['’]s|tomorrow['’]s|next|upcoming) (?:[\p{L}\p{N}:'’&.-]+ ){0,6}(?:appointment|call|meeting|interview|demo)|(?:meeting|appointment|call|demo|interview) (?:with|at|on|tomorrow|today|this afternoon)|(?:before|for|at) (?:the )?\d{1,2}(?::\d{2})?\s*(?:am|pm)\b)/iu.test(
      q,
    )
  )
}

const prepTime =
  /\b(?:(\d{1,2})(?::([0-5]\d))?\s*([ap])\.?m\.?|([01]?\d|2[0-3]):([0-5]\d)|noon|midday|midnight)\b/i
function clock(text: string) {
  const time = prepTime.exec(text)
  if (!time) return
  if (time[1]) {
    if (+time[1] < 1 || +time[1] > 12) return -1
    return ((+time[1] % 12) + (time[3].toLowerCase() === 'p' ? 12 : 0)) * 60 + Number(time[2] || 0)
  }
  if (time[4]) return Number(time[4]) * 60 + Number(time[5])
  return time[0].toLowerCase() === 'midnight' ? 0 : 12 * 60
}
function namedTopic(text: string) {
  const named =
    text.match(/["“]([^”"]{2,80})["”]/)?.[1] ||
    text
      .match(
        /\b(?:meeting|demo|call|interview|appointment) with (?!related\b|the latest\b|my\b|its\b|notes\b|email\b|all\b)([\p{L}\p{N}'’& .-]{2,75})/iu,
      )?.[1]
      ?.split(/\s+(?:at|on|using|with|about|tomorrow|today|and|from|before|next)(?:\s|$)/i)[0] ||
    // A provider before the meeting type is context. Quoted titles and "meeting with" names stay literal.
    text
      .replace(
        /\b(?:(?:apple|google) calendar|(?:outlook|calendly)(?: calendar)?)\s+(?=meeting|demo|call|interview|appointment)\b/gi,
        '',
      )
      .replace(prepTime, ' ')
      .match(
        /\b(?:my|our|the|this|next|upcoming)\s+([\p{L}\p{N}'’& .-]{1,68}?)\s+(?:meeting|demo|call|interview|appointment)\b/iu,
      )?.[1]
  if (
    !named ||
    /\b(?:related|files?|email|notes?|agenda|latest|previous|attached|company|details|context|brief|from)\b/i.test(
      named,
    )
  )
    return []
  return (named.match(/[\p{L}\p{N}]{2,}/gu) || [])
    .map((k) => k.toLowerCase())
    .filter(
      (k) =>
        !/^(?:our|my|this|the|an|upcoming|tomorrow|today|next|that|morning|afternoon|evening|first|last|weekly|daily|monthly|client|team|work|business|company|monday|tuesday|wednesday|thursday|friday|saturday|sunday|review|status|project|with|and|am|pm|on|at)$/i.test(
          k,
        ),
    )
}

/** Select by the requested wall clock in the workspace zone. Only an explicit
 * “next” can break a tie between meetings at different times. */
export function meetingCandidates(items: SourceItem[], text: string, zone: string, now: number) {
  const desired = clock(text)
  const named = namedTopic(text)
  const next = /\b(?:next|upcoming|first)\b/i.test(text)
  const window = /\b(morning|afternoon|evening)\b/i.exec(text)?.[1]?.toLowerCase()
  const start = (i: SourceItem) => Date.parse(i.start || i.date)
  const available = items
    .filter((item) => {
      if (
        item.kind !== 'event' ||
        item.allDay ||
        !(item.start || item.date).includes('T') ||
        !Number.isFinite(start(item))
      )
        return false
      if (next && start(item) < now) return false
      const local = zoned(start(item), zone)
      if (desired !== undefined && local.hour * 60 + local.minute !== desired) return false
      if (
        (window === 'morning' && local.hour >= 12) ||
        (window === 'afternoon' && (local.hour < 12 || local.hour >= 18)) ||
        (window === 'evening' && local.hour < 18)
      )
        return false
      const title = [item.title, ...(item.attendees || [])].join(' ').toLowerCase()
      return named.every((word) => title.includes(word))
    })
    .sort((a, b) => start(a) - start(b))
  if (!available.length) return []
  return next ? available.filter((i) => start(i) === start(available[0])) : available
}

/** Render appointment metadata from the calendar so time-zone conversion
 * and the meeting address never depend on language-model arithmetic. */
export function meetingHeading(item: SourceItem, zone: string) {
  const safe = (text: string) => short(text, 150).replace(/[\\\[\]_*`<>|~]/g, '\\$&')
  const date = new Intl.DateTimeFormat('en-AU', { timeZone: zone, weekday: 'long', day: 'numeric', month: 'long' })
  const time = new Intl.DateTimeFormat('en-AU', {
    timeZone: zone,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  })
  const start = Date.parse(item.start || item.date)
  const end = item.end && Date.parse(item.end)
  const label =
    date.format(start) +
    ' · ' +
    time.format(start) +
    (end && end > start
      ? ' – ' + (date.format(start) !== date.format(end) ? date.format(end) + ' · ' : '') + time.format(end)
      : '')
  return (
    '# ' +
    safe(item.title) +
    '\n\n**' +
    label +
    '** (' +
    zone +
    ')' +
    (item.location ? ' · ' + safe(item.location) : '') +
    ' [1]'
  )
}
