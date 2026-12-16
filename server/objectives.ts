import type { Compose } from '../shared/app.ts'

const verb =
  '(?:create|give me|make|generate|put together|draft|prepare|design|build|compile|write|compose|produce|draw|develop|export|save|schedule|arrange|add|book|set up|email|send)'
const starts = new RegExp(
  '^(?:(?:please|first|could you|can you|would you|will you|i need you to|i[’\\x27]d like you to)[, ]+)*' +
    verb +
    '\\b',
  'i',
)
const divide = new RegExp(
  '(?:[,;.]?\\s+(?:and(?:\\s+then)?|then|plus|also|as well as)\\s+|[;.]\\s*|\\s*\\n+\\s*(?:[-*•]|\\d+[.)])?\\s*)(?:also\\s+|separately[, ]+|please\\s+)?(?=' +
    verb +
    '\\b)',
  'gi',
)
const unsupported =
  /\b(?:if|unless|instead of|rather than|do not|don['’]t|never|without|would it|can i|should i|how to|every|daily|hourly|weekly|monthly|remind me)\b|https?:\/\/|[`"“”]|(?:^|\s)['‘][^'\n]+['’](?:\s|[.,!?]|$)/i

/** Conservative split. Each clause must describe a concrete reviewable output.
 * Failing this test always leaves the user's original request intact. */
export function splitObjective(c: Compose, classify: (text: string) => string | undefined): string[] | undefined {
  if (
    c.kind ||
    c.artifact ||
    c.task ||
    c.sourceId ||
    c.browser ||
    c.quote ||
    c.skill ||
    (c.intent && !['chat', 'task'].includes(c.intent))
  )
    return
  const text = c.text.trim().replace(/^(?:(?:1[.)]|[-*•])\s+)/, '')
  if (text.length > 3600 || unsupported.test(text) || !starts.test(text)) return
  let parts = text.split(divide).map((part) =>
    part
      .trim()
      .replace(/[.;,]$/, '')
      .trim(),
  )
  // One shared verb, two well-defined outputs, optionally followed by a shared subject.
  if (parts.length === 1) {
    const noun = text.match(
      /^((?:(?:please|could you|can you) )?(?:create|make|write|prepare|design|draft|produce|build)\s+(?:an? |the )?(?:\d+[- ]slide )?(?:slide deck|deck|presentation|spreadsheet|document|proposal|report|one.pager|project plan|web ?page|website|checklist|memo))\s+(?:and|plus)\s+(?:(?:an?|the) )?(?:separate )?(email(?: draft)?|spreadsheet|deck|presentation|slide deck|document|checklist|memo|report)((?:\s+(?:for|about|on|covering)\s+.{2,240})?)[.!]?$/i,
    )
    if (!noun) return
    const subject = noun[3].replace(/[.!]$/, '')
    parts = [noun[1] + subject, (/^email/i.test(noun[2]) ? 'Draft an email' : 'Create a ' + noun[2]) + subject]
  }
  if (parts.length < 2 || parts.length > 4 || parts.some((part) => part.length < 7 || !starts.test(part))) return
  const modes = parts.map(classify)
  if (modes.some((kind) => !kind) || parts.some((part, i) => parts.indexOf(part) !== i)) return
  return parts
}
