import write, { type Cell } from 'write-excel-file/node'
import { calculations, columnLabel, inputNumber, percentColumn, totalRow } from '../../shared/cells.ts'
import { check } from './limits.ts'

// The writer emits <f> without a cached <v>. Insert the results from our
// validated grid so readers without a calculation engine can open this file.
function cachedResults(values: Map<string, string | number | boolean>) {
  return {
    files: {
      transform: {
        'xl/worksheets/sheet{id}.xml': {
          transform(xml: string) {
            const result = xml.replace(
              /<c r="([A-Z]+\d+)"([^>]*)><f>([^<]*)<\/f><\/c>/g,
              (_, address, attributes, formula) => {
                const value = values.get(address)
                check(value !== undefined, 'Excel could not save this formula result.')
                values.delete(address)
                const type = typeof value === 'boolean' ? ' t="b"' : typeof value === 'string' ? ' t="str"' : ''
                const content = String(typeof value === 'boolean' ? Number(value) : value)
                  .toWellFormed()
                  .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '')
                  .replaceAll('&', '&amp;')
                  .replaceAll('<', '&lt;')
                  .replaceAll('>', '&gt;')
                return (
                  '<c r="' +
                  address +
                  '"' +
                  attributes +
                  type +
                  '><f>' +
                  formula +
                  '</f><v>' +
                  content +
                  '</v></c>'
                )
              },
            )
            check(!values.size, 'Excel could not save all formula results.')
            return result
          },
        },
      },
    },
  }
}

export async function excel(title: string, rows: string[][]) {
  const width = Math.max(1, ...rows.map((row) => row.length))
  check(
    rows.length > 0 && rows.length <= 2000 && width <= 256,
    'Excel export supports up to 2,000 rows and 256 columns.',
  )
  const read = calculations(rows)
  const results = new Map<string, string | number | boolean>()
  const columns = Array.from({ length: width }, (_, index) => ({
    width: Math.min(48, Math.max(13, ...rows.map((_, r) => read(r, index).length + 4))),
  }))
  const sheet =
    title
      .replace(/[\x00-\x1f\\/:*?[\]]/g, ' ')
      .trim()
      .slice(0, 31)
      .toWellFormed()
      .replace(/^'+|'+$/g, '')
      .trim() || 'Sheet1'
  const cells = rows.map((row, r) =>
    row.map((text, c): Cell => {
      check(
        text.length <= 32767,
        'Excel cells can contain at most 32,767 characters. Shorten the long cell and try again.',
      )
      const { value, formula, error } = read.detail(r, c)
      if (error) return error
      if (formula) {
        results.set(columnLabel(c) + (r + 1), value ?? '')
        return { type: 'Formula', value: formula, format: percentColumn(rows[0][c] || '') ? '0.00%' : undefined }
      }
      if (!r)
        return {
          value: text,
          fontWeight: 'bold',
          textColor: '#FFFFFF',
          backgroundColor: '#346451',
          alignVertical: 'center',
          wrap: true,
          height: 24,
        }
      const number = inputNumber(text)
      if (number !== null) {
        const symbol = /[$£¥€]/.exec(text)?.[0]
        if (text.includes('%')) return { value: number, format: '0.00%' }
        if (symbol) return { value: number, format: '"' + symbol + '"#,##0.00' }
        return number
      }
      if (text.includes('\n') || text.length > columns[c].width)
        return { value: text, wrap: true, alignVertical: 'top' }
      return text
    }),
  )
  const filterEnd = rows.length - (totalRow(rows.at(-1)) ? 1 : 0)
  const autoFilter =
    filterEnd > 1 && rows[0].length === width && rows[0].every((name) => name.trim())
      ? { from: { row: 1, column: 1 }, to: { row: filterEnd, column: width } }
      : false
  return write(
    cells,
    { sheet, columns, stickyRowsCount: 1, autoFilter },
    { features: [cachedResults(results)] },
  ).toBuffer()
}
