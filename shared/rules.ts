import type { Note } from './app.ts'

type Action = 'send_email' | 'create_event'
type Window = 'always' | 'weekends' | 'weekdays' | 'before' | 'after'
export type RuleWindow = { action: Action; when: Window; minutes?: number }
export type RuleCheck = { type: 'send_email' } | { type: 'create_event'; start: string }

/** Only complete, unqualified sentences are eligible for a built-in check.
 * Conditions, exceptions, and quoted instructions remain model guidance.
 * A saved rule never grants permission to perform an action. */
export function ruleWindow(body: string): RuleWindow | undefined {
  const text = body.trim().toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ').replace(/[.!]$/, '')
  const match = text.match(
    /^(?:please )?(?:do not|don't|never) (?:(email(?: anyone)?|send (?:an? |any )?(?:e-?mails?|mail))|(?:schedule|book|create|set up) (?:an? |any )?(?:meetings?|calendar events?|events?))(?: (.+))?$/,
  )
  if (!match) return
  const action: Action = match[1] ? 'send_email' : 'create_event'
  const tail = match[2]
  if (!tail) return { action, when: 'always' }
  const day = tail.match(/^(?:on |during |at )?(?:the )?(weekends?|weekdays?)$/)
  if (day) return { action, when: day[1].startsWith('weekend') ? 'weekends' : 'weekdays' }
  const time = tail.match(/^(before|after) (\d{1,2})(?::([0-5]\d))?(?: ?([ap])\.?m\.?)?$/)
  if (!time) return
  const [, direction, hours, minutes, period] = time
  let hour = Number(hours)
  if (period) {
    if (hour < 1 || hour > 12) return
    hour = (hour % 12) + (period === 'p' ? 12 : 0)
  } else if (!minutes || hour > 23) return // "after 5" could be morning or evening
  return { action, when: direction === 'before' ? 'before' : 'after', minutes: hour * 60 + Number(minutes || 0) }
}

export function explainWindow(rule: RuleWindow, zone: string) {
  const subject = rule.action === 'send_email' ? 'sending through Gmail' : 'creating or moving calendar events'
  const time =
    rule.minutes === undefined
      ? ''
      : String(Math.floor(rule.minutes / 60)).padStart(2, '0') + ':' + String(rule.minutes % 60).padStart(2, '0')
  const suffix =
    rule.when === 'always' ? '' : (time ? ' ' + rule.when + ' ' + time : ' on ' + rule.when) + ' (' + zone + ')'
  return 'Block ' + subject + suffix + '.'
}

function calendarParts(start: string | number, zone: string) {
  const allDay = typeof start === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(start)
  // All-day events name a local date. Do not shift it across a UTC boundary.
  const date = new Date(allDay ? start + 'T12:00:00Z' : start)
  if (!Number.isFinite(date.getTime())) return
  const parts = new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: allDay ? 'UTC' : zone,
  }).formatToParts(date)
  const get = (key: string) => parts.find((f) => f.type === key)?.value
  return {
    weekend: ['Sat', 'Sun'].includes(get('weekday') || ''),
    minutes: allDay ? undefined : Number(get('hour')) * 60 + Number(get('minute')),
  }
}

export function matchingRule(notes: Note[], action: RuleCheck, zone: string, now = Date.now()) {
  let bucket: ReturnType<typeof calendarParts>
  for (const note of notes) {
    if (note.kind !== 'rule' || !note.enabled || !note.enforce) continue
    const rule = ruleWindow(note.body)
    if (!rule || rule.action !== action.type) continue
    if (rule.when === 'always') return note
    bucket ??= calendarParts(action.type === 'send_email' ? now : action.start, zone)
    if (!bucket) continue // The connector validates event dates before approval.
    if ((rule.when === 'weekends' && bucket.weekend) || (rule.when === 'weekdays' && !bucket.weekend)) return note
    if (
      rule.minutes !== undefined &&
      bucket.minutes !== undefined &&
      ((rule.when === 'before' && bucket.minutes < rule.minutes) ||
        (rule.when === 'after' && bucket.minutes > rule.minutes))
    )
      return note
  }
}
