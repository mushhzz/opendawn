import { type Package, relationships, xml } from './archive.ts'
import { check, MAX_EDITABLE, TextBuffer, tooLong } from './limits.ts'

const invalid = 'This workbook contains invalid cell references.'
function field(text: string) {
  return /[\t\r\n"]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text
}
function sharedStrings(files: Package) {
  const strings: string[] = []
  let item: string | undefined
  let phonetic = false
  xml(files.get('xl/sharedStrings.xml'), {
    open(tag) {
      if (tag === 'si') item = ''
      if (tag === 'rPh') phonetic = true
    },
    text(text, parent) {
      if (parent === 't' && item !== undefined && !phonetic) item += text
    },
    close(tag) {
      if (tag === 'si') {
        strings.push(item ?? '')
        item = undefined
      }
      if (tag === 'rPh') phonetic = false
    },
  })
  return strings
}

type DateType = 'date' | 'time' | 'dateTime'
function dateStyles(files: Package, editable = false) {
  const formats = new Map<number, DateType | 'percent'>()
  if (editable) for (const n of [9, 10]) formats.set(n, 'percent')
  for (const n of [14, 15, 16, 17, 27, 28, 29, 30, 31, 34, 35, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58])
    formats.set(n, 'date')
  for (const n of [18, 19, 20, 21, 32, 33, 45, 47]) formats.set(n, 'time')
  formats.set(22, 'dateTime')
  const styles: (DateType | 'percent' | undefined)[] = []
  let cellStyles = false
  xml(files.get('xl/styles.xml'), {
    open(tag, a) {
      if (tag === 'numFmt') {
        const code = (a.formatCode || '').toLowerCase().replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '')
        const date = /y|d/.test(code),
          time = /h|s/.test(code)
        if (editable && code.includes('%')) formats.set(Number(a.numFmtId), 'percent')
        else if (date || time) formats.set(Number(a.numFmtId), date ? (time ? 'dateTime' : 'date') : 'time')
      }
      if (tag === 'cellXfs') cellStyles = true
      if (cellStyles && tag === 'xf') styles.push(formats.get(Number(a.numFmtId)))
    },
    close(tag) {
      if (tag === 'cellXfs') cellStyles = false
    },
  })
  return styles
}

function excelDate(raw: string, date1904: boolean, kind: DateType) {
  const serial = Number(raw)
  if (!Number.isFinite(serial) || serial < 0 || serial >= 2_958_466) return raw
  // Excel includes a nonexistent 1900-02-29 between serials 59 and 61.
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, serial < 60 ? 31 : 30)
  const iso = new Date(epoch + Math.round(serial * 86400) * 1000).toISOString()
  const date = !date1904 && Math.floor(serial) === 60 ? '1900-02-29' : iso.slice(0, 10)
  const time = iso.slice(11, 19)
  return kind === 'date' ? date : kind === 'time' ? time : date + ' ' + time
}

function column(ref: string) {
  const m = /^([A-Za-z]{1,3})[1-9]\d{0,6}$/.exec(ref)
  check(m, invalid)
  let result = 0
  for (const c of m[1].toUpperCase()) result = result * 26 + c.charCodeAt(0) - 64
  check(result <= 16_384, invalid)
  return result
}

function worksheets(files: Package, strict = false) {
  const book = 'xl/workbook.xml'
  const targets = relationships(files, book)
  const candidates = [...files.keys()]
    .filter((k) => k.startsWith('xl/worksheets/'))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
  const sheets = new Map<string, string>()
  let date1904 = false
  let index = 0
  xml(files.get(book), {
    open(tag, a) {
      if (tag === 'workbookPr') date1904 = /^(1|true)$/i.test(a.date1904 || '')
      if (tag !== 'sheet') return
      const path = targets ? targets.get(a['r:id']) : candidates[index]
      index++
      if (a.state && a.state !== 'visible') return
      if (strict)
        check(
          path?.startsWith('xl/worksheets/') && !sheets.has(path),
          'A visible worksheet is missing or duplicated. Choose a complete Excel file.',
        )
      if (path?.startsWith('xl/worksheets/')) sheets.set(path, a.name || 'Sheet ' + index)
    },
  })
  if (!index) candidates.forEach((name, i) => sheets.set(name, 'Sheet' + (i + 1)))
  return { sheets, date1904 }
}

