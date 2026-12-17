import { Temporal } from '@js-temporal/polyfill'
import * as chrono from 'chrono-node'
import { weekdays, type Schedule } from '../shared/app.ts'
import { intervalRequest, missingIntervalHours } from './intervals.ts'

export function zoned(ms: number, zone: string) {
  return Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone)
}
type Interval = Extract<Schedule, { type: 'interval' }>

/** End is exclusive. A Friday evening window that crosses midnight belongs
 * to Friday even when the current clock reads Saturday morning. */
export function intervalOpen(schedule: Schedule, zone: string, at: number) {
  if (schedule.type !== 'interval' || (!schedule.days && !schedule.window)) return true
  const local = zoned(at, zone)
  const { window, days } = schedule
  let weekday = local.dayOfWeek % 7
  if (window) {
    const time = local.toPlainTime().toString({ smallestUnit: 'minute' })
    if (window.start < window.end) {
      if (time < window.start || time >= window.end) return false
    } else if (time < window.end) weekday = (weekday + 6) % 7
    else if (time < window.start) return false
  }
  return !days || days.includes(weekday)
}

function nextInterval({ minutes, days, window }: Interval, zone: string, after: number) {
  if (!days && !window) return after + minutes * 60000
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440 || (window && window.start === window.end))
    return null
  const local = zoned(after, zone)
  const midnight = local.toPlainDate()
  const start = Temporal.PlainTime.from(window?.start || '00:00')
  const end = Temporal.PlainTime.from(window?.end || '00:00')
  const overnight = Temporal.PlainTime.compare(end, start) <= 0
  // Anchor to wall time so a late tick cannot shift all later checks.
  // Allow a second week in case the only slot falls in the spring DST gap.
  for (let i = overnight ? -1 : 0; i <= 14; i++) {
    const day = midnight.add({ days: i })
    if (days && !days.includes(day.dayOfWeek % 7)) continue
    const from = day.toPlainDateTime(start)
    const until = (overnight ? day.add({ days: 1 }) : day).toPlainDateTime(end)
    const elapsed = local.toPlainDateTime().since(from, { largestUnit: 'minutes' }).minutes
    const delta =
      Temporal.PlainDateTime.compare(local.toPlainDateTime(), from) < 0
        ? 0
        : (Math.floor(elapsed / minutes) + 1) * minutes
    for (
      let slot = from.add({ minutes: delta });
      Temporal.PlainDateTime.compare(slot, until) < 0;
      slot = slot.add({ minutes })
    ) {
      const instant = slot.toZonedDateTime(zone)
      // Skip nonexistent times and use only the first occurrence in a fold.
      if (instant.epochMilliseconds > after && instant.toPlainDateTime().equals(slot))
        return instant.epochMilliseconds
    }
  }
  return null
}
export function nextDue(schedule: Schedule, zone: string, after = Date.now()): number | null {
  if (schedule.type === 'once') return schedule.at > after ? schedule.at : null
  if (schedule.type === 'interval') return nextInterval(schedule, zone, after)
  const date = zoned(after, zone).toPlainDate()
  if (schedule.type === 'monthly') {
    for (let i = 0; i < 3; i++) {
      const start = date.with({ day: 1 }).add({ months: i })
      const day = schedule.day === 'last' ? start.daysInMonth : Math.min(schedule.day, start.daysInMonth)
      const at = start
        .with({ day })
        .toPlainDateTime(Temporal.PlainTime.from(schedule.time))
        .toZonedDateTime(zone).epochMilliseconds
      if (at > after) return at
    }
    return null
  }
  if (schedule.type === 'fortnightly') {
    const first = Temporal.PlainDate.from(schedule.date)
    const elapsed = first.until(date, { largestUnit: 'day' }).days
    const day = first.add({ days: 14 * Math.max(0, Math.ceil(elapsed / 14)) })
    const local = day.toPlainDateTime(Temporal.PlainTime.from(schedule.time))
    const at = local.toZonedDateTime(zone).epochMilliseconds
    return at > after ? at : local.add({ days: 14 }).toZonedDateTime(zone).epochMilliseconds
  }
  const times = schedule.type === 'weekly' ? [schedule.time] : [...schedule.times].sort()
  for (let i = 0; i <= 7; i++) {
    const day = date.add({ days: i })
    if (schedule.type === 'weekly' && !schedule.days.includes(day.dayOfWeek % 7)) continue
    for (const time of times) {
      const occurrence = day.toPlainDateTime(Temporal.PlainTime.from(time)).toZonedDateTime(zone)
      if (occurrence.epochMilliseconds > after) return occurrence.epochMilliseconds
    }
  }
  return null
}
export const allDays = [0, 1, 2, 3, 4, 5, 6]
export const defaultCheckTimes = ['08:00', '11:00', '14:00', '17:00', '20:00']
export function calendarWindow(zone: string, now = Date.now(), days = 1) {
  const today = zoned(now, zone).toPlainDate()
  return { from: today.toString(), until: today.add({ days }).toString(), timeZone: zone }
}

