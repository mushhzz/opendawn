import { AppError } from './store.ts'

// A mailing address mentioned in a subject, instruction or body is content.
// Only an explicit address list or an unambiguous original sender may set headers.
const address = /(?<![\w@%+.-])[\w%+.-]{1,64}@[\w.-]{1,250}\.[A-Za-z]{2,63}(?![\w@-])/g
const names = /^(?:[\p{L}\p{M}.'’-]+\s+){0,4}<?$/u
const copies = /^(?:cc|copy|copying)$/i

export function emailRecipients(text: string, sender?: string) {
  return emailRouting(text, sender).recipients
}

export function emailRouting(text: string, sender?: string) {
  const to: string[] = [],
    cc: string[] = []
  const senders = new Set<string>()
  const seen = new Set<string>()
  const header = text
    .replace(/“[^”\n]*”|"[^"\n]*"|‘[^’\n]*’|(?:^|\s)'[^'\n]*'|`[^`\n]*`/gu, ' ')
    // A linked task may say "draft an email about it to Sam". Keep this
    // specific handoff while still treating arbitrary topic text as content.
    .replace(/\b(?:about|regarding)\s+(?:it|this|that|them)\s+(?=to\b)/gi, ' ')
    .split(
      /(?:\b(?:subject|body|saying|says|say|asking|mention|mentioning|including|tell|telling|about|regarding|except|excluding|without|never|instead of|but not|do not|don't|don’t|not)\b(?=[\s:,.!?])|\n\s*\n)/i,
      1,
    )[0]
  let end = 0
  let target: string[] | Set<string> | undefined
  for (const match of header.matchAll(address)) {
    const lead = header.slice(end, match.index)
    end = match.index + match[0].length
    if (/\b(?:bcc|blind copy)\b/i.test(lead))
      throw new AppError('Bcc is unavailable here. Download a draft and add private recipients in your mail app.')
    const role = [...lead.matchAll(/\b(e-?mail(?:\s+for)?|to|cc|copy|copying|from|via)\b\s*:?\s*/gi)].at(-1)
    if (role) {
      const after = lead.slice(role.index + role[0].length)
      if (!names.test(after)) target = undefined
      else if (/^(?:from|via)$/i.test(role[1])) target = senders
      else target = copies.test(role[1]) ? cc : to
    } else if (!/^\s*>?\s*(?:[,;]\s*(?:and\s+)?|and\s+|&\s*)<?$/i.test(lead)) {
      target = undefined
    }
    const key = match[0].toLowerCase()
    if (target instanceof Set) target.add(key)
    else if (target && !seen.has(key)) {
      target.push(match[0])
      seen.add(key)
    }
  }
  const reply = /\b(?:reply|respond)\b/i.test(header)
  if (!to.length && sender && reply) {
    const clean = sender.replace(/"[^"\n]*"/g, ' ')
    const candidates = clean.match(address)
    if (candidates?.length === 1) to.push(candidates[0])
  }
  const extra = cc.filter((value) => !to.some((recipient) => value.toLowerCase() === recipient.toLowerCase()))
  return { recipients: { to, ...(extra.length ? { cc: extra } : {}) }, senders, reply }
}
