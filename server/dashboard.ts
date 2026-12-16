import { readTable } from './table-answer.ts'
import { AppError, short } from './store.ts'
import { interactions, style } from './dashboard-template.ts'

function escape(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

function value(amount: number, unit: string) {
  const formatted = (unit === '%' ? amount * 100 : amount).toLocaleString('en-US', {
    maximumSignificantDigits: 12,
  })
  return unit === '%' ? formatted + '%' : unit + formatted
}

function mentions(request: string, column: string) {
  const words = (s: string) =>
    ' ' +
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim() +
    ' '
  return words(request).includes(words(column))
}

/** A self-contained snapshot. Only pre-escaped text and typed finite
 * numbers enter the document. Nothing from a cell enters the script. */
export function dashboard(request: string, source: string, input: string) {
  const table = readTable(input, true, false)
  if (!table?.numbers.size)
    throw new AppError(
      'I need a rectangular table with unique headers and at least one numeric column. Use one currency per column, fill in blanks and remove subtotal rows.',
    )
  const { columns, rows, numbers, totals } = table
  if (columns.length > 48 || rows.length * columns.length > 25000)
    throw new AppError('Choose up to 48 columns and 25,000 data cells for an interactive dashboard.')
  const custom = request.match(/\b(?:named|called|titled)\s*["“]([^"”\n]{1,90})["”]/i)?.[1]
  const title = short(custom || source.replace(/[-_]+/g, ' ').trim() + ' dashboard', 110)
  const measures = Array.from(numbers.entries())
  const [chosen, metric] = measures.find(([, n]) => mentions(request, n.label)) ?? measures[0]
  const labelIndex = columns.findIndex((_, i) => !numbers.has(i))
  const label = (r: number) => rows[r][labelIndex] || 'Row ' + (r + 1)
  const summaries = columns.flatMap((heading, i) => {
    if (numbers.has(i)) return []
    const options = [...new Set(rows.map((row) => row[i]))]
    if (
      options.length < 2 ||
      options.length > 10 ||
      options.length >= rows.length ||
      options.some((v) => !v || v.length > 60)
    )
      return []
    return [{ heading, i, options }]
  })
  const group = summaries.find((v) => mentions(request, v.heading)) ?? summaries[0]
  const measuresBar = measures.map(
    ([i, { label, unit }]) =>
      `<button type="button" aria-pressed="${i === chosen}" data-unit="${escape(unit)}" data-metric="${i}">${escape(label)}</button>`,
  )
  const ranked = metric.values.map((amount, r) => ({ r, amount })).sort((a, b) => b.amount - a.amount)
  const max = ranked[0],
    min = ranked.at(-1)!
  const bound = Math.max(Math.abs(max.amount), Math.abs(min.amount)) || 1
  const sum = metric.values.reduce((a, b) => a + b, 0)
  const percent = metric.unit === '%'
  if (measures.some(([, n]) => n.values.some((v) => Math.abs(v) > 1e15)))
    throw new AppError('Use smaller amounts to summarize this table accurately.')
  const summaryLabel = percent ? 'Mean (unweighted)' : 'Total'
  const chart = ranked
    .slice(0, 8)
    .map(
      ({ r, amount }) =>
        `<li><span>${escape(label(r))}</span><meter aria-hidden="true" min="0" max="${bound}" value="${Math.abs(amount)}"></meter><strong>${escape(value(amount, metric.unit))}</strong></li>`,
    )
  const head = columns.map(
    (c, i) => `<th scope="col" aria-sort="none"><button type="button" data-sort="${i}">${escape(c)}</button></th>`,
  )
  const records = rows.map(
    (row, r) =>
      '<tr>' +
      row
        .map((v, i) => {
          const n = numbers.get(i)
          return (n ? '<td data-amount="' + n.values[r] + '">' : '<td>') + escape(v) + '</td>'
        })
        .join('') +
      '</tr>',
  )
  const body = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escape(title)}</title>
  <style>${style}</style>
</head>
<body>
  <main>
    <header>
      <div><p class="eyebrow">Data overview</p><h1>${escape(title)}</h1></div>
      <div class="tools"><input type="search" id="search" aria-label="Search all columns" placeholder="Search all columns"><button type="button" id="clear">Reset</button></div>
    </header>
    <div class="choices" role="group" aria-label="Measure"><span>Measure</span>${measuresBar.join('')}</div>
    ${group ? `<div class="choices" role="group" aria-label="Filter by ${escape(group.heading)}" id="groups" data-column="${group.i}"><span>${escape(group.heading)}</span><button type="button" aria-pressed="true">All</button>${group.options.map((v) => '<button type="button" aria-pressed="false">' + escape(v) + '</button>').join('')}</div>` : ''}
    <section class="summary" aria-label="Summary" aria-live="polite">
      <div><span>Records</span><strong id="count">${rows.length}</strong><small id="outof">of ${rows.length}</small></div>
      <div><span id="method">${summaryLabel}</span><strong id="total">${escape(value(percent ? sum / rows.length : sum, metric.unit))}</strong><small id="measure">${escape(metric.label)}</small></div>
      <div><span>Highest</span><strong id="max">${escape(value(max.amount, metric.unit))}</strong><small id="high">${escape(label(max.r))}</small></div>
      <div><span>Lowest</span><strong id="min">${escape(value(min.amount, metric.unit))}</strong><small id="low">${escape(label(min.r))}</small></div>
    </section>
    <section class="panel">
      <h2 id="rank">${escape(metric.label)} by ${escape(columns[labelIndex] || 'row')}</h2>
      <p id="scope">${Math.min(8, rows.length)} highest records · Bar lengths show absolute values</p>
      <ol id="chart">${chart.join('\n')}</ol>
    </section>
    <section class="panel">
      <h2>Records</h2>
      <p>${escape(source)}${totals ? ' · ' + totals + ' labeled total ' + (totals === 1 ? 'row' : 'rows') + ' excluded' : ''}</p>
      <div class="table-scroll" tabindex="0" role="region" aria-label="Data table">
        <table data-label="${labelIndex}">
          <thead><tr>${head.join('')}</tr></thead>
          <tbody>${records.join('\n')}</tbody>
        </table>
      </div>
    </section>
  </main>
  <script>${interactions}</script>
</body>
</html>`
  if (body.length > 900000)
    throw new AppError(
      'This table is too large for a portable web page. Select fewer rows or columns and try again.',
    )
  return { title, body }
}