function reference(zone: string, now: number) {
  return { instant: new Date(now), timezone: zoned(now, zone).offsetNanoseconds / 6e10 }
}
export function readWhen(text: string, zone: string, now = Date.now(), strict = false) {
  const past =
    /\b(?:yesterday|past|ago|last (?:week|month|year|(?:mon|tue|wednes|thurs|fri|satur|sun)day))\b/i.test(text)
  const result = chrono.en.parse(text, reference(zone, now), { forwardDate: !past })[0]
  if (!result) return
  const c = result.start
  const date = Temporal.PlainDateTime.from({
    year: c.get('year')!,
    month: c.get('month')!,
    day: c.get('day')!,
    hour: c.get('hour')!,
    minute: c.get('minute')!,
    second: c.get('second')!,
  })
  const instant = c.isCertain('timezoneOffset')
    ? result.date().getTime()
    : date.toZonedDateTime(zone, { disambiguation: strict ? 'reject' : 'compatible' }).epochMilliseconds
  return {
    date: instant,
    matched: result.text,
    index: result.index,
    timed: c.isCertain('hour'),
    range: !!result.end,
  }
}
export interface ParsedSchedule {
  kind: 'reminder' | 'routine'
  schedule: Schedule
  prompt: string
}

const reminderStart = /^(?:remind me\b|set (?:a |an )?reminder\b|ping me\b|notify me\b)/i
const askPrefix = /^(?:(?:can|could|would|will) you |please |hey opendawn[, ]+)+/i
const scheduleVerb =
  /^(?:tell|send|check|post|make|look|give|write|review|draft|create|read|scan|list|prepare|run|schedule|monitor|summari[sz]e|track|find|alert|report|pull|generate|notify|show|share|at)\b/i
const weekdayNames = weekdays.map((name) => name.toLowerCase())
const weekdayPattern = '(?:' + weekdayNames.join('|') + ')s?'
const dayList = weekdayPattern + '(?:(?:,\\s*(?:and\\s+)?|\\s+(?:and|&)\\s+)' + weekdayPattern + '){0,6}'
const repeatPattern = new RegExp(
  '\\b(?:(?:on\\s+)?(?:the\\s+)?(?:first|last|(?:[1-9]|[12]\\d|3[01])(?:st|nd|rd|th)?)(?:\\s+day)?\\s+of\\s+(?:every|each)\\s+month|' +
    '(?:every|each)\\s+(?:weekdays?|weekends?|days?|mornings?|evenings?|nights?|month|week|(?:other |second )?' +
    dayList +
    ')|' +
    'daily|hourly|weekly|monthly|fortnightly|(?:on\\s+)?(?:' +
    weekdayNames.join('|') +
    ')s|(?:on\\s+)?weekdays|(?:on\\s+)?weekends)\\b',
  'i',
)
const timePattern =
  /\b(?:at\s+)?(?:[0-2]?\d(?::[0-5]\d)?\s*(?:a\.?m\.?|p\.?m\.?)|[0-2]?\d:[0-5]\d|noon|midnight)\b|\bat [0-2]?\d\b/i

