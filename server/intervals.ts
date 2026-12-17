import { weekdays, type Schedule } from '../shared/app.ts'
import { amountNames, countWords } from './number-words.ts'

type Interval = Extract<Schedule, { type: 'interval' }>
type Limits = Pick<Interval, 'window' | 'days'>
const cadence = new RegExp(
  String.raw`\b(?:hourly|(?:every|each)\s+(?:(\d+|(?:${countWords})(?=\s))\s*(minutes?|mins?|hours?|hrs?)|(?:(single|other)\s+)?(hour|minute)|(?:a\s+)?(half|quarter)(?:\s+of)?(?:\s+an?)?\s+hour))\b`,
  'gi',
)
const hourWord = '(?:' + amountNames.slice(1, 13).join('|') + ')'
const hour = String.raw`(?:\d{1,2}|${hourWord})`
const clock = String.raw`(?:(?:\d{1,2}(?::\d{2})?|${hourWord})\s*[ap]\.?m\.?|\d{1,2}:\d{2}|noon|midnight)`
const span = new RegExp(
  String.raw`\b(?:(?:only\s+)?(?:from|between)\s+)?(${clock})\s*(?:to|until|till|through|[-–—]|and)\s*(${clock})(?!\w)`,
  'i',
)
const names = weekdays.map((day) => day.slice(0, 3))
const namedDay = '(?:' + weekdays.concat(names).join('|') + ')s?'
const weekdaysOnly = String.raw`(?:weekdays?|work(?:ing)?\s*days?)`
const dayRange = new RegExp(
  String.raw`\b(?:(?:only\s+)?(?:from|on|every|each)\s+)?(${namedDay})\s*(?:to|through|[-–—])\s*(${namedDay})\b`,
  'i',
)
const daySet = new RegExp(
  String.raw`\b(?:(?:only\s+)?(?:on|every|each|during)\s+)?(?:${weekdaysOnly}|weekends?|${namedDay}(?:(?:,\s*(?:and\s+)?|\s+(?:and|&)\s+)${namedDay}){0,6})\b`,
  'i',
)
// An unrecognized interval must never fall through to a weekly schedule
// just because the same request also mentions a day.
const unclearCadence = new RegExp(
  String.raw`\b(?:every|each)\s+(?!(?:(?:other|second)\s+)?(?:${namedDay}|${weekdaysOnly}|weekends?|days?|months?|weeks?)\b)(?:[\w.,/+]+(?:\s+|[-–—])){0,5}(?:seconds?|secs?|minutes?|mins?|hours?|hrs?)\b`,
  'i',
)
const ambiguous = new RegExp(
  String.raw`\b(?:from|between)\s+${hour}\s*(?:to|until|and|[-–—])\s*${hour}\b(?![:\d]|\s*[ap]\.?m\b)`,
  'i',
)
const remainingHours = new RegExp(
  String.raw`\b(?:${hourWord}\s*[ap]\.?m\.?|(?:at|from|to|till|or)\s+(?:the\s+)?(?:${countWords}|\d+)|${hour}\s*(?:to|[-–—])\s*${hour})\b`,
  'i',
)
const remainingDuration = new RegExp(
  String.raw`\b(?:(?:\d+|${countWords}|an?|half|quarter|few|several|couple of)\s*(?:seconds?|hours?|hrs?|mins?|minutes?|days?|weeks?|months?|years?|times?)|(?:and|or)\s+(?:a\s+)?(?:half|quarter)|for\s+(?:the\s+)?(?:next|rest|remainder|first|last|coming|day|week|month|time being|a while|now))\b`,
  'i',
)
const dayIndex = (day: string) => names.findIndex((name) => day.toLowerCase().startsWith(name.toLowerCase()))

function clockTime(value: string) {
  const text = value
    .toLowerCase()
    .replace(/[.\s]/g, '')
    .replace(/^[a-z]+(?=[ap]m$)/, (word) => String(amountNames.indexOf(word)))
  if (text === 'noon') return '12:00'
  if (text === 'midnight') return '00:00'
  const match = /^(\d{1,2})(?::([0-5]\d))?(am|pm)?$/.exec(text)
  if (!match) return
  let h = Number(match[1])
  if (match[3]) {
    if (h < 1 || h > 12) return
    h = (h % 12) + (match[3] === 'pm' ? 12 : 0)
  }
  if (h > 23) return
  return String(h).padStart(2, '0') + ':' + (match[2] || '00')
}

/** Durations, times and days must come from the current request. Leave
 * partial ranges and multiple cadences for clarification, never silently
 * downgrade a bounded request to an unrestricted interval. */
