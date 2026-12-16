import {
  useState,
  useMemo,
  lazy,
  Suspense,
  useRef,
  useEffect,
  useLayoutEffect,
  type KeyboardEvent,
  type ClipboardEvent,
} from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowArcLeft,
  ArrowArcRight,
  CaretLeft,
  CaretRight,
  ChartBar,
  Function as Formula,
  Plus,
  Table,
  Trash,
} from '@phosphor-icons/react'
import { csvRows, toCsv } from '../../shared/formats.ts'
import {
  columnLabel,
  calculations,
  numberCell,
  valuesOnly,
  fillDown,
  spliceSheet,
  totalRow,
  percentColumn,
  formulaErrors,
} from '../../shared/cells.ts'
import { useApp } from '../workspace.tsx'
import { cx, Menu, Item, IconButton, Segments, Empty } from '../ui.tsx'
import type { ViewerProps } from './types.ts'
import './sheet.css'
const Chart = lazy(() => import('./Chart.tsx'))
const pageSize = 65
function square(rows: string[][]) {
  const width = Math.max(...rows.map((r) => r.length), 1)
  if (width > 256 || rows.length > 2000) return []
  return rows.map((row) => Array.from({ length: width }, (_, i) => row[i] || ''))
}

export function Sheet({
  body,
  editing,
  title,
  onChange,
  chart = false,
  chartOptions,
  begin,
}: {
  chart?: boolean
  chartOptions?: import('../../shared/app.ts').Artifact['chart']
  begin: () => void
} & ViewerProps) {
  const { notice } = useApp()
  const [pending, setPending] = useState<string[][]>()
  const rows = useMemo(() => (editing && pending ? pending : square(csvRows(body))), [body, editing, pending])
  const [mode, setMode] = useState<'Table' | 'Chart'>(chart ? 'Chart' : 'Table')
  const [sort, setSort] = useState<{ col: number; reverse: boolean }>()
  const [page, setPage] = useState(0)
  const [selected, setSelected] = useState<[number, number]>([0, 0])
  const [focus, setFocus] = useState('')
  const [before, setBefore] = useState<string[][][]>([])
  const [after, setAfter] = useState<string[][][]>([])
  const canvas = useRef<HTMLDivElement>(null)
  const pendingFocus = useRef<[number, number, boolean] | undefined>(undefined)
  const focusCell = (y: number, x: number, edit = false) => {
    const cell = canvas.current?.querySelector<HTMLInputElement>('[data-y="' + y + '"][data-x="' + x + '"]')
    if (!cell) return false
    cell.focus()
    if (edit) cell.select()
    return true
  }
  useLayoutEffect(() => {
    const target = pendingFocus.current
    if (!target) return
    pendingFocus.current = undefined
    focusCell(...target)
  })
  const read = useMemo(() => calculations(rows), [rows])
  const indexes = useMemo(() => {
    const ids = rows.slice(1).map((_, i) => i + 1)
    if (sort && !editing)
      ids.sort((a, b) => {
        const totals = Number(totalRow(rows[a])) - Number(totalRow(rows[b]))
        if (totals) return totals
        const x = read(a, sort.col),
          y = read(b, sort.col)
        if (!x || !y) return Number(!x) - Number(!y)
        const xn = numberCell(x),
          yn = numberCell(y)
        const difference = xn !== null && yn !== null ? xn - yn : x.localeCompare(y, 'en', { numeric: true })
        return difference * (sort.reverse ? -1 : 1)
      })
    return ids
  }, [rows, sort, editing, read])
  const values = useMemo(() => (mode === 'Chart' ? valuesOnly(rows) : []), [mode, rows])
  const width = rows[0]?.length || 1
  const pages = Math.max(1, Math.ceil(indexes.length / pageSize))
  const current = Math.min(page, pages - 1)
  const r = Math.min(selected[0], Math.max(0, rows.length - 1)),
    c = Math.min(selected[1], width - 1)
  const result = read.detail(r, c)
  function display(y: number, x: number) {
    const value = read(y, x)
    if (
      y > 0 &&
      value &&
      rows[y][x]?.startsWith('=') &&
      percentColumn(rows[0][x]) &&
      typeof read.detail(y, x).value === 'number'
    ) {
      return Number((Number(value) * 100).toFixed(2)) + '%'
    }
    return value
  }
  const label = columnLabel(c) + (r + 1)
  useEffect(() => {
    setPending(undefined)
    setBefore([])
    setAfter([])
    setSort(undefined)
    if (editing) setMode('Table')
  }, [editing])
  const history = useRef('')
  const commit = (next: string[][], cell = '') => {
    if (next.length > 2000 || next.some((r) => r.length > 256)) {
      notice('Use up to 2,000 rows and 256 columns.')
      return
    }
    const csv = toCsv(next)
    if (csv.length > 900000) {
      notice('The sheet is too large.')
      return
    }
    const depth = Math.max(4, Math.min(40, Math.floor(3000000 / (width * rows.length))))
    if (!cell || cell !== history.current) {
      setBefore((a) => [...a, rows].slice(-depth))
      setAfter([])
    }
    history.current = cell
    setPending(next)
    onChange(csv)
    return true
  }
  const undo = (forward = false) => {
    const source = forward ? after : before
    const prior = source.at(-1)
    if (!prior) return
    if (forward) {
      setBefore((v) => [...v, rows])
      setAfter(source.slice(0, -1))
    } else {
      setAfter((v) => [...v, rows])
      setBefore(source.slice(0, -1))
    }
    history.current = ''
    setPending(prior)
    onChange(toCsv(prior))
  }
  const update = (y: number, x: number, val: string) => {
    const next = rows.slice()
    next[y] = [...rows[y]]
    next[y][x] = val
    commit(next, y + ':' + x)
  }
  const select = (y: number, x: number, edit = false) => {
    if (y < 0 || x < 0 || x >= width || y >= rows.length) return
    setSelected([y, x])
    if (y > 0) setPage(Math.floor((y - 1) / pageSize))
    if (!focusCell(y, x, edit)) pendingFocus.current = [y, x, edit]
  }
  const append = () => {
    if (rows.length >= 2000) {
      notice('This editor supports 2,000 rows.')
      return
    }
    const index = rows.length - (rows.length > 1 && totalRow(rows.at(-1)) ? 1 : 0)
    if (!commit(spliceSheet(rows, 'row', index, 'insert'))) return
    setPage(Math.floor((index - 1) / pageSize))
    setSelected([index, 0])
    pendingFocus.current = [index, 0, false]
  }
  const aggregate = (name: 'SUM' | 'AVERAGE') => {
    const column = columnLabel(c)
    update(r, c, '=' + name + '(' + column + '2:' + column + r + ')')
  }
  const paste = (e: ClipboardEvent<HTMLInputElement>, y: number, x: number) => {
    const text = e.clipboardData.getData('text/plain')
    if (!text.includes('\t') && !text.includes('\n')) return
    e.preventDefault()
    if (text.length > 900000) {
      notice('Select a smaller range.')
      return
    }
    const matrix = text
      .replace(/\r/g, '')
      .replace(/\n$/, '')
      .split('\n')
      .map((s) => s.split('\t'))
    if (y + matrix.length > 2000 || matrix.some((row) => row.length + x > 256)) {
      notice('That range exceeds the sheet size.')
      return
    }
    const next = rows.map((row) => row.slice())
    matrix.forEach((row, i) => {
      next[y + i] ||= []
      row.forEach((value, j) => {
        next[y + i][x + j] = value
      })
    })
    commit(square(next))
  }
  const key = (e: KeyboardEvent<HTMLInputElement>, y: number, x: number) => {
    if (e.nativeEvent.isComposing) return
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault()
      undo(e.shiftKey)
      return
    }
    if (e.key === 'Enter' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const next = y + ((e.key === 'Enter' && e.shiftKey) || e.key === 'ArrowUp' ? -1 : 1)
      if (next === rows.length && e.key === 'Enter') append()
      else select(next, x, true)
    } else if (e.key === 'Tab' && x === width - 1 && !e.shiftKey && y < rows.length - 1) {
      e.preventDefault()
      select(y + 1, 0, true)
    }
  }
  if (!rows.length || width > 256)
    return (
      <Empty title="Open this sheet as CSV">
        <p>Use the source editor for empty sheets or tables over 2,000 rows or 256 columns.</p>
      </Empty>
    )
  const canFill = !!result.formula && r > 0 && r + 1 < rows.length && !rows[r + 1][c] && !totalRow(rows[r + 1])
  const canAggregate = r >= 2 && !rows[r][c]
  const pageRows = [0, ...indexes.slice(current * pageSize, (current + 1) * pageSize)]
  return (
    <div className="sheet-view">
      <div className="sheet-tabs">
        <Segments<'Table' | 'Chart'>
          label="Sheet view"
          value={mode}
          onChange={setMode}
          choices={[
            {
              value: 'Table',
              label: (
                <>
                  <Table size={15} />
                  Table
                </>
              ),
            },
            {
              value: 'Chart',
              label: (
                <>
                  <ChartBar size={15} />
                  Chart
                </>
              ),
            },
          ]}
        />
        <span className="spacer" />
        {editing && mode === 'Table' ? (
          <>
            <IconButton
              icon={ArrowArcLeft}
              size={16}
              label="Undo"
              disabled={!before.length}
              onClick={() => undo()}
            />
            <IconButton
              icon={ArrowArcRight}
              size={16}
              label="Redo"
              disabled={!after.length}
              onClick={() => undo(true)}
            />
            <button className="btn small" onClick={append}>
              <Plus size={14} />
              Row
            </button>
            <button
              className="btn small"
              onClick={() => commit(rows.map((row, i) => [...row, i ? '' : 'Column ' + (width + 1)]))}
            >
              <Plus size={14} />
              Column
            </button>
          </>
        ) : (
          <span className="muted">{rows.length - 1} rows</span>
        )}
      </div>
      {mode === 'Chart' ? (
        <Suspense fallback={<div className="empty">Preparing chart…</div>}>
          <Chart title={title} values={values} initial={chartOptions} />
        </Suspense>
      ) : (
        <>
          <div className="sheet-formula">
            <span>{label}</span>
            {editing ? (
              <Menu
                label={'Formulas for ' + label}
                trigger={
                  <button
                    type="button"
                    className="sheet-function"
                    aria-label="Formula actions"
                    title="Formula actions"
                  >
                    <Formula size={16} />
                  </button>
                }
              >
                <Item icon={ArrowDown} disabled={!canFill} onClick={() => commit(fillDown(rows, r, c))}>
                  Fill formula down
                </Item>
                <Item disabled={!canAggregate} onClick={() => aggregate('SUM')}>
                  Sum above
                </Item>
                <Item disabled={!canAggregate} onClick={() => aggregate('AVERAGE')}>
                  Average above
                </Item>
              </Menu>
            ) : (
              <Formula size={16} />
            )}
            {editing ? (
              <input
                value={rows[r][c]}
                aria-label="Cell value"
                aria-invalid={!!result.error}
                onChange={(e) => update(r, c, e.target.value)}
                onBlur={() => {
                  history.current = ''
                }}
                onKeyDown={(e) => key(e, r, c)}
              />
            ) : (
              <span className="sheet-source selectable truncate">{rows[r][c]}</span>
            )}
            {result.formula && display(r, c) && (
              <output aria-label="Formula result" className="sheet-result truncate">
                {display(r, c)}
              </output>
            )}
          </div>
          {result.error && (
            <div className="sheet-error" role="status">
              <strong>
                {label} · {result.error}
              </strong>{' '}
              {formulaErrors[result.error]}
            </div>
          )}
          <div className="sheet-scroll" ref={canvas}>
            <table className="cells" aria-label={title}>
              <thead>
                <tr>
                  <th />
                  {rows[0].map((_, x) => (
                    <th scope="col" key={x} className={c === x ? 'selected' : ''}>
                      <Menu
                        align="center"
                        trigger={
                          <button aria-label={'Column ' + columnLabel(x)}>
                            {columnLabel(x)}
                            {sort?.col === x ? (
                              sort.reverse ? (
                                <ArrowDown size={12} />
                              ) : (
                                <ArrowUp size={12} />
                              )
                            ) : null}
                          </button>
                        }
                      >
                        {editing ? (
                          <>
                            <Item icon={Plus} onClick={() => commit(spliceSheet(rows, 'column', x + 1, 'insert'))}>
                              Insert right
                            </Item>
                            <Item
                              icon={Trash}
                              danger
                              disabled={width <= 1}
                              onClick={() => {
                                commit(spliceSheet(rows, 'column', x, 'delete'))
                                setSelected([0, 0])
                              }}
                            >
                              Delete column
                            </Item>
                          </>
                        ) : (
                          <>
                            <Item icon={ArrowUp} onClick={() => setSort({ col: x, reverse: false })}>
                              Sort ascending
                            </Item>
                            <Item icon={ArrowDown} onClick={() => setSort({ col: x, reverse: true })}>
                              Sort descending
                            </Item>
                            <Item onClick={() => setSort(undefined)}>Original order</Item>
                          </>
                        )}
                      </Menu>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {pageRows.map((y) => (
                  <tr key={y} className={y === 0 ? 'column-titles' : totalRow(rows[y]) ? 'sheet-total' : ''}>
                    <th scope="row" className={r === y ? 'selected' : ''}>
                      {editing && y !== 0 ? (
                        <Menu trigger={<button aria-label={'Row ' + (y + 1)}>{y + 1}</button>}>
                          <Item icon={Plus} onClick={() => commit(spliceSheet(rows, 'row', y + 1, 'insert'))}>
                            Insert below
                          </Item>
                          <Item
                            danger
                            icon={Trash}
                            onClick={() => {
                              commit(spliceSheet(rows, 'row', y, 'delete'))
                              setSelected([0, 0])
                            }}
                          >
                            Delete row
                          </Item>
                        </Menu>
                      ) : (
                        y + 1
                      )}
                    </th>
                    {rows[y].map((raw, x) => {
                      const id = y + ':' + x,
                        value = display(y, x)
                      const { formula, error } = read.detail(y, x)
                      const hint = error ? formulaErrors[error] : formula ? raw : value
                      return (
                        <td
                          key={x}
                          className={cx(
                            r === y && c === x && 'selected',
                            numberCell(value) !== null && 'numeric',
                            formula && 'sheet-computed',
                            error && 'sheet-invalid',
                          )}
                        >
                          {editing ? (
                            <input
                              data-y={y}
                              data-x={x}
                              title={hint}
                              aria-invalid={!!error}
                              value={focus === id ? raw : value}
                              onChange={(e) => update(y, x, e.target.value)}
                              aria-label={columnLabel(x) + (y + 1)}
                              onKeyDown={(e) => key(e, y, x)}
                              onPaste={(e) => paste(e, y, x)}
                              onFocus={() => {
                                setSelected([y, x])
                                setFocus(id)
                              }}
                              onBlur={() => {
                                setFocus('')
                                history.current = ''
                              }}
                            />
                          ) : (
                            <button
                              title={hint}
                              className="cell-read"
                              onClick={() => setSelected([y, x])}
                              onDoubleClick={begin}
                            >
                              {value}
                            </button>
                          )}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            {!editing && rows.length === 1 && (
              <button className="text-btn add-first-row" onClick={begin}>
                <Plus size={16} />
                Add a row
              </button>
            )}
          </div>
          <div className="sheet-footer">
            <span>
              {columnLabel(width - 1)} · {width} {width === 1 ? 'column' : 'columns'}
            </span>
            <span className="spacer" />
            {pages > 1 && (
              <>
                <IconButton
                  icon={CaretLeft}
                  label="Previous rows"
                  disabled={!current}
                  onClick={() => setPage(current - 1)}
                />
                {current + 1} of {pages}
                <IconButton
                  label="Next rows"
                  icon={CaretRight}
                  disabled={current >= pages - 1}
                  onClick={() => setPage(current + 1)}
                />
              </>
            )}
            {editing && (
              <button className="text-btn" onClick={append}>
                <Plus size={14} />
                Add row
              </button>
            )}
          </div>
        </>
      )}
    </div>
  )
}
