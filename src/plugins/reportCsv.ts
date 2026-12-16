import Papa from 'papaparse'
import { csvByteLimit, csvRowLimit } from '../../shared/invoices.ts'

export async function readReport(file: File) {
  if (!/\.csv$/i.test(file.name)) throw new Error('Choose a file with a .csv extension.')
  if (file.size > csvByteLimit) throw new Error('Choose a CSV up to 1 MiB.')
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
  } catch {
    throw new Error('Couldn’t read this file. Save it as a UTF-8 CSV and try again.')
  }
}

export const reportKey = (raw: string) =>
  raw
    .trim()
    .toLowerCase()
    .replace(/[._*-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

/** Report exports often include a short title and date block above the column names. */
export function reportRows<K extends string>(
  text: string,
  aliases: Record<K, readonly string[]>,
  required: readonly NoInfer<K>[],
  name: string,
) {
  if (new TextEncoder().encode(text).length > csvByteLimit) throw new Error('Choose a CSV up to 1 MiB.')
  if (!text.trim() || text.includes('\0'))
    throw new Error('Choose a UTF-8 report with a header and at least one row.')
  const data = Papa.parse<string[]>(text, { header: false, delimiter: ',', preview: csvRowLimit + 13 })
  if (data.errors.length) throw new Error('Check the report’s quotation marks and comma separators.')
  const records = data.data
  if (data.meta.truncated || records.length > csvRowLimit + 12)
    throw new Error('Export a smaller report with up to 500 rows.')
  if (records.some((r) => r.length > 40)) throw new Error('Export a report with 40 columns or fewer.')
  const keys = Object.keys(aliases) as K[]
  const first = records.slice(0, 11).findIndex((row) => {
    const names = row.map(reportKey)
    return required.every((k) => aliases[k].some((alias) => names.includes(alias)))
  })
  if (first < 0)
    throw new Error('Choose a ' + name + ' CSV with ' + required.map((k) => aliases[k][0]).join(', ') + '.')
  const header = records[first].map(reportKey)
  const index = {} as Record<K, number>
  for (const key of keys) {
    const hits = header.flatMap((value, i) => (aliases[key].includes(value) ? [i] : []))
    if (hits.length > 1) throw new Error('Choose a report with only one ' + aliases[key][0] + ' column.')
    index[key] = hits[0] ?? -1
  }
  const rows = records
    .slice(first + 1)
    .map((values, i) => ({
      row: first + i + 2,
      values,
      get: (key: K) => values[index[key]] ?? '',
      valid: values.length === header.length,
    }))
    .filter(({ values }) => values.some((s) => s.trim()))
  if (!rows.length) throw new Error('This report has no records below the header.')
  if (rows.length > csvRowLimit) throw new Error('Export a smaller report with up to 500 rows.')
  return { rows, header }
}

export function displayFileName(file: File) {
  return file.name.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, '').slice(0, 180)
}
