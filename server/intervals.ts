import { weekdays, type Schedule } from '../shared/app.ts'

type Interval = Extract<Schedule, { type: 'interval' }>
type Limits = Pick<Interval, 'window' | 'days'>
const cadence =
  /\b(?:hourly|(?:every|each)\s+(?:(\d+)\s*(minutes?|mins?|hours?|hrs?)|(?:one\s+)?(hour|minute)|(?:a\s+)?(half|quarter)(?:\s+of)?(?:\s+an?)?\s+hour))\b/gi
const clock = String.raw`(?:\d{1,2}(?::\d{2})?\s*[ap]\.?m\.?|\d{1,2}:\d{2}|noon|midnight)`
const span = new RegExp(
  String.raw`\b(?:(?:only\s+)?(?:from|between)\s+)?(${clock})\s*(?:to|until|till|through|[-–—]|and)\s*(${clock})(?!\w)`,
  'i',
)
const names = weekdays.map((day) => day.slice(0, 3))
const namedDay = '(?:' + weekdays.concat(names).join('|') + ')s?'
const dayRange = new RegExp(
  String.raw`\b(?:(?:only\s+)?(?:on|every|each)\s+)?(${namedDay})\s*(?:to|through|[-–—])\s*(${namedDay})\b`,
  'i',
)
const daySet = new RegExp(
  String.raw`\b(?:(?:only\s+)?(?:on|every|each)\s+)?(?:weekdays?|weekends?|${namedDay}(?:(?:,\s*(?:and\s+)?|\s+(?:and|&)\s+)${namedDay}){0,6})\b`,
  'i',
)
const dayIndex = (day: string) => names.findIndex((name) => day.toLowerCase().startsWith(name.toLowerCase()))

function clockTime(value: string) {
  const text = value.toLowerCase().replace(/[.\s]/g, '')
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
    } else if (/weekday/i.test(days[0])) limits.days = [1, 2, 3, 4, 5]
    else if (/weekend/i.test(days[0])) limits.days = [0, 6]
    else {
      if (!/\b(?:on|each|every)\b|s$/i.test(days[0])) return
      limits.days = [...new Set((days[0].match(new RegExp(namedDay, 'gi')) || []).map(dayIndex))].sort()
    }
    rest = rest.replace(days[0], ' ').replace(/\s+only(?=[.!?,]*$)/i, '')
  }
  if (
    daySet.test(rest) ||
    /\b(?:utc|gmt|aest|aedt|pst|pdt|cst|cdt|est|edt|mst|mdt|[a-z]+ time|every|each|except|excluding|not|rather than|holidays?)\b/i.test(
      rest,
    ) ||
    /\b(?:until|between|during|except|excluding|after|starting|ending|before|tonight|today|tomorrow|mornings?|evenings?|afternoons?|nights?|daily|weekly|monthly|noon|midnight|weekends?|weekdays?|(?:business|office|work(?:ing)?|waking) hours|(?:this|next) (?:week|month)|for (?:the )?next)\b/i.test(
      rest,
    ) ||
    /\b(?:\d{1,2}:\d{2}|\d+\s*(?:[ap]\.?m\.?|hours?|hrs?|mins?|minutes?|days?|weeks?)|(?:at|from|to|for|till)\s+\d|\d+\s*[-–—]\s*\d+)\b/i.test(
      rest,
    )
  )
    return
  return { limits, rest: rest.trim().replace(/\s+/g, ' ') }
}

export function intervalRequest(text: string) {
  const matches = [...text.matchAll(cadence)]
  if (!matches.length) return
  const [phrase, amount, unit, single, fraction] = matches[0]
  const minutes = amount
    ? Number(amount) * (/^h/i.test(unit) ? 60 : 1)
    : fraction
      ? /half/i.test(fraction)
        ? 30
        : 15
      : single?.toLowerCase() === 'minute'
        ? 1
        : 60
  const parts = intervalLimits(text.replace(phrase, ' '))
  const index = matches[0].index
  if (
    !parts ||
    !minutes ||
    minutes > 10080 ||
    matches.length !== 1 ||
    (minutes > 1440 && (parts.limits.window || parts.limits.days))
  )
    return {
      index,
      issue:
        'What interval and hours should I use? Try “Check my inbox every 15 minutes from 8 am to 6 pm on weekdays.” I haven’t scheduled anything.',
    } as const
  const schedule: Interval = { type: 'interval', minutes, ...parts.limits }
  return { schedule, rest: parts.rest, phrase, index }
}

/** A clock-only reply can complete a missing AM/PM range. Do not retain a
 * partial request with any other unresolved conditions or a second range. */
export function missingIntervalHours(text: string) {
  const ambiguous = /\b(?:from|between)\s+\d{1,2}\s*(?:to|until|and|[-–—])\s*\d{1,2}\b(?![:\d])/i
  if (!ambiguous.test(text)) return
  const instruction = text.replace(ambiguous, ' ').replace(/\s+/g, ' ').trim()
  const result = intervalRequest(instruction)
  if (!result?.schedule || result.schedule.window || !result.rest || result.schedule.minutes > 1440) return
  return instruction
}
