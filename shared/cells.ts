/** Numeric cells and a deliberately small grammar shared by the grid, chart and Excel writer. */
export function columnLabel(index: number) {
  let name = ''
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(((n - 1) % 26) + 65) + name
  return name
}

const address = /^(\$?)([A-Z]{1,3})(\$?)([1-9]\d{0,4})$/i
export function coordinate(name: string): [number, number] {
  const match = address.exec(name)
  if (!match) throw Error('#REF!')
  return [
    Number(match[4]) - 1,
    [...match[2].toUpperCase()].reduce((sum, char) => sum * 26 + char.charCodeAt(0) - 64, 0) - 1,
  ]
}

export function numberCell(s: string) {
  if (s.length > 256) return null
  let text = s.trim()
  if (!text || text.length > 128) return null
  const accounting = text.startsWith('(') && text.endsWith(')')
  if (accounting) text = text.slice(1, -1).trim()
  const match =
    /^([+-]?)\s*([$£€¥]?)\s*([+-]?)((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)([eE][+-]?\d+)?(%)?$/.exec(text)
  if (!match || (match[1] && match[3]) || (accounting && (match[1] || match[3]))) return null
  const value = Number((match[1] || match[3]) + match[4].replaceAll(',', '') + (match[5] || ''))
  return Number.isFinite(value) ? (value * (accounting ? -1 : 1)) / (match[6] ? 100 : 1) : null
}

// Leave leading-zero identifiers and long account numbers as text when saved to Excel.
export function inputNumber(text: string) {
  if (text.length > 128 || /^[+-]?0\d/.test(text.trim()) || text.replace(/\D/g, '').length > 15) return null
  return numberCell(text)
}

export const formulaErrors = {
  '#REF!': 'A referenced cell is outside the sheet or was deleted.',
  '#DIV/0!': 'The divisor is zero or blank, or the average has no numbers.',
  '#NAME?': 'This function or name is not supported in OpenDawn.',
  '#VALUE!': 'Check the formula syntax, arguments and cell values.',
  '#NUM!': 'This calculation has no finite numeric result.',
  '#CYCLE!': 'This formula refers back to itself.',
  '#LIMIT!': 'This calculation is too large. Shorten the formula or reduce its ranges.',
}
type ErrorCode = keyof typeof formulaErrors
type Scalar = string | number | boolean | null
type Result = { value: Scalar; formula?: string; error?: ErrorCode }
type Expression = () => Scalar
type Range = { width: number; height: number; cells: () => Scalar[] }
type Argument = Expression | Range

function finite(n: number) {
  if (!Number.isFinite(n)) throw Error('#NUM!')
  return n
}
function numeric(value: Scalar): number {
  if (typeof value !== 'string') return Number(value)
  const number = numberCell(value)
  if (number === null) throw Error('#VALUE!')
  return number
}
function compare(a: Scalar, b: Scalar, operator: string) {
  if (a == null) a = typeof b === 'string' ? '' : 0
  if (b == null) b = typeof a === 'string' ? '' : 0
  const rank = (x: Scalar) => (typeof x === 'number' ? 0 : typeof x === 'string' ? 1 : 2)
  if (typeof a === 'string' && typeof b === 'string') {
    a = a.toLowerCase()
    b = b.toLowerCase()
  }
  const diff = rank(a) - rank(b) || (a === b ? 0 : a > b ? 1 : -1)
  if (operator === '=') return diff === 0
  if (operator === '<>') return diff !== 0
  if (operator === '<') return diff < 0
  if (operator === '>') return diff > 0
  if (operator === '<=') return diff <= 0
  return diff >= 0
}

function expression(arg: Argument) {
  if (typeof arg !== 'function') throw Error('#VALUE!')
  return arg
}
function range(arg: Argument) {
  if (typeof arg === 'function') throw Error('#VALUE!')
  return arg
}
function matching(a: Range, b: Range) {
  if (a.width !== b.width || a.height !== b.height) throw Error('#VALUE!')
}

// Build the whole expression before evaluating any part of it. This validates even
// unselected IF branches and never forwards an unparsed formula to another app.
function call(name: string, args: Argument[]): Expression {
  function arity(min: number, max = min) {
    if (args.length < min || args.length > max) throw Error('#VALUE!')
  }
  if (['SUM', 'AVERAGE', 'COUNT', 'MIN', 'MAX'].includes(name)) {
    arity(1, 64)
    return () => {
      let count = 0,
        total = 0,
        min = Infinity,
        max = -Infinity
      for (const arg of args) {
        for (const value of typeof arg === 'function' ? [arg()] : arg.cells()) {
          if (typeof value !== 'number') continue
          count++
          total += value
          min = Math.min(min, value)
          max = Math.max(max, value)
        }
      }
      if (name === 'COUNT') return count
      if (name === 'AVERAGE' && !count) throw Error('#DIV/0!')
      if (!count) return 0
      return finite(name === 'AVERAGE' ? total / count : name === 'MIN' ? min : name === 'MAX' ? max : total)
    }
  }
  if (name === 'SUMPRODUCT') {
    arity(1, 16)
    const ranges = args.map(range)
    for (const block of ranges) matching(ranges[0], block)
    return () => {
      const arrays = ranges.map((r) => r.cells())
      return finite(
        arrays[0].reduce<number>(
          (sum, _, i) =>
            sum + arrays.reduce((n, values) => n * (typeof values[i] === 'number' ? values[i] : 0), 1),
          0,
        ),
      )
    }
  }
  if (name === 'SUMIF' || name === 'COUNTIF') {
    arity(2, name === 'COUNTIF' ? 2 : 3)
    const source = range(args[0]),
      criterion = expression(args[1]),
      target = range(args[2] ?? args[0])
    matching(source, target)
    return () => {
      let test = criterion(),
        operator = '='
      if (typeof test === 'string') {
        const match = /^(<>|>=|<=|=|>|<)?(.*)$/.exec(test)
        if (!match || /[?*~]/.test(test)) throw Error('#VALUE!')
        operator = match[1] || '='
        test = numberCell(match[2]) ?? match[2]
      }
      const values = source.cells(),
        amounts = target === source ? values : target.cells()
      return finite(
        values.reduce<number>((sum, cell, i) => {
          if (typeof test === 'number' && typeof cell !== 'number') return sum
          if (!compare(cell, test, operator)) return sum
          return sum + (name === 'COUNTIF' ? 1 : typeof amounts[i] === 'number' ? amounts[i] : 0)
        }, 0),
      )
    }
  }
  const params = args.map(expression)
  const n = (i: number) => numeric(params[i]())
  switch (name) {
    case 'IF':
      arity(2, 3)
      return () => (n(0) ? params[1]() : params[2] ? params[2]() : false)
    case 'IFERROR':
      arity(2)
      return () => {
        try {
          return params[0]()
        } catch (error) {
          if (!(error instanceof Error) || !['#DIV/0!', '#NUM!', '#VALUE!'].includes(error.message)) throw error
          return params[1]()
        }
      }
    case 'ABS':
      arity(1)
      return () => Math.abs(n(0))
    case 'ROUND':
      arity(2)
      return () => {
        const value = n(0),
          places = Math.trunc(n(1))
        if (Math.abs(places) > 15) throw Error('#NUM!')
        const scale = 10 ** places
        return finite((Math.sign(value) * Math.round(Number((Math.abs(value) * scale).toPrecision(15)))) / scale)
      }
    case 'AND':
    case 'OR':
      arity(1, 64)
      return () => {
        const conditions = params.map((p) => Boolean(numeric(p())))
        return name === 'AND' ? conditions.every(Boolean) : conditions.some(Boolean)
      }
    case 'PMT':
      arity(3, 5)
      return () => {
        const rate = n(0),
          periods = n(1),
          amount = n(2),
          end = params[3] ? n(3) : 0,
          due = params[4] ? n(4) : 0
        if (periods <= 0 || rate <= -1 || ![0, 1].includes(due)) throw Error('#NUM!')
        if (!rate) return -(amount + end) / periods
        const growth = Math.expm1(periods * Math.log1p(rate))
        return finite((-(amount * (growth + 1) + end) * rate) / ((1 + rate * due) * growth))
      }
    default:
      throw Error('#NAME?')
  }
}

function parse(source: string, rows: number, columns: number, get: (r: number, c: number) => Scalar) {
  if (source.length > 1000) throw Error('#LIMIT!')
  const lex =
    /\s+|"(?:[^"\x00-\x1f\ufffe\uffff]|"")*"|#REF!|\$?[a-z]{1,3}\$?[1-9]\d{0,4}|[a-z]+|(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|<>|>=|<=|[=<>+*/^%(),:-]/iy
  const tokens: string[] = []
  lex.lastIndex = 1
  while (lex.lastIndex < source.length) {
    const found = lex.exec(source)
    if (!found) throw Error('#VALUE!')
    const token = found[0]
    if (!token.trim()) continue
    if (token.startsWith('"') && (token.length > 257 || /_x[0-9a-f]{4}_/i.test(token))) throw Error('#VALUE!')
    tokens.push(token.startsWith('"') ? token : token.toUpperCase())
    if (tokens.length > 256) throw Error('#LIMIT!')
  }
  let cursor = 0,
    depth = 0
  const peek = () => tokens[cursor]
  const next = () => tokens[cursor++]
  const expect = (token: string) => {
    if (next() !== token) throw Error('#VALUE!')
  }
  function reference(name: string) {
    const [r, c] = coordinate(name)
    if (r >= rows || c >= columns) throw Error('#REF!')
    return [r, c]
  }
  function argument(): Argument {
    if (tokens[cursor + 1] !== ':') return equation()
    const [r, c] = reference(next())
    next()
    const [last, right] = reference(next())
    if (last < r || right < c) throw Error('#REF!')
    const width = right - c + 1,
      height = last - r + 1
    if (width * height > 16000) throw Error('#LIMIT!')
    return {
      width,
      height,
      cells() {
        const values: Scalar[] = []
        for (let y = r; y <= last; y++) for (let x = c; x <= right; x++) values.push(get(y, x))
        return values
      },
    }
  }
  function atom(): Expression {
    const token = next()
    if (!token) throw Error('#VALUE!')
    if (token === '#REF!') throw Error('#REF!')
    if (token === '(') {
      const value = equation()
      expect(')')
      return value
    }
    if (token === '-' || token === '+') {
      const value = atom()
      return () => (token === '-' ? -1 : 1) * numeric(value())
    }
    if (/^[.\d]/.test(token)) {
      const value = finite(Number(token))
      return () => value
    }
    if (token.startsWith('"')) return () => token.slice(1, -1).replaceAll('""', '"')
    if (token === 'TRUE' || token === 'FALSE') return () => token === 'TRUE'
    if (address.test(token)) {
      const [r, c] = reference(token)
      return () => get(r, c)
    }
    if (!/^[A-Z]+$/.test(token)) throw Error('#VALUE!')
    if (next() !== '(') throw Error('#NAME?')
    const args = [argument()]
    while (peek() === ',') {
      next()
      args.push(argument())
    }
    expect(')')
    return call(token, args)
  }
  function percent(): Expression {
    let value = atom()
    while (peek() === '%') {
      next()
      const input = value
      value = () => numeric(input()) / 100
    }
    return value
  }
  function operation(left: Expression, operator: string, right: Expression): Expression {
    return () => {
      const a = left(),
        b = right()
      if (!['+', '-', '*', '/', '^'].includes(operator)) return compare(a, b, operator)
      const x = numeric(a),
        y = numeric(b)
      if (operator === '/' && !y) throw Error('#DIV/0!')
      return finite(
        operator === '+'
          ? x + y
          : operator === '-'
            ? x - y
            : operator === '*'
              ? x * y
              : operator === '/'
                ? x / y
                : x ** y,
      )
    }
  }
  const precedence = [['=', '<>', '<=', '>=', '<', '>'], ['+', '-'], ['*', '/'], ['^']]
  function binary(level: number): Expression {
    if (level === precedence.length) return percent()
    let value = binary(level + 1)
    while (precedence[level].includes(peek())) value = operation(value, next(), binary(level + 1))
    return value
  }
  function equation() {
    if (++depth > 40) throw Error('#LIMIT!')
    const value = binary(0)
    depth--
    return value
  }
  const evaluate = equation()
  if (cursor !== tokens.length) throw Error('#VALUE!')
  return { evaluate, formula: tokens.join('') }
}