// Indexing uses compact tab-separated text. Editable copies receive the original
// cell values and coordinates, never a reparsed search excerpt or a row marker.
function worksheet(
  bytes: Buffer,
  strings: string[],
  styles: ReturnType<typeof dateStyles>,
  date1904: boolean,
  editable: boolean,
) {
  const table = new TextBuffer()
  const rows: string[][] = []
  let row = 0,
    col = 0,
    explicitRow = false,
    inRow = false,
    visited = false,
    phonetic = false,
    active = false
  let type = '',
    value = '',
    formula = '',
    cached = false,
    hasFormula = false,
    inline = ''
  let style: DateType | 'percent' | undefined
  let calculated = 0,
    unsaved = 0,
    total = 0
  xml(bytes, {
    open(tag, a) {
      if (table.full) return
      if (tag === 'row') {
        const id = a.r ? Number(a.r) : row + 1
        check(Number.isInteger(id) && id >= 1 && id <= 1_048_576, invalid)
        if (editable) check(!inRow && id > row, invalid)
        const gap = id - row - 1
        if (!editable && gap > 0) table.append(gap <= 32 ? '\n'.repeat(gap) : '[Row ' + id + ']\n')
        row = id
        col = 0
        explicitRow = !!a.r
        inRow = true
      } else if (tag === 'c') {
        const position = a.r ? column(a.r) : col + 1
        check(position > col && position <= 16_384, invalid)
        if (editable) {
          check(inRow && !active, invalid)
          if (a.r) {
            const y = Number(a.r.replace(/^[A-Za-z]+/, ''))
            if (!explicitRow && !col && y > row) row = y
            check(y === row && y <= 1_048_576, invalid)
          }
        } else table.append('\t'.repeat(position - col - (col ? 0 : 1)))
        col = position
        active = true
        type = a.t || 'n'
        style = styles[Number(a.s || 0)]
        value = formula = inline = ''
        cached = hasFormula = false
      } else if (tag === 'v' && active) cached = true
      else if (tag === 'f' && active) hasFormula = true
      else if (tag === 'rPh') phonetic = true
    },
    text(text, parent) {
      if (table.full || !active) return
      if (parent === 'v') value += text
      if (parent === 'f') formula += text
      if (parent === 't' && !phonetic) inline += text
    },
    close(tag) {
      if (table.full) return
      if (tag === 'rPh') phonetic = false
      else if (tag === 'c') {
        active = false
        let output: string
        if (editable && hasFormula && (!cached || (!value && type !== 'str'))) {
          check(
            formula.trim(),
            'Some formula cells have no saved result or readable expression. Recalculate the workbook and save it again.',
          )
          output = '=' + formula
          unsaved++
        } else if (type === 's' && value !== '') {
          check(/^\d+$/.test(value.trim()) && Number(value) < strings.length, invalid)
          output = strings[Number(value)]
        } else if (inline || type === 'inlineStr') output = inline
        else if (!cached && formula) output = '=' + formula
        else if (type === 'b' && value) output = value === '1' || value === 'true' ? 'TRUE' : 'FALSE'
        else if (type === 'n' && value && style === 'percent' && Number.isFinite(Number(value) * 100))
          output = Number((Number(value) * 100).toPrecision(15)) + '%'
        else if (type === 'n' && value && style && style !== 'percent') output = excelDate(value, date1904, style)
        else output = value
        if (output) visited = true
        if (!editable) table.append(field(output))
        else {
          if (hasFormula && cached && (value || type === 'str')) calculated++
          if (!output) return
          check(row <= 2000 && col <= 256, 'Select a worksheet with data in the first 2,000 rows and 256 columns.')
          total += output.length
          check(total <= MAX_EDITABLE, tooLong)
          rows[row - 1] ??= []
          rows[row - 1][col - 1] = output
        }
      } else if (tag === 'row') {
        if (!editable) table.append('\n')
        inRow = false
      }
    },
  })
  return { rows, table, visited, calculated, unsaved }
}

export function workbook(files: Package) {
  const result = new TextBuffer()
  const strings = sharedStrings(files)
  const styles = dateStyles(files)
  const { sheets, date1904 } = worksheets(files)
  for (const [name, title] of sheets) {
    const { table, visited } = worksheet(files.get(name)!, strings, styles, date1904, false)
    if (visited) {
      if (result.value) result.append('\n')
      if (sheets.size > 1 || !/^Sheet ?1$/i.test(title)) result.append('Sheet: ' + title + '\n')
      result.append(table.value)
    }
    if (result.full) break
  }
  return result.value
}

export function editableWorksheet(files: Package, index: number) {
  const { sheets, date1904 } = worksheets(files, true)
  check(index < sheets.size, 'Select a visible worksheet in this workbook.')
  const path = [...sheets.keys()][index]
  const { rows, calculated, unsaved } = worksheet(
    files.get(path)!,
    sharedStrings(files),
    dateStyles(files, true),
    date1904,
    true,
  )
  const notes = [
    'This copy includes one visible worksheet. Charts, merged cell layout and workbook formatting are omitted.',
  ]
  if (calculated) notes.push('Formula cells use their last saved results. These values may be out of date.')
  if (unsaved) notes.push('Formulas without saved results are included as text.')
  if (!rows.length) notes.push('This worksheet is empty. The copy starts with a single blank cell.')
  return { rows: rows.length ? rows : [['']], sheets: [...sheets.values()], notes }
}
