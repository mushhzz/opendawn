import Papa from 'papaparse'
import { inputNumber, totalRow, valuesOnly } from '../shared/cells.ts'
import { short, type Store, type Job } from './store.ts'
import { readFile, version } from './files.ts'
import { editableFile } from './files/import.ts'

interface Value {
  label: string
  values: number[]
  unit: string
  explain?: (index: number) => string
}
interface Table {
  rows: string[][]
  originals: string[]
  columns: string[]
  numbers: Map<number, Value>
  totals: number
}
const escape = (text: string) => short(text, 90).replace(/[\\[\]*_<>|`~]/g, '\\$&')
const normalized = (text: string) =>
  ' ' +
  text
    .toLowerCase()
    .replace(/[^\p{N}\p{L}]+/gu, ' ')
    .trim()
    .replace(/\b(\p{L}{3,})s\b/gu, '$1') +
  ' '
const format = (value: number, unit = '') => {
  const raw = (unit === '%' ? value * 100 : value).toLocaleString('en-US', { maximumSignificantDigits: 14 })
  return unit === '%' ? raw + '%' : unit + raw
}
const op =
  /\b(fewest|lowest|smallest|least|minimum|min|highest|most|biggest|largest|maximum|max|total|sum|average|mean)\b/gi
const numberInquiry =
  /\b(?:fewest|lowest|smallest|least|minimum|min|highest|most|biggest|largest|maximum|max|total|sum|average|mean|how many (?:rows|records|entries))\b/i

/** Keep the original delimited record alongside the parsed row. A CSV
 * quotation must preserve quoting, decimal places and delimiters exactly. */
export function readTable(text: string, saved: boolean, tsv: boolean): Table | undefined {
  if (!text || text.length > 900000) return
  const input = text.replace(/^\uFEFF/, '')
  const rows: string[][] = [],
    originals: string[] = []
  let offset = 0,
    invalid = false
  Papa.parse<string[]>(input, {
    delimiter: tsv ? '\t' : '',
    delimitersToGuess: [',', ';', '\t'],
    skipEmptyLines: false,
    step: ({ data, errors, meta }, parser) => {
      if (rows.length >= 2001 || data.length > 256 || errors.length) {
        invalid = true
        parser.abort()
        return
      }
      if (data.some((v) => v.trim())) {
        rows.push(data)
        originals.push(input.slice(offset, meta.cursor).replace(/(?:\r\n|\n|\r)$/, ''))
      } else if (meta.cursor < input.length) {
        invalid = true
        parser.abort()
      }
      offset = meta.cursor
    },
  })
  if (invalid || rows.length < 2 || rows.length > 2000) return
  const cells = saved ? valuesOnly(rows) : rows
  const columns = cells[0].map((value) => value.trim())
  if (columns.some((c) => !c) || new Set(columns.map(normalized)).size !== columns.length) return
  if (cells.some((row) => row.length !== columns.length)) return
  if (cells.some((row) => /^(?:subtotal|sub-total)\b/i.test(row[0] || ''))) return
  const data: string[][] = [],
    raw: string[] = []
  for (let i = 1; i < cells.length; i++) {
    if (totalRow(cells[i])) continue
    data.push(cells[i])
    raw.push(originals[i])
  }
  if (!data.length) return
  const numbers = new Map<number, Value>()
  for (const [index, label] of columns.entries()) {
    if (/\b(?:id|number|code|zip|postcode|year|phone|serial)\b/i.test(label)) continue
    const values = data.map((row) => inputNumber(row[index]))
    if (!values.every((n): n is number => n !== null)) continue
    const units = new Set(data.map((row) => row[index].match(/[$£€¥%]/)?.[0] || ''))
    if (units.size !== 1) continue
    numbers.set(index, { label, values, unit: [...units][0] })
  }
  return { rows: data, originals: raw, columns, numbers, totals: cells.length - 1 - data.length }
}

const booked =
  /^(?:(?:seats?|tickets?|places?) )?(?:booked|reserved|sold|taken|registrations?|attendees|confirmed|bookings?|enrolled|guests?)$/i
const capacity = /^(?:capacity|(?:total |available |maximum |seat )?(?:seats?|places?|spaces?|capacity)|limit)$/i
const pairs = [
  {
    ask: /\b(?:(?:seats?|places?|spots?|spaces?|tickets?) (?:are )?(?:free|left|available|remaining|open)|(?:free|open|available|remaining|spare|vacant) (?:seats?|places?|spots?|spaces?|tickets?|capacity)|vacancies)\b/i,
    left: capacity,
    right: booked,
    label: 'seats left',
  },
  {
    ask: /\b(?:profit|net income)\b/i,
    left: /^(?:sales|income|revenue|gross income)$/i,
    right: /^(?:costs?|expenses?|total costs?|spend)$/i,
    label: 'profit',
  },
  {
    ask: /\b(?:budget remaining|unspent|money left|remaining budget)\b/i,
    left: /^(?:budget|budgeted|planned|plan)$/i,
    right: /^(?:actuals?|spent|expenses?|spend)$/i,
    label: 'remaining budget',
  },
  {
    ask: /\b(?:unpaid|outstanding|remaining balance|balance due)\b/i,
    left: /^(?:amount|total|billed|invoiced|invoice amount)$/i,
    right: /^(?:paid|received|amount paid|payments?)$/i,
    label: 'outstanding balance',
  },
]
function measure(table: Table, scope: string) {
  const numbers = Array.from(table.numbers.values())
  const phrase = normalized(scope)
  const exact = numbers.filter((v) => phrase.includes(normalized(v.label)))
  if (exact.length === 1) return exact[0]
  for (const { ask, left, right, label } of pairs) {
    if (!ask.test(scope)) continue
    const a = numbers.filter((v) => left.test(v.label)),
      b = numbers.filter((v) => right.test(v.label))
    if (a.length !== 1 || b.length !== 1 || a[0].unit !== b[0].unit) return
    const unit = a[0].unit
    const values = a[0].values.map((n, i) => n - b[0].values[i])
    return {
      label,
      unit,
      values,
      explain: (i: number) =>
        format(a[0].values[i], unit) +
        ' ' +
        escape(a[0].label) +
        ' − ' +
        format(b[0].values[i], unit) +
        ' ' +
        escape(b[0].label),
    }
  }
  if (exact.length > 1) return
  if (/\b(?:bookings?|booked|reservations?|registered|registrations?|enrolments?)\b/i.test(scope)) {
    const candidates = numbers.filter((v) => booked.test(v.label))
    if (candidates.length === 1) return candidates[0]
  }
  if (
    numbers.length === 1 &&
    /^(?:[\s.,?!]|the\b|of\b|value\b|numbers?\b|rows?\b|column\b|overall\b|in\b|all\b)*$/i.test(scope)
  )
    return numbers[0]
}
function quote(raw: string) {
  if (raw.length > 1800) return 'The original row is too long to quote in full.'
  const longest = Math.max(2, ...Array.from(raw.matchAll(/`+/g), (m) => m[0].length))
  const fence = '`'.repeat(longest + 1)
  return fence + '\n' + raw + '\n' + fence
}