export function calculations(rows: string[][]) {
  const cache = new Map<string, Result>(),
    stack = new Set<string>()
  const width = rows.reduce((n, row) => Math.max(n, row.length), 1)
  let work = 2_000_000,
    outputBudget = 2_000_000
  function get(r: number, c: number): Scalar {
    if (--work < 0) throw Error('#LIMIT!')
    const result = detail(r, c)
    if (result.error) throw Error(result.error)
    if (typeof result.value === 'string' && result.value.length > 128) {
      work -= Math.ceil(result.value.length / 64)
      if (work < 0) throw Error('#LIMIT!')
    }
    if (result.formula) return result.value
    const raw = String(result.value)
    return raw ? (inputNumber(raw) ?? raw) : null
  }
  function detail(r: number, c: number): Result {
    if (r < 0 || r >= rows.length || c < 0 || c >= width) return { value: '#REF!', error: '#REF!' }
    const source = rows[r]?.[c] || ''
    if (!source.startsWith('=')) return { value: source }
    const key = r + ':' + c
    const prior = cache.get(key)
    if (prior) return prior
    if (stack.has(key)) return { value: '#CYCLE!', error: '#CYCLE!' }
    if (stack.size >= 64 || work <= 0) return { value: '#LIMIT!', error: '#LIMIT!' }
    stack.add(key)
    let result: Result
    try {
      const { evaluate, formula } = parse(source, rows.length, width, get)
      const output = evaluate() ?? 0
      if (typeof output === 'string' && (output.length > 32767 || (outputBudget -= output.length) < 0))
        throw Error('#LIMIT!')
      result = { value: typeof output === 'number' ? Number(finite(output).toPrecision(15)) : output, formula }
    } catch (error) {
      const code =
        error instanceof Error && Object.hasOwn(formulaErrors, error.message)
          ? (error.message as ErrorCode)
          : '#VALUE!'
      result = { value: code, error: code }
    } finally {
      stack.delete(key)
    }
    cache.set(key, result)
    return result
  }
  function read(r: number, c: number) {
    const { value } = detail(r, c)
    return typeof value === 'boolean' ? (value ? 'TRUE' : 'FALSE') : String(value ?? '')
  }
  return Object.assign(read, { detail })
}

