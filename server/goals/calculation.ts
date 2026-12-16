import { answerTable } from '../table-answer.ts'

interface Option {
  name: string
  capacity: number
  cents: number
  currency: string
}

/** A constrained local calculation. Never infer per-person pricing, assume
 * extra places can be bought, or add fees to a quote. All money is in cents. */
export function capacityComparison(text: string) {
  const sizes = [
    ...text.matchAll(
      /\b(?:group|team|party|audience|class|staff|crowd)(?: size)? (?:of |is |with )?(\d{1,6})\b|\b(?:for|need(?:s)?(?: to seat)?|hosting|accommodate|have|expect(?:ing)?) (\d{1,6}) (?:people|attendees|persons|guests|participants|users|employees|students|delegates)\b/gi,
    ),
  ].map((m) => Number(m[1] || m[2]))
  const required = sizes[0]
  if (
    !required ||
    sizes.some((n) => n !== required) ||
    /\b(?:tax|gst|surcharge|discount|deposit|minimum spend|fixed fee|plus fees|per (?:day|week|month|year|night|hour))\b/i.test(
      text,
    )
  )
    return
  const pattern =
    /(?:^|[.;!?\n]\s*|(?:\s+(?:and|while|whereas)\s+)|:\s*)(?:[-*•]\s*)?([\p{L}\d][\p{L}\d&'’-]*(?: [\p{L}\d&'’-]+){0,5}?) (?:has(?: room for)? |fits |seats |holds |takes |can (?:hold|seat|take|accommodate) |supports |offers |accommodates |capacity (?:of )?)(\d{1,6})(?: (?:places|seats|people|attendees|persons|guests|participants|users|employees|students|delegates))?(?:,? (?:and |at |for |with )?(?:costs? |charges? |is |priced at )?|,\s*)([$€£¥])\s*(\d{1,7}(?:\.\d{1,2})?)\s*(?:\/\s*|per |a |each\b)(?:person|seat|guest|student|attendee|user|participant|employee|head|delegate)?(?=$|[\s.,;!?])/giu
  const options: Option[] = []
  for (const m of text.matchAll(pattern)) {
    const name = m[1]
      .replace(/^(?:compare|consider|review|evaluate|choose between|while|and|vs\.?|option:?)\s+/i, '')
      .trim()
    if (!name || /^(?:it|they|he|she|this|we|each|there|the other)\b/i.test(name)) return
    if (!/(\beach|person|seat|guest|student|attendee|user|participant|employee|head|delegate)$/i.test(m[0])) return
    options.push({ name, capacity: Number(m[2]), currency: m[3], cents: Math.round(Number(m[4]) * 100) })
  }
  if (
    options.length < 2 ||
    options.length > 8 ||
    options.some((o) => o.currency !== options[0].currency) ||
    new Set(options.map((o) => o.name.toLowerCase())).size !== options.length ||
    (text.match(/[$€£¥]\s*\d/g) || []).length !== options.length
  )
    return
  const money = (n: number) =>
    options[0].currency +
    (n / 100).toLocaleString('en-US', { minimumFractionDigits: n % 100 ? 2 : 0, maximumFractionDigits: 2 })
  const rows = options.map((o) => ({
    name: o.name,
    capacity: o.capacity,
    price: money(o.cents),
    open: o.capacity - required,
    total: o.capacity >= required ? money(o.cents * required) : undefined,
  }))
  const fit = options.filter((o) => o.capacity >= required).sort((a, b) => a.cents - b.cents)
  const winners = fit.filter((o) => o.cents === fit[0].cents)
  const recommendation = !fit.length
    ? 'None of the listed options has enough capacity for ' + required + '.'
    : winners.map((o) => o.name).join(' and ') +
      (fit.length === 1
        ? ' is the only option that fits '
        : winners.length > 1
          ? ' tie for the lowest listed cost for '
          : ' has the lowest listed cost among options that fit ') +
      required +
      ' people. The group total is ' +
      money(fit[0].cents * required) +
      '.'
  const lines = rows.map(
    (r) =>
      r.name +
      ' has ' +
      r.capacity +
      ' places at ' +
      r.price +
      ' each. ' +
      (r.total
        ? required +
          ' × ' +
          r.price +
          ' = ' +
          r.total +
          '. ' +
          (r.open ? r.open + ' places remain.' : 'Every place is needed.')
        : 'It is ' + -r.open + ' places short. No full-group price is available.'),
  )
  if (options.length === 2 && options[0].cents !== options[1].cents) {
    const [lower, higher] = [...options].sort((a, b) => a.cents - b.cents)
    lines.push(
      higher.name + ' costs ' + money(higher.cents - lower.cents) + ' more per person than ' + lower.name + '.',
    )
  }
  return { required, rows, recommendation, lines, summary: [recommendation, ...lines].join('\n') }
}

export function calculatedFacts(request: string, files: { name: string; text: string; partial: boolean }[]) {
  const summary = capacityComparison(request)
  if (summary) return { summary: summary.summary, comparison: summary }
  if (files.length !== 1 || files[0].partial || !/\.(csv|tsv)$/i.test(files[0].name)) return
  const answer = answerTable(files[0].text, request, false, /\.tsv$/i.test(files[0].name))
  if (answer) return { summary: answer }
}