export function reminderBody(text: string) {
  const raw = text.trim().replace(askPrefix, '')
  if (!reminderStart.test(raw)) return
  return cleanPrompt(raw)
}
function cleanPrompt(s: string) {
  return s
    .trim()
    .replace(reminderStart, '')
    .replace(/^[\s,:-]*(?:(?:to|for|about|that)\b[\s,:-]*)?/i, '')
    .replace(/\s+(?:at|on|for)\s*$/i, '')
    .trim()
    .replace(/\s+([,.!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .replace(/[,.:]+$/, '')
    .trim()
}
export function parseRoutine(text: string, zone: string, now = Date.now()): ParsedSchedule | undefined {
  const parsed = routineRequest(text, zone, now)
  return parsed && 'schedule' in parsed ? parsed : undefined
}
export function routineRequest(
  text: string,
  zone: string,
  now = Date.now(),
): ParsedSchedule | { issue: string; intervalPrompt?: string } | undefined {
  const raw = text.trim().replace(askPrefix, '')
  const remind = reminderStart.test(raw)
  const repeat = raw.match(repeatPattern)
  const interval = intervalRequest(raw)
  const kind = remind ? 'reminder' : 'routine'
  if (!remind) {
    if (
      (!repeat && !interval) ||
      /^(?:how|when|why|what|is|do|did|explain|stop|cancel|pause|delete|summari[sz]e my routine|show me my)\b/i.test(
        raw,
      )
    )
      return
    if (
      repeat?.index !== 0 &&
      interval?.index !== 0 &&
      !scheduleVerb.test(raw) &&
      !(interval?.schedule && scheduleVerb.test(interval.rest.replace(/^[:, ]+/, '')))
    )
      return
    // “Make a weekly budget” describes a file. “Make a budget weekly” requests a schedule.
    if (repeat && /^(?:weekly|daily|monthly|hourly|fortnightly)$/i.test(repeat[0])) {
      const before = raw.slice(0, repeat.index).trim()
      const after = raw.slice((repeat.index || 0) + repeat[0].length).trim()
      if (
        before &&
        !/^schedule\b/i.test(before) &&
        after &&
        !/^(?:(?:at|on|starting)\b|[.,:!])/i.test(after) &&
        !(
          interval &&
          /^(?:from|between|on|weekdays?|weekends?|work(?:ing)?\s*days?|and|only|during|for|until)\b/i.test(after)
        )
      )
        return
      if (!before && !scheduleVerb.test((interval?.rest ?? after).replace(/^[:, ]+/, '')) && !/^at\b/i.test(after))
        return
    }
    if (/(?:[`"“”]|\b(?:if|unless|without|instead of|do not|don['’]t|example|phrase)\b)/i.test(raw)) return
  }
  if (interval) {
    if (interval.issue) {
      const intervalPrompt = missingIntervalHours(raw)
      return intervalPrompt
        ? {
            issue:
              'Which hours did you mean? Reply with a range like “8 am to 10 pm” or “08:00–22:00”. Nothing is scheduled yet.',
            intervalPrompt,
          }
        : { issue: interval.issue }
    }
    return { kind, schedule: interval.schedule, prompt: cleanPrompt(interval.rest) }
  }
  if (!repeat) {
    if (!remind) return
    const when = readWhen(raw, zone, now)
    if (!when || when.date <= now) return
    return { kind, schedule: { type: 'once', at: when.date }, prompt: cleanPrompt(raw.replace(when.matched, ' ')) }
  }
  const phrase = repeat[0].toLowerCase()
  let rest = raw.replace(repeat[0], ' ')
  if (
    /\bat\s+\d{1,2}:\d{2}/i.test(rest) &&
    !/\bat\s+(?:[01]?\d|2[0-3]):[0-5]\d\b/i.test(rest.replace(/(am|pm)\b/gi, ''))
  )
    return
  const times: string[] = []
  const spec = rest.match(timePattern)
  if (spec) {
    const parsed = readWhen(spec[0], zone, now)
    if (!parsed?.timed) return
    times.push(zoned(parsed.date, zone).toPlainTime().toString({ smallestUnit: 'minute' }))
    const tail = rest.slice((spec.index || 0) + spec[0].length)
    const next = tail.match(
      /^\s*(?:,\s*(?:and\s+)?|and\s+)(?:at\s+)?(\d{1,2}(?::\d\d)?\s*(?:am|pm)|\d{1,2}:\d\d|noon|midnight)\b/i,
    )
    if (next && /^(?:every day|each day|daily)$/.test(phrase)) {
      const second = readWhen(next[1], zone, now)
      if (!second?.timed) return
      times.push(zoned(second.date, zone).toPlainTime().toString({ smallestUnit: 'minute' }))
      rest = rest.replace(spec[0] + next[0], ' ')
    } else rest = rest.replace(spec[0], ' ')
  }
  const time = times[0] || (/evening|night/.test(phrase) ? '18:00' : '08:00')
  const today = zoned(now, zone).toPlainDate()
  if (times.length > 1)
    return { kind, schedule: { type: 'checkin', times: [...new Set(times)].sort() }, prompt: cleanPrompt(rest) }
  if (phrase.includes('month')) {
    const on = rest.match(/\bon (?:the )?(first|last|(?:[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?)(?: day)?\b/i)
    const spec = on?.[1]?.toLowerCase() || phrase
    const day = spec.includes('last')
      ? 'last'
      : spec.includes('first')
        ? 1
        : Number(spec.match(/\d+/)?.[0] || today.day)
    if (on) rest = rest.replace(on[0], ' ')
    return { kind, schedule: { type: 'monthly', day, time }, prompt: cleanPrompt(rest) }
  }
  const on =
    !weekdayNames.some((day) => phrase.includes(day)) && /week|fortnightly/.test(phrase)
      ? rest.match(new RegExp('\\bon\\s+(' + dayList + ')\\b', 'i'))
      : null
  const named = weekdayNames.flatMap((name, i) => ((on?.[0].toLowerCase() || phrase).includes(name) ? [i] : []))
  if (on) rest = rest.replace(on[0], ' ')
  const days = named.length
    ? named
    : phrase.includes('weekday')
      ? [1, 2, 3, 4, 5]
      : phrase.includes('weekend')
        ? [0, 6]
        : /weekly|every week|each week/.test(phrase)
          ? [today.dayOfWeek % 7]
          : allDays
  if (/(?:other|second|fortnightly)/.test(phrase)) {
    if (named.length > 1) return
    const first = nextDue({ type: 'weekly', days: named.length ? named : [today.dayOfWeek % 7], time }, zone, now)
    if (!first) return
    return {
      kind,
      schedule: { type: 'fortnightly', date: zoned(first, zone).toPlainDate().toString(), time },
      prompt: cleanPrompt(rest),
    }
  }
  return { kind, schedule: { type: 'weekly', days, time }, prompt: cleanPrompt(rest) }
}

/** Half-open interval in the workspace time zone. Equal endpoints disable quiet hours. */
export function quietUntil(
  p: Pick<import('../shared/app.ts').Preferences, 'timezone' | 'quietStart' | 'quietEnd'>,
  at = Date.now(),
): number | undefined {
  const { timezone, quietStart: start, quietEnd: end } = p
  if (start === end || !start || !end) return
  const local = zoned(at, timezone)
  const time = local.toPlainTime().toString({ smallestUnit: 'minute' })
  const wrap = start > end
  if (!(wrap ? time >= start || time < end : time >= start && time < end)) return
  const date = local.toPlainDate().add({ days: Number(wrap && time >= start) })
  const until = date.toPlainDateTime(Temporal.PlainTime.from(end))
  const normal = until.toZonedDateTime(timezone).epochMilliseconds
  return normal > at ? normal : until.toZonedDateTime(timezone, { disambiguation: 'later' }).epochMilliseconds
}
