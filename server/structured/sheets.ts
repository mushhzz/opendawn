import { calculations, columnLabel, numberCell, percentColumn, totalRow, valuesOnly } from '../../shared/cells.ts'
import { csvRows, toCsv } from '../../shared/formats.ts'
import { short, type Job } from '../store.ts'
import { label, requireFormat, type GeneratedFile } from './validate.ts'

function key(value: string) {
  return value.toLowerCase().trim().replace(/\s+/g, ' ')
}

// Only bind explicit, simple lists. Free-form facts and calculation requests
// remain model inputs. In particular, do not infer columns from arbitrary prose.
function namedList(text: string, field: 'columns' | 'rows') {
  const pattern =
    field === 'columns'
      ? /\b(?:columns|headers|headings)(?:\s+(?:named|called|for|are|of|as|include|should be))?\s*[:=]?\s+([^.!?;\n]+)/i
      : /\brows\s*(?:(?:for|named|called|are|of)\b|[:=])\s*([^.!?;\n]+)/i
  const phrase =
    pattern.exec(text)?.[1] ??
    (field === 'columns'
      ? /\b(?:with|using|use)\s+([^.!?;\n]{1,180}?)\s+(?:columns|headers)\b/i.exec(text)?.[1]
      : undefined)
  if (!phrase || phrase.length > 4096) return []
  const items = phrase
    .split(
      /\s+(?:and\s+)?(?:with|using|include|including|add|rows|columns|containing|where|filled|leave|keep|use|calculate|show|plus|provide|create|write|compute|then|formula(?:s)?)\b/i,
    )[0]
    .replace(/(?:,\s*|\s+and\s+)(?:and\s+)?(?:a\s+)?(?:grand |annual )?(?:totals|totals? row)$/i, '')
    .split(/\s*,\s*(?:and\s+)?|\s+and\s+/i)
    .map((s) => s.trim().replace(/^["'`]|["'`]$/g, ''))
  if (
    items.length < 2 ||
    items.length > 48 ||
    items.some((s) => !s || s.length > 56 || /[\d$:=|\n]/.test(s) || s.split(/\s+/).length > 6)
  )
    return []
  return items.map((s) => s.charAt(0).toUpperCase() + s.slice(1))
}

// Preserve an explicitly dictated two-column series verbatim. Restrict this
// to a complete trailing list, with no requested calculation or ordering.
function numericSeries(text: string) {
  if (
    /\b(?:sort|order|rank|sum|total|average|aggregate|convert|multiply|round|calculate|growth|increase|decrease|percent|filter|exclude|only|limit|top|bottom)\b/i.test(
      text,
    )
  )
    return
  const parts = text
    .trim()
    .replace(/[.!?]$/, '')
    .split(/[.!?:]\s+|\n\s*\n/)
  if (parts.length < 2) return
  const lines = parts.at(-1)!.split(/,\s*(?:and\s+)?(?=\p{L})|;\s*|\n+|\s+and\s+/iu)
  if (lines.length < 2 || lines.length > 1999) return
  const records: string[][] = []
  for (const line of lines) {
    const pair = /^([\p{L}][\p{L}\p{M}'’ -]{0,55}?)\s+[$€£¥]?(-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)$/u.exec(
      line.trim(),
    )
    if (!pair) return
    records.push([pair[1].trim(), pair[2].replaceAll(',', '')])
  }
  return records
}

// Preserve a complete, explicitly dictated set of two-input financial rows.
// Only bind the series if every amount is accounted for. Otherwise the model
// still has the full request and any approved context to work from.
function financialRows(text: string, requested: string[]) {
  if (text.length > 16000 || /\b(?:sort|rank|filter|exclude|convert|group by|forecast|estimate)\b/i.test(text))
    return
  const budget = /\bbudget(?:ed)?\b/i.test(text) && /\bactuals?\b/i.test(text)
  const profit = /\b(?:sales|revenue|income)\b/i.test(text) && /\b(?:costs?|expenses?)\b/i.test(text)
  if (budget === profit) return
  const first = budget ? /budget(?:ed)?/i : /(?:revenue|sales|income)/i
  const second = budget ? /actuals?/i : /(?:expenses?|costs?)/i
  const names = '(?:' + first.source + '|' + second.source + ')'
  const amount = /[+-]?[$£€¥]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?/.source
  const before = /(?:^|[.;,\n:]|\b(?:with|for|using|and)\s+)\s*(?:and\s+)?/.source
  const label = /([\p{L}][\p{L}\p{M}'’ -]{0,48}?)\s*:?[\t ]+/u.source
  const field = '(?:(' + names + ')\\s*[:=]?\\s*)?(' + amount + ')'
  const pair = new RegExp(
    before +
      label +
      field +
      /(?:\s*[,/|]\s*|\s+(?:and\s+)?)/.source +
      field +
      /(?=\s*(?:[,;.\n]|\band\b|$))/.source,
    'giu',
  )
  const matches = [...text.matchAll(pair)]
  if (
    !matches.length ||
    matches.length > 1998 ||
    matches.length * 2 !== text.match(new RegExp(amount, 'g'))?.length
  )
    return
  const columns = [...requested]
  if (!columns.length)
    columns.push(
      budget ? 'Item' : /\bmonth(?:ly)?\b/i.test(text) ? 'Month' : 'Item',
      budget ? 'Budget' : 'Revenue',
      budget ? 'Actual' : 'Expenses',
    )
  const index = (pattern: RegExp) =>
    columns.findIndex((name) => new RegExp('^' + pattern.source + '(?: amount)?$', 'i').test(name))
  if (index(first) === 0 || index(second) === 0) columns.unshift(budget ? 'Item' : 'Month')
  const left = index(first),
    right = index(second)
  if (left < 0 || right < 0) return
  const rows: string[][] = []
  for (const [, name, a, x, b, y] of matches) {
    if (/\b(?:make|create|build|use|columns?|rows?|with|for|and|using)\b/i.test(name) || !!a !== !!b) return
    if (a && first.test(a) === first.test(b)) return
    if (!a && !requested.length) return
    const reverse = a ? second.test(a) : left > right
    const row = columns.map(() => '')
    row[0] = name.trim()
    row[left] = (reverse ? y : x).replace(/[$£€¥,]/g, '')
    row[right] = (reverse ? x : y).replace(/[$£€¥,]/g, '')
    rows.push(row)
  }
  return { columns, rows }
}

function layout(job: Job, previous?: string) {
  const c = job.compose
  const columns = namedList(c.text, 'columns')
  let labels = namedList(c.text, 'rows')
  const intent = formulaIntent(c.text)
  const examples =
    /\b(?:examples?|samples?|mock|synthetic|demo|fictional|illustrative|estimated?|estimates|suggest|suggested|forecast|populate|random|dummy)\b/i.test(
      c.text,
    )
  const contextual =
    previous ||
    c.attachments?.length ||
    c.quote ||
    c.sourceId ||
    /\b(?:attached|above|previous|earlier|given|listed|based on|assigned to|due on|from my|emails?|calendar|inbox|these|those|our data)\b/i.test(
      c.text,
    )
  const months =
    intent.active &&
    /\b(?:(?:12|twelve)[ -]months?|monthly|each month|january (?:to|through) december)\b/i.test(c.text)
  const hasAmounts = /\d|[$€£¥]/.test(c.text.replace(/\b12[ -]months?\b/gi, ''))
  const template =
    !contextual &&
    !examples &&
    (/\b(?:blank|empty|unfilled)\b/i.test(c.text) ||
      (!hasAmounts &&
        (/\b(?:template|trackers?|tracking|to track)\b/i.test(c.text) || labels.length > 0 || intent.active)))
  if (template && months && !labels.length) {
    labels = 'January February March April May June July August September October November December'.split(' ')
  }
  const records = !contextual && !template && !examples && columns.length === 2 ? numericSeries(c.text) : undefined
  const facts = intent.active && !contextual && !examples && !template ? financialRows(c.text, columns) : undefined
  return { columns, labels, examples, template, records, intent, months, facts }
}

export function sheetGuide(job: Job, previous?: string) {
  const { columns, labels, examples, template, records, intent, facts } = layout(job, previous)
  if (facts)
    return (
      'Return one JSON object with "title" (short sheet name), "columns": ' +
      JSON.stringify(facts.columns) +
      ' and "rows": []. OpenDawn already has all the supplied rows and will calculate the results.'
    )
  return [
    'Return one JSON object with "title" (short sheet name), "columns" (an array of header strings), and "rows" (an array of strings).',
    template
      ? 'Make a blank template. Output only the column headings and row labels. Each row is just a single label. No invented records, sample numbers, owners, dates, amounts or notes. If there are no row labels, return an empty array.'
      : 'Each row is ONE string. Separate its cells with | in the same order as the columns. For example, two rows are ["A|12","B|30"]. Put a single dash - for a missing value. Use raw numbers with no currency signs. No row numbers or ID column unless requested.',
    columns.length
      ? 'Use these headers in order: ' + JSON.stringify(columns) + '.'
      : 'Use descriptive, unique headers.',
    labels.length ? 'Include a first column identifying these rows: ' + JSON.stringify(labels) + '.' : '',
    records ? 'Copy all ' + records.length + ' provided observations in order.' : '',
    examples
      ? 'Label any requested example data or estimates clearly in the title.'
      : 'Record only facts supplied for this request. Leave unknown values blank.',
    intent.active
      ? 'Use one record per row, with one column per input and output. Keep every supplied input. Leave calculated outputs blank for budget variance, profit, margins, quantity times price and total rows. OpenDawn fills those formulas. For other requested formulas use local A1 references with row 1 as headings. Supported functions include SUM, AVERAGE, MIN, MAX, ROUND, COUNT, ABS, IF, IFERROR, SUMIF, COUNTIF, PMT and SUMPRODUCT.'
      : '',
    previous ? 'Return the full updated sheet and preserve unrelated rows, formulas and cells.' : '',
  ]
    .filter(Boolean)
    .join(' ')
}

function cell(value: unknown): string {
  if (value === null) return ''
  requireFormat(
    ['string', 'number', 'boolean'].includes(typeof value),
    'Each table cell must contain plain text or a number.',
  )
  const text = String(value).trim()
  return /^(?:-|–|—|\[blank\]|\[empty\])$/i.test(text) ? '' : text
}

function row(value: unknown, width: number): string[] {
  if (Array.isArray(value)) return value.map(cell)
  requireFormat(typeof value === 'string', 'Each row must be a single string of cells separated by |.')
  const values = value.split('|').map(cell)
  // Some models wrap pipe-separated values in Markdown table borders.
  if (values.length === width + 2 && values[0] === '' && values.at(-1) === '') return values.slice(1, -1)
  return values
}

export function sheet(data: Record<string, unknown>, job: Job, previous?: string): GeneratedFile {
  const title = label(data.title, 'sheet title')
  const { columns: requested, labels, template, records, intent, months, facts } = layout(job, previous)
  requireFormat(
    Array.isArray(data.columns) && data.columns.length > 0 && data.columns.length <= 48,
    'Return between 1 and 48 named columns.',
  )
  requireFormat(Array.isArray(data.rows) && data.rows.length <= 1999, 'Return up to 1,999 rows.')
  let columns = data.columns.map((value) => label(value, 'column heading'))
  let rows = (facts ? [] : data.rows).flatMap((value) => {
    // Some small models put a whole table in one JSON string. Only accept
    // line breaks as row separators if every line has the exact table width.
    if (typeof value === 'string' && columns.length > 1 && /[\r\n]/.test(value)) {
      const lines = value
        .trim()
        .split(/\r?\n|\r/)
        .map((line) => row(line, columns.length))
      if (lines.length > 1 && lines.every((line) => line.length === columns.length)) return lines
    }
    return [row(value, columns.length)]
  })
  requireFormat(rows.length <= 1999, 'Return up to 1,999 rows.')
  if (facts) {
    columns = facts.columns
    rows = facts.rows
  } else if (records) {
    columns = requested
    rows = records
  } else if (template) {
    if (requested.length) columns = [...requested]
    if (
      (labels.length || (intent.active && intent.totals)) &&
      !/^(?:name|id|item|type|category|product|project|task|month|label|vendor|department|team|event|date|stage|description|expense category)\b/i.test(
        columns[0],
      )
    ) {
      columns.unshift(months ? 'Month' : 'Item')
    }
    // Explicit blank templates keep all amounts and personal details empty.
    const rowLabels = labels.length
      ? labels
      : requested.length
        ? []
        : rows.map((r) => r[0]).filter((s) => s && !/^(?:\d+$|=)/.test(s))
    rows = rowLabels.map((value) => [value])
  } else if (requested.length) {
    const order = requested.map((name) => columns.findIndex((col) => key(col) === key(name)))
    if (order.every((i) => i >= 0)) {
      const extras = columns.filter((_, i) => !order.includes(i))
      if (!extras.length || (extras.length === 1 && /^(?:item id|id|#|index|row|row number)$/i.test(extras[0]))) {
        rows = rows.map((row) => {
          requireFormat(row.length <= columns.length, 'A row contains more values than headings.')
          return order.map((i) => row[i] ?? '')
        })
        columns = requested
      }
    }
  }
  requireFormat(
    columns.length <= 48 && new Set(columns.map(key)).size === columns.length,
    'The sheet needs unique column names.',
  )
  const normalized = rows
    .map((values) => {
      requireFormat(values.length <= columns.length, 'A row contains more values than headings.')
      return columns.map((_, i) => values[i] ?? '')
    })
    .filter((values) => values.some(Boolean))
  requireFormat(
    template || normalized.length || requested.length || previous,
    'The sheet has no usable data rows.',
  )
  if (intent.active) applyFormulas(columns, normalized, intent, template)
  else if (previous && !intent.disabled) preserveFormulas(columns, normalized, previous)
  const grid = [columns, ...normalized]
  const body = toCsv(
    intent.disabled
      ? valuesOnly(grid).map((row) => row.map((value) => (value.startsWith('=') ? "'" + value : value)))
      : grid,
  )
  const roundTrip = csvRows(body)
  requireFormat(
    roundTrip.length === normalized.length + 1 && roundTrip.every((entry) => entry.length === columns.length),
    'The generated table could not be saved with a consistent column count.',
  )
  return { title: short(title, 90), body }
}

function formulaIntent(text: string) {
  const disabled =
    /\b(?:(?:no|without|remove|avoid|drop)\s+(?:any\s+)?formulas?|(?:raw\s+)?values? only|static values?)\b/i.test(
      text,
    )
  const totals =
    /\b(?:grand total|totals|total row|row of totals|column totals|sum (?:each|the) columns?|(?:add|include|with|show|and) (?:a )?total(?=[,.;:!?]|$| at the (?:end|bottom)))\b/i.test(
      text,
    ) && !/\b(?:no|without|omit|exclude) (?:a )?(?:grand )?totals?\b/i.test(text)
  const active =
    !disabled &&
    (totals ||
      /\b(?:formulas?|calculat(?:e|ed|ing)|auto[- ]?calculat\w*|compute[ds]?|actual\s*(?:minus|-)\s*budget|budget\s*(?:minus|-)\s*actual)\b/i.test(
        text,
      ))
  return { text, active, disabled, totals }
}

// An ordinary data edit should not turn a subtotal or other result into a fixed
// number. Only restore formulas when rows and columns still have the same identity.
function preserveFormulas(columns: string[], rows: string[][], previous: string) {
  const [head, ...prior] = csvRows(previous)
  if (
    prior.length !== rows.length ||
    !head ||
    head.length !== columns.length ||
    head.some((label, c) => key(label) !== key(columns[c])) ||
    prior.some((row, r) => key(row[0]) !== key(rows[r][0]))
  )
    return
  rows.forEach((row, r) =>
    row.forEach((value, c) => {
      if (prior[r][c]?.startsWith('=') && !value.startsWith('=')) row[c] = prior[r][c]
    }),
  )
}

function applyFormulas(
  columns: string[],
  rows: string[][],
  intent: ReturnType<typeof formulaIntent>,
  template: boolean,
) {
  const { text } = intent
  const heading = (name: string) =>
    key(name)
      .replace(/\s*\([^()]*\)$/, '')
      .replace(/\s+formula$/, '')
      .replace(/[\s%$£¥€]+$/g, '')
  const find = (pattern: RegExp) => columns.findIndex((name) => pattern.test(heading(name)))
  const target = (pattern: RegExp, requested: boolean, name: string) => {
    const existing = find(pattern)
    if (existing >= 0 || !requested) return existing
    requireFormat(columns.length < 48, 'Allow space for the requested formula column.')
    columns.push(name)
    rows.forEach((row) => row.push(''))
    return columns.length - 1
  }
  const budget = find(/^(?:budget(?:ed)?|planned|estimate[ds]?)(?: (?:amount|cost|spend))?$/)
  const actual = find(/^actuals?(?: (?:amount|cost|spend|spent))?$/)
  const revenue = find(/^(?:(?:monthly|total|gross) )?(?:revenue|sales|income)$/)
  const cost = find(/^(?:(?:monthly|total|operating) )?(?:expenses?|costs?|spend|expenditure)$/)
  const quantity = find(/^(?:qty|quantity|units|hours)$/)
  const price = find(/^(?:unit price|price per unit|unit cost|price|hourly rate|rate)$/)
  const calculated = new Map<number, (n: number) => string>()
  const ratios = new Map<number, (n: number) => string>()
  const numbers = new Set<number>()
  const at = (c: number, n: number) => columnLabel(c) + n
  function arithmetic(column: number, left: number, right: number, op: string) {
    if (column < 0) return
    numbers.add(left).add(right).add(column)
    calculated.set(column, (n) => {
      const x = at(left, n),
        y = at(right, n)
      const complete = [left, right].every((c) => numberCell(rows[n - 2][c]) !== null)
      return complete ? '=' + x + op + y : '=IF(COUNT(' + x + ',' + y + ')<2,"",' + x + op + y + ')'
    })
  }
  function ratio(column: number, left: number, right: number, denominator: number) {
    if (column < 0) return
    numbers.add(left).add(right)
    ratios.set(column, (n) => {
      const x = at(left, n),
        y = at(right, n),
        base = at(denominator, n)
      return '=IF(COUNT(' + x + ',' + y + ')<2,"",IFERROR((' + x + '-' + y + ')/' + base + ',""))'
    })
  }
  if (budget >= 0 && actual >= 0) {
    const remaining = /\b(?:remaining|budget\s*(?:minus|-)\s*actual)\b/i.test(text)
    const variance = target(
      /^(?:variance|difference|delta|remaining|remaining budget|balance|over\/under|actual - budget|budget - actual)$/,
      /\b(?:variance|difference|remaining|actual\s*(?:minus|-)\s*budget|budget\s*(?:minus|-)\s*actual)\b/i.test(
        text,
      ),
      remaining ? 'Remaining' : 'Variance',
    )
    const reverse = remaining || /remaining|balance|budget - actual/i.test(columns[variance] || '')
    const left = reverse ? budget : actual,
      right = reverse ? actual : budget
    if (variance >= 0 && percentColumn(columns[variance])) ratio(variance, left, right, budget)
    else arithmetic(variance, left, right, '-')
  }
  if (revenue >= 0 && cost >= 0) {
    const profit = target(
      /^(?:(?:(?:net|gross|monthly|operating) )?(?:profit|earnings|profit\/loss|p&l)|net income)$/,
      /\b(?:profit|net income|earnings|p&l)\b/i.test(text),
      'Profit',
    )
    arithmetic(profit, revenue, cost, '-')
    const margin = target(
      /^(?:(?:profit|gross|net|operating) )?margin(?: percent(?:age)?)?$/,
      /\bmargin\b/i.test(text),
      'Margin %',
    )
    ratio(margin, revenue, cost, revenue)
  }
  if (quantity >= 0 && price >= 0) {
    const amount = target(
      /^(?:line total|total|amount|subtotal|total (?:cost|price)|cost)$/,
      /\b(?:line total|total cost|subtotal|amount|quantity\s*(?:times|[×*])\s*price)\b/i.test(text),
      'Amount',
    )
    arithmetic(amount, quantity, price, '*')
  }
  const previousTotal = totalRow(rows.at(-1)) ? rows.pop() : undefined
  for (const c of numbers) {
    if (calculated.has(c)) continue
    requireFormat(
      rows.every((row) => !row[c] || numberCell(row[c]) !== null || row[c].startsWith('=')),
      'Return only numbers or a single dash for each missing amount in ' +
        columns[c] +
        '. Keep row labels in the first column.',
    )
  }
  if (template && !rows.length && (calculated.size || ratios.size || intent.totals))
    rows.push(columns.map(() => ''))
  rows.forEach((row, index) => {
    if (totalRow(row)) return
    calculated.forEach((make, c) => {
      row[c] = make(index + 2)
    })
    ratios.forEach((make, c) => {
      row[c] = make(index + 2)
    })
  })
  if ((intent.totals || previousTotal) && rows.length) {
    requireFormat(!rows.some(totalRow), 'Return the individual rows with one total at the end.')
    const total = previousTotal || columns.map(() => '')
    columns.forEach((name, c) => {
      if (
        ratios.has(c) ||
        percentColumn(name) ||
        /^(?:id|year|date|code|zip|sku|rate|unit price|unit cost|price|hourly rate|margin)$/i.test(heading(name))
      )
        return
      if (
        numbers.has(c) ||
        rows.some((row) => numberCell(row[c]) !== null) ||
        /^(?:budget|actual|amount|costs?|expenses?|income|revenue|sales|profit|quantity|hours|units)$/i.test(
          heading(name),
        )
      ) {
        const block = at(c, 2) + ':' + at(c, rows.length + 1)
        total[c] =
          template || rows.some((row) => !row[c] || row[c].startsWith('=IF('))
            ? '=IF(COUNT(' + block + ')=0,"",SUM(' + block + '))'
            : '=SUM(' + block + ')'
      }
    })
    ratios.forEach((make, c) => {
      total[c] = make(rows.length + 2)
    })
    if (total.some((value) => value.startsWith('='))) {
      if (!total[0]) total[0] = 'Total'
      rows.push(total)
    } else if (previousTotal) rows.push(previousTotal)
  }
  requireFormat(rows.length <= 1999, 'Allow space for the total row.')
  const read = calculations([columns, ...rows])
  rows.forEach((row, r) =>
    row.forEach((value, c) => {
      if (value.startsWith('='))
        requireFormat(
          !read.detail(r + 1, c).error,
          'Use a supported formula with valid local references in ' + at(c, r + 2) + '.',
        )
    }),
  )
}
