/**
 * Cheap checks before saving an answer. They look for contradictions local to
 * cited text, not factual entailment. Treat a warning as a request to verify.
 */
export interface EvidencePage {
  title: string
  text: string
}

const numeric = /\d+(?:\.\d+)?/gu
const ref = /\[(\d{1,4})\](?!\()/g

function clean(value: string) {
  return value
    .normalize('NFKC')
    .replace(/https?:\/\/[^\s<>]+/gi, ' ')
    .replace(/^\s*\d+[.)]\s+/gm, '')
    .replace(/(?<=\d),(?=\d{3}\b)/g, '')
    .replace(ref, ' ')
    .replace(/[*_`]/g, '')
    .toLowerCase()
}
const stop = new Set(
  'a an and are as at be been by can cost costs did do does for from had has have in into is it its may of on or per than that the there these this to was were which will with would year years day days more around about each some such all between after before through where when most times time including'.split(
    ' ',
  ),
)
// A venue can be eight places short or eight people over capacity. Both
// express a headcount and often share the same number in different units.
const aliases: Record<string, string> = {
  people: 'seat',
  person: 'seat',
  persons: 'seat',
  attendee: 'seat',
  attendees: 'seat',
  place: 'seat',
  places: 'seat',
  guest: 'seat',
  guests: 'seat',
  participant: 'seat',
  participants: 'seat',
  litre: 'liter',
  litres: 'liter',
  kilograms: 'kg',
  kilogram: 'kg',
  milligrams: 'mg',
  milligram: 'mg',
  grams: 'g',
  gram: 'g',
  metre: 'm',
  meter: 'm',
  metres: 'm',
  meters: 'm',
  hours: 'hour',
  mins: 'minute',
  minutes: 'minute',
  hrs: 'hour',
  seconds: 'second',
  millilitres: 'ml',
  milliliters: 'ml',
}
const normalize = (s: string) =>
  Object.hasOwn(aliases, s)
    ? aliases[s]
    : s.length > 4 && s.endsWith('s') && !s.endsWith('ss')
      ? s.slice(0, -1)
      : s
const unitWords = new Set(
  'kg g mg ml m km cm mm litre liter pound hour minute second week month year dollar euro percent seat user'.split(
    ' ',
  ),
)

interface Pair {
  amount: string
  name: string
  side: 'before' | 'after' | 'unit' | 'currency'
}
function pairs(body: string) {
  const words = clean(body)
  const claims: Pair[] = []
  for (const m of words.matchAll(numeric)) {
    const after = words.slice(m.index + m[0].length, m.index + m[0].length + 60)
    const before = words.slice(Math.max(0, m.index - 62), m.index)
    // Exclude components of hyphenated dates, time strings and ordinal years.
    if (
      (/^\d{4}$/.test(m[0]) && +m[0] >= 1500 && +m[0] <= 2300) ||
      /(?:\d[-:/]|\p{L})$/u.test(before) ||
      /^(?:[-:/]\d|(?:st|nd|rd|th)\b)/.test(after)
    )
      continue
    const amount = m[0]
    const money = before.match(/([$£€¥])\s*$/)
    if (money) claims.push({ amount, name: money[1], side: 'currency' })
    const tail = after.match(
      /^(?:\s+(?:(?:of (?:them|which|these)|will be|would be|are|were|was|is|being|as|the|a|an)\s+){0,3}|[-– ]+)([\p{L}]{1,35})\b/u,
    )?.[1]
    if (tail && (!stop.has(tail) || unitWords.has(normalize(tail)))) {
      const name = normalize(tail)
      claims.push({ amount, name, side: unitWords.has(name) ? 'unit' : 'after' })
    }
    if (/^\s*%/.test(after)) claims.push({ amount, name: 'percent', side: 'unit' })
    const head = before.match(
      /([\p{L}]{2,35})\s*(?:(?:costs?|at|were|is|was|has|had|takes?|equals?|:|=)\s*)?(?:[$£€¥])?$/u,
    )?.[1]
    if (head && !stop.has(head)) claims.push({ amount, name: normalize(head), side: 'before' })
  }
  return claims
}
/** null means two or more values occur. Index once per source, then
 * look up the small cited set, even for long numeric tables. */
type UniqueValues = Map<string, string | null>
type PairIndex = { labels: UniqueValues; amounts: UniqueValues }
function index(source: Pair[]): PairIndex {
  const labels: UniqueValues = new Map()
  const amounts: UniqueValues = new Map()
  function add(map: UniqueValues, key: string, value: string) {
    if (!map.has(key)) map.set(key, value)
    else if (map.get(key) !== value) map.set(key, null)
  }
  for (const { side, amount, name } of source) {
    add(labels, side + amount, name)
    add(amounts, side + name, amount)
  }
  return { labels, amounts }
}
function only(sources: PairIndex[], which: keyof PairIndex, key: string) {
  let first: string | undefined
  for (const source of sources) {
    const candidate = source[which].get(key)
    if (candidate === undefined) continue
    if (candidate === null || (first !== undefined && candidate !== first)) return
    first = candidate
  }
  return first
}
function categoryConflict(sources: PairIndex[], claim: Pair) {
  const label = only(sources, 'labels', claim.side + claim.amount)
  if (!label || label === claim.name) return
  const expected = only(sources, 'amounts', claim.side + claim.name)
  // A noun could be a paraphrase. Only flag a visible swap or a specific
  // incompatible unit. Common equivalent spellings have been normalized.
  if (expected && expected !== claim.amount) {
    return (
      'Check the pairing of “' +
      claim.name +
      '” with ' +
      claim.amount +
      '. The evidence associates “' +
      claim.name +
      '” with ' +
      expected +
      ' and “' +
      label +
      '” with ' +
      claim.amount +
      '.'
    )
  }
  if (claim.side === 'currency' || (claim.side === 'unit' && !expected)) {
    return (
      'Check the unit for ' +
      claim.amount +
      '. The evidence uses “' +
      label +
      '” where the draft uses “' +
      claim.name +
      '”.'
    )
  }
}
export function evidenceIssues(answer: string, pages: EvidencePage[], question: string, numbered = pages.length) {
  if (!pages.length) return []
  const evidence = pages.map((p) => {
    const material = p.title + '\n' + p.text
    return {
      values: new Set(clean(material).replace(ref, '').match(numeric) || []),
      pairs: index(pairs(p.text)),
      text: material,
    }
  })
  const results = new Set<string>()
  // Each inline marker governs its own sentence. A marker after a period
  // remains attached to the preceding sentence. Adjacent markers form a group.
  const plain = answer
    .slice(0, 65000)
    .replace(/([.!?])\s+((?:\[\d{1,4}\]\s*)+)/g, (_, mark, refs) => ' ' + refs.trim() + mark + ' ')
  // A citation completes its clause. For "A is 9 [1], B is 14 [2]" we
  // must check each pairing separately. A comparison after both markers
  // can legitimately reuse values from either numbered source.
  const scoped = plain.replace(/(?:\[\d{1,4}\][ \t]*)+(?!\()/g, (markers, position: number) => {
    if (
      !/\d/.test(
        plain
          .slice(Math.max(0, position - 300), position)
          .split(/[\n.!?]/)
          .at(-1) || '',
      )
    )
      return markers
    return markers + '\n'
  })
  for (const line of scoped.split(/\n+|(?<=[.!?])\s+(?=[\p{Lu}\d])/u)) {
    if (results.size >= 3) break
    if (!/\d/.test(line) || line.length > 8000) continue
    const refs = [
      ...new Set([...line.matchAll(ref)].map((m) => Number(m[1])).filter((n) => n > 0 && n <= numbered)),
    ]
    const cited = refs.length ? refs.map((n) => evidence[n - 1]) : evidence
    const sentence = clean(line.replace(ref, ''))
    if (refs.length && refs.length < evidence.length) {
      const values = [...new Set(sentence.match(numeric) || [])]
      const ungrounded = values.filter(
        (n) => !cited.some((c) => c.values.has(n)) && evidence.some((c) => c.values.has(n)),
      )
      if (ungrounded.length)
        results.add(
          'The cited source' +
            (refs.length === 1 ? '' : 's') +
            ' ' +
            refs.map((n) => '[' + n + ']').join(' ') +
            (refs.length === 1 ? ' does not contain ' : ' do not contain ') +
            ungrounded.slice(0, 3).join(', ') +
            '. Verify the reference.',
        )
    }
    const local = cited.map((c) => c.pairs)
    for (const pair of pairs(sentence)) {
      const conflict = categoryConflict(local, pair)
      if (conflict) {
        results.add(conflict)
        break
      }
    }
    if (
      /\b(?:in (?:all of )?(?:recorded )?history|ever (?:measured|recorded|observed)|of all time|on record)\b/i.test(
        sentence,
      ) &&
      !/\b(?:in (?:all of )?(?:recorded )?history|ever (?:measured|recorded|observed)|of all time|on record)\b/i.test(
        cited.map((x) => x.text).join(' ') + ' ' + question,
      )
    ) {
      results.add('The excerpts do not establish an all-time record. Preserve the stated period.')
    }
  }
  return [...results].slice(0, 3)
}
