import { calculations, coordinate, formulaErrors, spliceSheet } from '../shared/cells.ts'
import { csvRows, slideBlocks, toCsv } from '../shared/formats.ts'
import { AppError, type Job } from './store.ts'

const position = (value: string, size: number) => {
  const index = /^(last|final)$/i.test(value) ? size - 1 : /^first$/i.test(value) ? 0 : Number(value) - 1
  if (index < 0 || index >= size || !Number.isInteger(index))
    throw new AppError('Choose a slide from 1 to ' + size + '.')
  return index
}

function deck(text: string, body: string) {
  const blocks = slideBlocks(body)
  const simple = text.match(
    /^(delete|drop|remove|duplicate) (?:slide (\d{1,3})|(?:the )?(first|last|final) slide)$/i,
  )
  const move = text.match(/^move slide (\d{1,3}) (before|after|to(?: position)?) (?:slide )?(\d{1,3})$/i)
  const rename = text.match(
    /^(?:rename slide (\d{1,3})|(?:set|change) (?:the )?title (?:of|on) slide (\d{1,3})) to (?:["“]([^"”]{1,160})["”]|([^.;?!\n]{1,90}))$/i,
  )
  if (simple) {
    const index = position(simple[2] || simple[3], blocks.length)
    if (simple[1].toLowerCase() === 'duplicate') {
      if (blocks.length >= 24) throw new AppError('This deck already contains 24 slides.')
      blocks.splice(index + 1, 0, blocks[index])
    } else {
      if (blocks.length <= 1) throw new AppError('Keep at least one slide in this deck.')
      blocks.splice(index, 1)
    }
  } else if (move) {
    const from = position(move[1], blocks.length)
    const target = position(move[3], blocks.length)
    const relation = move[2].toLowerCase()
    if (from === target) return body
    const [current] = blocks.splice(from, 1)
    const index = relation.startsWith('to')
      ? target
      : target - Number(from < target) + Number(relation === 'after')
    blocks.splice(index, 0, current)
  } else if (rename) {
    const value = (rename[3] || rename[4]).trim()
    if (!value || /\band (?:edit|also|add|change|update|move|delete|remove)\b/i.test(value)) return
    const index = position(rename[1] || rename[2], blocks.length)
    blocks[index] = blocks[index].trimStart().replace(/^[^\n]*/, () => '# ' + value)
  } else return
  return blocks.join('\n\n---\n\n')
}

// A unique first-column label plus a header is as precise as a cell address.
// Match the complete phrase so a second instruction never gets dropped.
function namedCell(rows: string[][], phrase: string, value: string, original: string) {
  const key = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()
  const target = key(phrase)
  const headers = rows[0].map(key)
  let match: [number, number] | undefined
  for (let r = 1; r < rows.length; r++) {
    const label = key(rows[r][0] || '')
    if (!label || !target.startsWith(label + ' ')) continue
    const column = target.slice(label.length + 1)
    for (let c = 1; c < headers.length; c++) {
      if (!headers[c] || headers[c] !== column) continue
      if (match) throw new AppError('More than one cell matches. Use a cell address such as B3.')
      match = [r, c]
    }
  }
  if (!match) return
  const [r, c] = match
  if (rows[r][c] === value) return original
  if (rows[r][c]?.startsWith('='))
    throw new AppError('That cell contains a formula. Use its cell address to replace the formula.')
  while (rows[r].length <= c) rows[r].push('')
  rows[r][c] = value
  return toCsv(rows)
}

function table(text: string, body: string) {
  const named = text.match(
    /^(?:change|update|set|edit) (.{1,200}?) (?:to|as|=) ([+-]?\d+(?:\.\d+)?)(?:[.,] (?:keep|leave) (?:everything else|(?:all |every )?other (?:values?|cells?|rows?|columns?)|all [\p{L}\d -]{1,64} and every other (?:value|cell|row|column)) (?:unchanged|as is|the same))?$/iu,
  )
  const set = text.match(
    /^(?:change|update|set|edit) (?:the )?(?:cell )?(\$?[a-z]{1,3}\$?[1-9]\d{0,4}) (?:to|as|=) (.+)$/i,
  )
  const clear = text.match(/^clear (?:the )?(?:cell )?(\$?[a-z]{1,3}\$?[1-9]\d{0,4})$/i)
  const cut = text.match(/^(?:delete|remove|drop) (?:row ([1-9]\d{0,4})|column ([A-Z]{1,3}))$/i)
  const insert = text.match(
    /^insert (?:a |one )?(?:new )?(?:row (before|after|above|below) (?:row )?([1-9]\d{0,4})|column (before|after) (?:column )?([a-z]{1,3}))$/i,
  )
  if (!set && !clear && !cut && !insert && !named) return
  const source = csvRows(body)
  const width = Math.max(0, ...source.map((row) => row.length))
  if (width > 256 || source.length > 2000 || !width)
    throw new AppError('Use the source editor for sheets over 2,000 rows or 256 columns.')
  if (named && !set) return namedCell(source, named[1], named[2], body)
  const rows = source.map((row) => Array.from({ length: width }, (_, i) => row[i] ?? ''))
  if (cut || insert) {
    const row = cut?.[1] || insert?.[2]
    const column = cut?.[2] || insert?.[4]
    const axis = row ? 'row' : 'column'
    const index = row ? Number(row) - 1 : coordinate(column + '1')[1]
    const size = row ? rows.length : width
    if (index >= size) throw new AppError('That ' + axis + ' is outside the current sheet.')
    if (cut && size === 1) throw new AppError('Keep at least one ' + axis + ' in this sheet.')
    if (insert && size >= (row ? 2000 : 256)) throw new AppError('This sheet has reached its ' + axis + ' limit.')
    const offset = insert && /^(after|below)$/i.test(insert[1] || insert[3]) ? 1 : 0
    const next = spliceSheet(rows, axis, index + offset, insert ? 'insert' : 'delete')
    if (next.some((r) => r.some((v) => v.startsWith('=') && v.includes('#REF!'))))
      throw new AppError(
        'That would leave broken cell references. Review the formulas in the sheet before deleting.',
      )
    return toCsv(next)
  }
  const [r, c] = coordinate((set || clear)![1])
  if (r >= rows.length || c >= width)
    throw new AppError('That cell is outside the current sheet. Insert a row or column first.')
  const value = set?.[2].trim() || ''
  const quoted = value.match(/^(?:"([^"]*)"|“([^”]*)”)$/)
  // Interpret only literal numbers, dates, formulas and quoted strings. A
  // free-form request such as “set B2 to the average” still needs inference.
  if (
    value &&
    !quoted &&
    !/^(?:[$€¥£]?[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?|\d{4}-\d{2}-\d{2}|=.{1,512})$/.test(value)
  )
    return
  rows[r][c] = quoted ? (quoted[1] ?? quoted[2]) : value
  if (rows[r][c].startsWith('=')) {
    const issue = calculations(rows).detail(r, c).error
    if (issue) throw new AppError(formulaErrors[issue])
  }
  return toCsv(rows)
}

/** Exact, standalone operations on the version selected at submission do
 * not need to expose the file to a model or reconstruct it from a response. */
export function directEdit(j: Job, body: string) {
  const c = j.compose
  if (
    j.mode !== 'artifact' ||
    !c.artifact ||
    c.attachments?.length ||
    c.sourceId ||
    c.browser ||
    c.past ||
    c.skill ||
    j.reference ||
    j.extraContext
  )
    return
  const text = c.text
    .trim()
    .replace(/^(?:(?:please|now|then|also|and|could you|can you|would you|will you) )+/i, '')
    .replace(/[.!?]$/, '')
    .trim()
  if (c.kind === 'slides') return deck(text, body)
  if (c.kind === 'sheet' || c.kind === 'data') return table(text, body)
  if (c.kind === 'document' || c.kind === 'whiteboard') {
    const swap = text.match(
      /^(?:replace|change) (all (?:occurrences of )?)?["“]([^"”]{1,500})["”] (?:with|to) ["“]([^"”]{0,500})["”](?: (?:in|throughout) (?:this|the|that) (?:document|file|draft|whiteboard|report|memo))?$/i,
    )
    if (!swap) return
    const parts = body.split(swap[2])
    if (parts.length === 1)
      throw new AppError('That exact text isn’t in the current version. Check the spelling and capitalization.')
    if (parts.length > 2 && !swap[1])
      throw new AppError(
        'That text appears several times. Say “replace all” or select the occurrence in the editor.',
      )
    return parts.join(swap[3])
  }
}
