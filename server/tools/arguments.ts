import type { Connector, SourceItem } from '../../shared/connectors.ts'
import { record } from '../connectors/common.ts'
import { digest } from './state.ts'

export const fold = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()

// A shorter invented identifier is not evidence. e.g. TEAM-8 must not
// match the prefix of TEAM-80. Treat a sentence-ending period as punctuation.
function mentions(value: string, term: string) {
  const text = fold(value)
  let i = text.indexOf(term)
  while (i !== -1) {
    if (!/[\p{L}\p{N}_-]/u.test(text[i - 1] || '') && !/[\p{L}\p{N}_-]/u.test(text[i + term.length] || ''))
      return true
    i = text.indexOf(term, i + 1)
  }
  return false
}

function inRecords(term: string, records: SourceItem[], receipts: { text: string }[]) {
  return (
    records.some((item) =>
      [item.title, item.snippet, item.body?.slice(0, 3000)].some((v) => v && mentions(v, term)),
    ) || receipts.some((r) => mentions(r.text, term))
  )
}

export function grounded(
  query: string,
  c: Connector,
  text: string,
  records: SourceItem[],
  receipts: { text: string }[],
) {
  if (!query) return true
  const term = fold(query)
  if (!/[\p{L}\p{N}]/u.test(term)) return false
  if (mentions(text, term)) return true
  // Google transmits free text to its provider. Never forward data from
  // another service as a Google query. Work and Outlook filter locally.
  return c.kind !== 'google' && inRecords(term, records, receipts)
}

/** Only propose advertised lookup fields and values the user can trace.
 * Even a plausible tool name and well-formed input still need human review.
 * The signed proposal layer validates required keys, types and enums. */
export function reviewKey(
  target: string,
  tool: string,
  args: Record<string, unknown>,
  schema: Record<string, unknown>,
  text: string,
  records: SourceItem[],
  receipts: { text: string }[],
) {
  function supported(value: unknown, spec: unknown, key: string, depth: number, allowId = true): boolean {
    if (depth > 8 || !record(spec)) return false
    const field = key.replace(/([a-z])([A-Z])/g, '$1_$2')
    // A nested workspace.id or destination.id is still a destination.
    const recordId =
      allowId &&
      !/(?:^|[_-])(?:account|workspace|connector|server|destination|recipient|webhook|token|credential|secret)(?:[_-]|$)/i.test(
        field,
      )
    if (Array.isArray(value))
      return value.length <= 12 && value.every((v) => supported(v, spec.items, key, depth + 1, recordId))
    if (record(value)) {
      const props = spec.properties
      return Object.entries(value).every(
        ([name, v]) =>
          record(props) &&
          Object.hasOwn(props, name) &&
          !/^(?:__proto__|constructor|prototype|action|command|script|headers?|authorization|token|password|secret|callback|recipient|destination|webhook|body|send|post|publish)$/i.test(
            name,
          ) &&
          supported(v, props[name], name, depth + 1, recordId),
      )
    }
    if (typeof value === 'number' && /^(?:first|limit|page_?size|max_?results)$/i.test(key))
      return Number.isInteger(value) && value > 0 && value <= 100
    const term = fold(String(value))
    if (!term || term.length > 200 || /[\p{Cc}\p{Bidi_Control}]/u.test(String(value))) return false
    if (mentions(text, term)) return true
    // A record can fill an identifier field, never a free-text query,
    // URL or destination. Treat teamId, issue_key and id the same way.
    return (
      recordId &&
      /(?:^|[_-])(?:id|ids|identifier|key|uuid|number)$/i.test(field) &&
      /^[#\p{L}\p{N}_.-]{1,96}$/u.test(term) &&
      /[\p{L}\p{N}]/u.test(term) &&
      inRecords(term, records, receipts)
    )
  }
  if (!supported(args, schema, '', 0)) return
  // Ignore casing and extra spaces in search terms for duplicate detection.
  // Keep opaque identifiers and the actual arguments on the review intact.
  const canonical = JSON.stringify(args, (name, value) => {
    if (typeof value === 'string' && /^(?:q|query|search|search_?(?:query|term))$/i.test(name)) return fold(value)
    return record(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value
  })
  return digest([target, tool, canonical])
}
