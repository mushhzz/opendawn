import type { Artifact } from '../shared/app.ts'
import { csvRows } from '../shared/formats.ts'
import { numberCell, totalRow, valuesOnly } from '../shared/cells.ts'
import { dashboard } from './dashboard.ts'
import { readFile, version } from './files.ts'
import { editableFile } from './files/import.ts'
import { AppError, short, type Job, type Store } from './store.ts'

export function initialChart(text: string, body: string): Artifact['chart'] {
  const style = /\b(?:pie|do(?:ugh)?nut|ring) (?:chart|graph|plot)\b/i.test(text)
    ? 'Donut'
    : /\bline (?:chart|graph|plot)\b|\btime series\b/i.test(text)
      ? 'Line'
      : 'Bar'
  const rows = valuesOnly(csvRows(body))
  const records = rows
    .slice(1)
    .filter((r) => !totalRow(r))
    .slice(0, 200)
  const words = (s: string) =>
    ' ' +
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim() +
    ' '
  const want = words(text)
  const named =
    rows[0]
      ?.slice(1)
      .filter(
        (v, i) => v.trim() && want.includes(words(v)) && records.some((r) => numberCell(r[i + 1] || '') !== null),
      ) || []
  return { style, series: named.length === 1 ? named[0] : undefined }
}

interface LocalFile {
  title: string
  body: string
  chart?: Artifact['chart']
  note?: string
}

/** Directly chart the selected values. An import never asks a model to
 * transcribe data. Transformations and forecasts go through Make as usual. */
async function chart(s: Store, j: Job): Promise<LocalFile | undefined> {
  const c = j.compose
  const page = c.kind === 'page'
  if (page) {
    if (
      !/\bdashboard\b/i.test(c.text) ||
      /\b(?:forecast|predict|map|scatter|stacked|pie chart|line chart|trendline|growth|profit margin|group by|aggregate|only include|exclude|drop column|new column|calculated|currency conversion|login|sign in|export|download|edit(?:able)?|live data|team colors?|dark theme|react|vue|custom css)\b/i.test(
        c.text,
      )
    )
      return
    const data = await selectedTable(s, j)
    if (data) return { ...dashboard(c.text, data.title, data.body), note: data.note }
    return
  }
  if (!/\b(?:chart|graph|plot|visuali[sz]e|visuali[sz]ation)\b/i.test(c.text)) return
  if (
    /\b(?:sort|order by|filter|group by|aggregate|calculate|compute|total by|profit margin|change in|growth|increase|decrease|top \d+|excluding|add|forecast|predict|projected|trendline|average|sum|only include|combine|split|remove|drop|swap|transpose|using a formula|convert to (?:usd|aud|eur))\b/i.test(
      c.text,
    )
  )
    return
  const data = await selectedTable(s, j)
  if (data) return { ...data, title: short(data.title + ' chart', 100), chart: initialChart(c.text, data.body) }
}

async function selectedTable(s: Store, j: Job): Promise<LocalFile | undefined> {
  const c = j.compose
  if (j.reference && !c.attachments?.length) {
    const selected = s.need('artifacts', j.reference.id)
    if (selected.kind !== 'sheet' && selected.kind !== 'data') return
    const body = version(s, selected.id, j.reference.version).body
    return { body, title: selected.title }
  }
  if (!j.reference && c.attachments?.length === 1) {
    const file = readFile(s, c.attachments[0])
    if (!/\.(?:csv|xlsx|tsv)$/i.test(file.meta.name)) return
    const table = await editableFile(file)
    if ((table.sheets?.length ?? 1) > 1)
      throw new AppError('Choose one worksheet with Import a copy, then ask to visualize that sheet.')
    return { title: table.title, body: table.body, note: table.notes.join(' ') }
  }
}

/** A fully enumerated board already supplies its labels and card text.
 * Preserve the exact literal entries, including the names in parentheses. */
function board(text: string): LocalFile | undefined {
  if (
    text.length > 6000 ||
    !/\b(?:exact(?:ly)?|as (?:given|written|listed)|no other (?:cards|tasks)|verbatim)\b/i.test(text)
  )
    return
  const raw = text.replace(/\r/g, '')
  const title = raw.match(
    /\b(?:whiteboard|kanban board|board) (?:titled|named|called) (?:["“]([^"”]{1,96})["”]|([^.:;\n]{1,96}))/i,
  )
  if (!title || !/\b(?:columns?|lists?|lanes?)\b/i.test(text)) return
  const name = (title[1] || title[2]).trim()
  if (!name || /\b(?:with|using|and put|containing)\b/i.test(name) || /\.(?=[\p{L}\p{N}])/u.test(raw)) return
  const matches = [...raw.matchAll(/(?:^|[.;\n]\s*)([\p{L}][\p{L}\p{N} &/-]{0,32}):\s*([^.;\n]+)/gu)]
  if (matches.length < 2 || matches.length > 12) return
  const expected = (
    text.match(/\b(\d+|two|three|four|five|six|seven|eight|nine|ten) (?:columns|lists|lanes)\b/i)?.[1] || ''
  ).toLowerCase()
  if (
    expected &&
    Number(expected || 0) !== matches.length &&
    ['', '', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'].indexOf(expected) !==
      matches.length
  )
    return
  const groups = matches.map((m) => m[1].trim())
  if (
    new Set(groups).size !== matches.length ||
    groups.some((title) => /\b(?:include|following|columns?|with|cards?|tasks?|assign)\b/i.test(title))
  )
    return
  const sections = ['# ' + name]
  for (const match of matches) {
    if (/[.]\d|[["“]|\([^)]*,/.test(match[2])) return
    const cards = match[2].trim().split(/,\s+/)
    if (cards.some((c) => !c.trim() || c.length > 140) || cards.length > 50) return
    sections.push('## ' + match[1].trim() + '\n\n' + cards.map((c) => '- ' + c.trim()).join('\n'))
  }
  return { title: name, body: sections.join('\n\n') }
}

export async function localMake(s: Store, j: Job): Promise<LocalFile | undefined> {
  const c = j.compose
  if (
    j.mode !== 'artifact' ||
    c.artifact ||
    c.skill ||
    c.sourceId ||
    c.past ||
    j.extraContext ||
    c.browser ||
    j.scheduled
  )
    return
  if (c.kind === 'data' || c.kind === 'page') return chart(s, j)
  if (c.kind === 'whiteboard' && !c.attachments?.length && !c.quote && !j.reference) return board(c.text)
}