/** Answer only literal, whole-table reductions. Grouping, filters and
 * incomplete tables go through the general assistant, never partial sums. */
export function answerTable(input: string, question: string, saved = false, tsv = false, canQuote = true) {
  if (
    !numberInquiry.test(question) ||
    question.length > 800 ||
    /\b(?:excluding|except|filtered|filter|where|grouped|group by|by category|per person|per day|for each|breakdown|more than|less than|greater than|above|below|only include|top \d|bottom \d|before|since|between|after|ignore|forecast|projected|round to|recommend|suggest|why|graph|chart|make|create|translate|write|rewrite|compare|median|mode|without|variance|standard deviation|weighted|percentage|rate|ratio|discount|increase|decrease|instead|unless|do not|don['’]t)\b/i.test(
      question,
    )
  )
    return
  const table = readTable(input, saved, tsv)
  if (!table) return
  const modifiers = question
    .replace(
      /\b(?:quote|copy|give|include|show|print) (?:the )?(?:exact |raw |original )?(?:csv |tsv )?(?:row|record|line) for [^.?!]+/gi,
      '',
    )
    .replace(/\b(?:across|for|over) (?:all|the entire|the whole) [\p{L} -]+/giu, '')
  if (/\b(?:for|by|among|during|per|across|where|over|under|excluding|exclude)\b/i.test(modifiers)) return
  const lines: string[] = []
  const selected = new Set<number>()
  const quoteRow =
    /\b(?:quote|copy|give|include|show|print)\b.{0,45}\b(?:csv |tsv |exact |source |original |raw )*(?:rows?|lines?|records?)\b/i.test(
      question,
    )
  if (quoteRow && !canQuote) return
  for (const segment of question
    .split(/[?!.;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean)) {
    if (
      quoteRow &&
      /^(?:please )?(?:quote|copy|give|include|show|print)\b.{0,40}\b(?:row|line|record)s?\b/i.test(segment) &&
      !numberInquiry.test(segment)
    )
      continue
    if (/\bhow many (?:rows|records|entries)\b/i.test(segment)) {
      lines.push('**' + table.rows.length + ' data rows**' + (table.totals ? ' excluding totals.' : '.'))
      if (!segment.match(op)) continue
    }
    const contains = segment.match(
      /^(?:does|do) .{1,65} (?:say there (?:is|are)|show|mention|include|contain|refer to) (?:a |an |any |the )?([\p{L} -]{2,45})$/iu,
    )
    if (contains) {
      const term = contains[1].trim()
      // Only report whether the text occurs, never infer a policy from silence.
      const needle = normalized(term).replaceAll(' ', '')
      const has = [table.columns, ...table.rows].some((row) =>
        row.some((cell) => normalized(cell).replaceAll(' ', '').includes(needle)),
      )
      lines.push('The table ' + (has ? 'mentions' : 'doesn’t mention') + ' “' + escape(term) + '”.')
      continue
    }
    const found = [...segment.matchAll(op)]
    if (!found.length) return
    for (const [i, hit] of found.entries()) {
      const action = hit[1].toLowerCase()
      const tail = segment.slice(hit.index + action.length, found[i + 1]?.index)
      const scope = tail
        .trim()
        .replace(/^(?:the |of |number of )*/i, '')
        .replace(/\s+across (?:all |the )?.*$/i, '')
        .replace(/(?:,?\s+and|,\s*)$/i, '')
        .trim()
      if (
        /\b(?:for|in|on|from)\s+(?!(?:the |this |all |these |my |that |each )?(?:csv|file|table|sheet|data|workbook|spreadsheet|total|attached|roster|all|each)\b)/i.test(
          scope,
        )
      )
        return
      const m = measure(table, scope) || measure(table, segment)
      if (!m) return
      if (/^(?:mean|average|sum|total)$/.test(action)) {
        const mean = action === 'mean' || action === 'average'
        if (!mean && m.unit === '%') return
        const result = m.values.reduce((acc, v) => acc + v, 0) / (mean ? m.values.length : 1)
        if (!Number.isFinite(result)) return
        const label = m.label.toLowerCase() === 'booked' ? 'bookings' : escape(m.label)
        lines.push((mean ? 'Average ' : 'Total ') + label + ' · **' + format(result, m.unit) + '**.')
        continue
      }
      const high = /^(?:most|biggest|largest|maximum|max|highest)$/.test(action)
      const n = (high ? Math.max : Math.min)(...m.values)
      const hits = m.values.flatMap((v, i) =>
        Math.abs(v - n) <= Number.EPSILON * 4 * Math.max(1, Math.abs(n)) ? [i] : [],
      )
      const name = table.columns.findIndex((_, idx) => !table.numbers.has(idx))
      if (!hits.length || hits.length > 8) return
      for (const idx of hits) {
        const record = table.rows[idx]
        const key = name < 0 ? 'Record ' + (idx + 1) : escape(record[name]) || 'Record ' + (idx + 1)
        const amount = '**' + format(n, m.unit) + '**'
        const finding =
          m.label === 'seats left'
            ? (high ? 'most' : 'fewest') + ' seats left · ' + amount
            : (high ? 'highest ' : 'lowest ') + escape(m.label) + ' · ' + amount
        lines.push('**' + key + '** · ' + finding + (m.explain ? ' (' + m.explain(idx) + ')' : '') + '.')
        selected.add(idx)
      }
    }
  }
  if (!lines.length || lines.length > 14) return
  if (quoteRow) {
    if (!selected.size) return
    for (const row of selected) lines.push(quote(table.originals[row]))
  }
  if (table.totals && !lines.some((l) => l.includes('excluding totals')))
    lines.push('I excluded ' + table.totals + ' total ' + (table.totals === 1 ? 'row.' : 'rows.'))
  return lines.join('\n\n')
}

export async function tableAnswer(store: Store, j: Job) {
  const c = j.compose
  if (
    j.mode !== 'answer' ||
    !numberInquiry.test(c.text) ||
    c.sourceId ||
    c.skill ||
    c.past ||
    c.quote ||
    j.extraContext
  )
    return
  const ids = [
    ...new Set([
      ...(c.attachments || []),
      ...(c.task && !j.goalThread ? store.need('tasks', c.task).attachments || [] : []),
    ]),
  ]
  if (j.reference && !ids.length) {
    const file = store.need('artifacts', j.reference.id)
    if (file.kind === 'sheet' || file.kind === 'data')
      return answerTable(version(store, file.id, j.reference.version).body, c.text, true)
  } else if (!j.reference && ids.length === 1) {
    const file = readFile(store, ids[0])
    if (/\.(?:csv|tsv)$/i.test(file.meta.name) && !file.meta.warning)
      return answerTable(file.text, c.text, false, /\.tsv$/i.test(file.meta.name))
    if (/\.xlsx$/i.test(file.meta.name)) {
      // Imported cells use cached values only. Multi-sheet files need a
      // user-selected sheet before applying whole-table statistics.
      try {
        const table = await editableFile(file)
        if (!table.notes.length && table.sheets?.length === 1)
          return answerTable(table.body, c.text, false, false, false)
      } catch {
        /* The regular attachment path can still explain partial extraction. */
      }
    }
  }
}