export function valuesOnly(rows: string[][]) {
  const read = calculations(rows)
  return rows.map((row, r) => row.map((_, c) => read(r, c)))
}

export function totalRow(row?: string[]) {
  return /^(?:(?:grand|annual|yearly|monthly|overall)\s+)?totals?:?$/i.test(row?.[0]?.trim() ?? '')
}
export function percentColumn(heading: string) {
  return /%|\bpercent(?:age)?\b/i.test(heading)
}

// Match quoted strings first so addresses in labels such as "A2" are left alone.
function references(source: string, replace: (first: string, last?: string) => string) {
  if (!source.startsWith('=') || source.length > 1000) return source
  return source.replace(
    /"(?:[^"]|"")*"|(\$?[a-z]{1,3}\$?[1-9]\d{0,4})(?:\s*:\s*(\$?[a-z]{1,3}\$?[1-9]\d{0,4}))?/gi,
    (original, first, last) => (first ? replace(first, last) : original),
  )
}
function referenceAt(name: string, [r, c]: number[]) {
  const match = address.exec(name)!
  return r < 0 || c < 0 ? '#REF!' : match[1] + columnLabel(c) + match[3] + (r + 1)
}
export function copyFormula(source: string, rowDelta: number, columnDelta = 0) {
  function move(name: string) {
    const [r, c] = coordinate(name),
      match = address.exec(name)!
    return referenceAt(name, [r + (match[3] ? 0 : rowDelta), c + (match[1] ? 0 : columnDelta)])
  }
  return references(source, (first, last) => (last ? move(first) + ':' + move(last) : move(first)))
}