export function intervalLimits(input: string) {
  let rest = input
  const limits: Limits = {}
  const range = rest.match(span)
  if (range) {
    const start = clockTime(range[1])
    const end = clockTime(range[2])
    if (!start || !end || start === end || (/\band\b/i.test(range[0]) && !/between/i.test(range[0]))) return
    limits.window = { start, end }
    rest = rest.replace(range[0], ' ')
  }
  const consecutive = rest.match(dayRange)
  const days = consecutive || rest.match(daySet)
  if (days) {
    if (consecutive) {
      const first = dayIndex(consecutive[1])
      const last = dayIndex(consecutive[2])
      limits.days = Array.from({ length: ((last - first + 7) % 7) + 1 }, (_, i) => (first + i) % 7).sort()
    } else if (/weekday|work/i.test(days[0])) limits.days = [1, 2, 3, 4, 5]
    else if (/weekend/i.test(days[0])) limits.days = [0, 6]
    else {
      if (!/\b(?:on|each|every)\b|s$/i.test(days[0])) return
      limits.days = [...new Set((days[0].match(new RegExp(namedDay, 'gi')) || []).map(dayIndex))].sort()
    }
    rest = rest.replace(days[0], ' ').replace(/\s+only(?=[.!?,]*$)/i, '')
  }
  if (
    daySet.test(rest) ||
    remainingHours.test(rest) ||
    remainingDuration.test(rest) ||
    /\b(?:utc|gmt|aest|aedt|pst|pdt|cst|cdt|est|edt|mst|mdt|[a-z]+ time|every|each|except|excluding|not|rather than|holidays?)\b/i.test(
      rest,
    ) ||
    /\b(?:until|between|during|except|excluding|after|starting|ending|before|tonight|today|tomorrow|mornings?|evenings?|afternoons?|nights?|daily|weekly|monthly|noon|midnight|weekends?|weekdays?|(?:business|office|work(?:ing)?|waking) hours|(?:this|next) (?:week|month))\b/i.test(
      rest,
    ) ||
    /\b(?:\d{1,2}:\d{2}|\d+\s*[ap]\.?m\.?|(?:at|from|to|for|till)\s+(?:the\s+)?\d+(?:st|nd|rd|th)?|\d+\s*[-–—]\s*\d+)\b/i.test(
      rest,
    )
  )
    return
  return { limits, rest: rest.trim().replace(/\s+/g, ' ') }
}

export function intervalRequest(text: string) {
  const matches = [...text.matchAll(cadence)]
  const issue =
    'What interval and hours should I use? Try “Check my inbox every 15 minutes from 8 am to 6 pm on weekdays.” I haven’t scheduled anything.'
  if (!matches.length) {
    const unclear = unclearCadence.exec(text)
    if (unclear) return { index: unclear.index, issue } as const
    return
  }
  const [phrase, amount, unit, modifier, single, fraction] = matches[0]
  const minutes = amount
    ? (/^\d+$/.test(amount) ? Number(amount) : amountNames.indexOf(amount.toLowerCase().replace('-', ' '))) *
      (/^h/i.test(unit) ? 60 : 1)
    : fraction
      ? /half/i.test(fraction)
        ? 30
        : 15
      : (single?.toLowerCase() === 'minute' ? 1 : 60) * (modifier?.toLowerCase() === 'other' ? 2 : 1)
  const rest = text.replace(phrase, ' ')
  const index = matches[0].index
  if (remainingDuration.test(rest) && /\bfor\b/i.test(rest))
    return {
      index,
      issue:
        'An interval repeats until you pause or delete it. I haven’t scheduled anything. Would you like a recurring time window instead? Include both hours and the interval in your request.',
    } as const
  const parts = intervalLimits(rest)
  if (
    !parts ||
    minutes < 1 ||
    minutes > 10080 ||
    matches.length !== 1 ||
    (minutes > 1440 && (parts.limits.window || parts.limits.days))
  )
    return { index, issue } as const
  const schedule: Interval = { type: 'interval', minutes, ...parts.limits }
  return { schedule, rest: parts.rest, index }
}

/** A clock-only reply can complete a missing AM/PM range. Do not retain a
 * partial request with any other unresolved conditions or a second range. */
export function missingIntervalHours(text: string) {
  if (!ambiguous.test(text)) return
  const instruction = text.replace(ambiguous, ' ').replace(/\s+/g, ' ').trim()
  const result = intervalRequest(instruction)
  if (!result?.schedule || result.schedule.window || !result.rest || result.schedule.minutes > 1440) return
  return instruction
}
