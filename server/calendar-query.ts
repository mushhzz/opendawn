import { meetingBrief } from './meeting.ts'
import { readWhen, zoned } from './time.ts'

const period =
  /\b(?:today|tomorrow|yesterday|last week|this week|next week|past (?:7|seven) days|past week|next (?:7|seven) days|(?:mon|tues|wednes|thurs|fri|satur|sun)day|\d{4}-\d{2}-\d{2}|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?) \d{1,2})\b/i

export const nextEvent = (text: string) => /\bnext (?:meeting|appointment|event)\b/i.test(text)

/** A plain agenda can be answered accurately and locally without giving the calendar to a model. */
export function agendaRequest(text: string) {
  const q = text
    .trim()
    .replace(/^(?:(?:please|hey opendawn,?) |(?:can|would|could|will) you )+/i, '')
    .replace(/[!?.]+$/, '')
  if (!/\b(?:schedule|calendar|agenda|meetings?|events?|appointments?)\b/i.test(q)) return false
  if (
    !/^(?:what(?:'s|’s| is| are| does| do i have| meetings?| appointments?| events?)|which|are there|show|read|give|list|check|do i have|any|my|today['’]s|tomorrow['’]s|yesterday['’]s)\b/i.test(
      q,
    )
  )
    return false
  if (!/\b(?:my|our|do i have)\b/i.test(q) && !period.test(q)) return false
  // Analysis, filters and changes should still go through the wider planning path.
  const residue = q
    .replace(
      /\b(?:what|are|there|is|any|all|the|a|my|our|me|us|i|do|have|on|of|in|for|with|show|read|give|list|check|which|and|scheduled|booked|schedule|calendar|agenda|meetings?|events?|appointments?|look|like|does|s)\b|['’]/gi,
      ' ',
    )
    .replace(
      /\b(?:this|next|last|past|seven|week|days?|7|today|tomorrow|yesterday|(?:mon|tues|wednes|thurs|fri|satur|sun)day|\d{4}-\d{2}-\d{2}|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?) \d{1,2})\b/gi,
      ' ',
    )
    .trim()
  return !residue && (!/\b(?:last|week|next)\b/i.test(q) || period.test(q) || nextEvent(q))
}

export function lookupWindow(text: string, zone: string, now: number, brief = false) {
  const local = zoned(now, zone)
  let from = local.toPlainDate()
  let days = brief
    ? local.hour >= 14 && !/\btoday\b/i.test(text)
      ? 2
      : 1
    : agendaRequest(text) || meetingBrief(text)
      ? 1
      : 2
  if (!brief || period.test(text)) {
    if ((nextEvent(text) || (meetingBrief(text) && /\b(?:upcoming|next)\b/i.test(text))) && !period.test(text))
      days = 14
    else if (/\b(?:last|next|this) week\b/i.test(text)) {
      from = from
        .subtract({ days: from.dayOfWeek - 1 })
        .add({ weeks: /last week/i.test(text) ? -1 : /next week/i.test(text) ? 1 : 0 })
      days = 7
    } else if (/\b(?:past (?:7|seven) days|past week)\b/i.test(text)) {
      from = from.subtract({ days: 6 })
      days = 7
    } else if (/\bnext (?:7|seven) days\b/i.test(text)) days = 7
    else if (/\byesterday\b/i.test(text)) {
      from = from.subtract({ days: 1 })
      days = 1
    } else if (/\btomorrow\b/i.test(text) && !/\btoday\b/i.test(text)) {
      from = from.add({ days: 1 })
      days = 1
    } else if (/\btoday\b/i.test(text)) days = /\btomorrow\b/i.test(text) ? 2 : 1
    else if (period.test(text)) {
      const when = readWhen(text, zone, now)
      if (when) {
        from = zoned(when.date, zone).toPlainDate()
        days = 1
      }
    }
  }
  return { from: from.toString(), until: from.add({ days }).toString(), timeZone: zone }
}