/** Fill only consecutive empty cells. A total or another value ends the series. */
export function fillDown(rows: string[][], r: number, c: number) {
  const source = rows[r]?.[c] ?? ''
  if (!r || !source.startsWith('=')) return rows
  const next = rows.slice()
  for (let y = r + 1; y < rows.length && !rows[y][c] && !totalRow(rows[y]); y++) {
    next[y] = [...rows[y]]
    next[y][c] = copyFormula(source, y - r)
  }
  return next
}

/** Structural edits move even absolute references. Deleted single-cell references
 * become explicit errors rather than silently pointing at another record. */
export function spliceSheet(rows: string[][], axis: 'row' | 'column', index: number, edit: 'insert' | 'delete') {
  const insertion = edit === 'insert',
    dim = axis === 'row' ? 0 : 1
  const shift = (at: number) => (at < index ? at : at + (insertion ? 1 : -1))
  const next = rows.map((row, r) =>
    row.map((source) =>
      references(source, (first, last) => {
        const start = coordinate(first)
        if (!last) {
          if (!insertion && start[dim] === index) return '#REF!'
          start[dim] = shift(start[dim])
          return referenceAt(first, start)
        }
        const end = coordinate(last)
        if (!insertion && start[dim] === index && end[dim] === index) return '#REF!'
        if (insertion || start[dim] !== index) start[dim] = shift(start[dim])
        if (insertion && axis === 'row' && r === index && totalRow(row) && end[dim] === index - 1) end[dim]++
        else end[dim] = shift(end[dim])
        return referenceAt(first, start) + ':' + referenceAt(last, end)
      }),
    ),
  )
  if (axis === 'column') {
    next.forEach((row, r) => {
      if (insertion) row.splice(index, 0, r ? '' : 'New column')
      else row.splice(index, 1)
    })
  } else if (insertion) {
    const prior = next[index - 1]
    const fresh = (prior || rows[0]).map((source) => {
      if (index < 2 || !prior || totalRow(prior)) return ''
      let current = false
      references(source, (name) => {
        if (!address.exec(name)![3] && coordinate(name)[0] === index - 1) current = true
        return name
      })
      return current ? copyFormula(source, 1) : ''
    })
    next.splice(index, 0, fresh)
  } else next.splice(index, 1)
  return next
}
