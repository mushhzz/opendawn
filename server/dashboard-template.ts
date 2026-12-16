// These are shipped inside the user's standalone HTML, with no references
// to the workspace, local API, external libraries or original filesystem.
export const style = `
* { box-sizing:border-box }
body { font:15px/1.45 "Helvetica Neue",Arial,sans-serif; color:#1a2d2d; background:#f4f5f1; margin:0; font-variant-numeric:tabular-nums }
main { width:min(1180px,100%); margin:auto; padding:clamp(14px,4vw,48px); overflow-wrap:anywhere }
h1,h2,p,ol { margin:0 }
h1 { font:500 clamp(28px,4vw,44px)/1.05 Georgia,serif; letter-spacing:-.038em }
h2 { font-size:20px; letter-spacing:-.03em }
p,small,.summary span { font-size:14px; color:#506562 }
.eyebrow { font-weight:600; margin-bottom:6px; color:#176154 }
header,.tools,.choices { display:flex; flex-wrap:wrap; align-items:center; gap:8px }
header { justify-content:space-between; gap:18px; margin-bottom:22px }
input,button { appearance:none; min-width:0; max-width:100%; min-height:40px; padding:8px 14px; font:inherit; border:1px solid #cbd3cf; color:inherit; border-radius:9px; background:white; overflow-wrap:anywhere }
input { width:200px; font-size:16px }
input::placeholder { color:#526561 }
button { cursor:pointer }
button:hover { background:#e2ebe6 }
button[aria-pressed=true] { color:#fff; background:#16594e; border-color:#16594e }
:focus-visible { outline:3px solid #567ab9; outline-offset:2px }
.choices { margin:10px 0 }
.choices span { min-width:80px; margin-right:6px; font-weight:600 }
.choices button { border-radius:80px; font-size:14px; min-height:36px; padding:5px 14px }
.summary { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:12px; margin-top:24px }
.summary div,.panel { background:white; border:1px solid #e0e4dc; border-radius:14px; padding:clamp(14px,2.2vw,26px) }
.summary strong { display:block; font-size:clamp(23px,3vw,34px); line-height:1.2; margin:7px 0 4px; letter-spacing:-.04em }
.summary div:nth-child(2) { background:#d9ede4; border-color:#d9ede4 }
.panel { margin-top:16px }
ol { padding:0; margin-top:20px; display:grid; gap:12px; list-style:none }
li { display:grid; grid-template-columns:minmax(0,24%) minmax(0,1fr) minmax(0,21%); align-items:center; gap:12px }
li strong { text-align:right }
meter { display:block; appearance:none; width:100%; height:16px; border:none; border-radius:4px; background:#edf2ef }
meter::-webkit-meter-bar { background:#edf2ef; border:none; border-radius:4px; height:16px }
meter::-webkit-meter-optimum-value { background:#287d68; border-radius:3px }
meter::-moz-meter-bar { background:#287d68; border-radius:3px }
.table-scroll { width:100%; overflow:auto; margin-top:12px; max-height:510px }
table { border-collapse:collapse; width:100%; text-align:left; white-space:pre-wrap; font-size:14px }
th { position:sticky; top:0; background:#f0f4f0; white-space:nowrap }
th button { font-weight:600; border:0; padding:10px; background:none; width:100%; text-align:left }
th[aria-sort=ascending] button::after { content:" ↑" }
th[aria-sort=descending] button::after { content:" ↓" }
td { padding:12px 10px; border-bottom:1px solid #e8ece9; min-width:6em }
td[data-amount] { white-space:nowrap }
@media (max-width:700px) {
  .summary { grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px }
  .choices { gap:6px }
  .choices span { width:100% }
  .tools { width:100%; flex-wrap:nowrap }
  .tools input { flex:1 }
  li { font-size:14px; grid-template-columns:minmax(0,34%) minmax(0,1fr) minmax(0,28%); gap:8px }
}
`

export const interactions = `
const el = id => document.getElementById(id)
const write = (id, value) => { el(id).textContent = value }
const table = document.querySelector('table')
const rows = Array.from(table.tBodies[0].rows)
const labels = Number(table.dataset.label)
const cell = (row, index) => row.cells[index]?.textContent ?? ''
const names = new Map(rows.map((row, i) => [row, cell(row, labels) || 'Row ' + (i + 1)]))
const queries = new Map(rows.map(row => [row, [...row.cells].map(c => c.textContent).join(' ').toLowerCase()]))
const buttons = [...document.querySelectorAll('[data-metric]')]
const groups = [...document.querySelectorAll('#groups button')]
const sorts = [...document.querySelectorAll('[data-sort]')]
const initial = buttons.find(b => b.getAttribute('aria-pressed') === 'true')
let metric = initial, selected = groups[0], order = -1, desc = false

function render() {
  const search = el('search').value.trim().toLowerCase()
  const col = Number(metric.dataset.metric)
  const unit = metric.dataset.unit
  const pct = unit === '%'
  const name = metric.textContent
  const shown = rows.filter(row =>
    (!search || queries.get(row).includes(search)) &&
    (selected === groups[0] || cell(row, Number(el('groups').dataset.column)) === selected.textContent)
  )
  const num = row => Number(row.cells[col].dataset.amount)
  function format(n) {
    const value = (pct ? n * 100 : n).toLocaleString('en-US', {maximumSignificantDigits:12})
    return pct ? value + '%' : unit + value
  }
  for (const b of buttons) b.setAttribute('aria-pressed', String(b === metric))
  for (const b of groups) b.setAttribute('aria-pressed', String(b === selected))
  for (const b of sorts) b.parentElement.setAttribute('aria-sort',
    Number(b.dataset.sort) !== order ? 'none' : desc ? 'descending' : 'ascending')
  const ranked = [...shown].sort((a,b) => num(b) - num(a))
  const high = ranked[0], low = ranked.at(-1)
  const total = shown.reduce((sum,row) => sum + num(row),0)
  write('count', shown.length)
  write('method', pct ? 'Mean (unweighted)' : 'Total')
  write('total', high ? format(pct ? total / shown.length : total) : '—')
  write('measure', name)
  write('max', high ? format(num(high)) : '—')
  write('high', high ? names.get(high) : '')
  write('min', low ? format(num(low)) : '—')
  write('low', low ? names.get(low) : '')
  write('rank', name + ' by ' + (sorts[labels]?.textContent || 'row'))
  write('scope', high ? Math.min(ranked.length,8) + ' highest records · Bar lengths show absolute values' : 'No matching records')
  const limit = high ? Math.max(Math.abs(num(high)),Math.abs(num(low))) || 1 : 1
  const figures = ranked.slice(0,8).map(row => {
    const li = document.createElement('li')
    const title = document.createElement('span')
    const track = document.createElement('meter')
    const label = document.createElement('strong')
    title.textContent = names.get(row)
    track.max = limit
    track.value = Math.abs(num(row))
    track.setAttribute('aria-hidden','true')
    label.textContent = format(num(row))
    li.append(title,track,label)
    return li
  })
  el('chart').replaceChildren(...figures)
  const numeric = rows[0].cells[order]?.hasAttribute('data-amount')
  if (order >= 0) shown.sort((a,b) => (desc ? -1 : 1) * (numeric
    ? Number(a.cells[order].dataset.amount) - Number(b.cells[order].dataset.amount)
    : cell(a,order).localeCompare(cell(b,order),undefined,{numeric:true})))
  table.tBodies[0].replaceChildren(...shown)
}
for (const b of buttons) b.onclick = () => { metric = b; render() }
for (const b of groups) b.onclick = () => { selected = b; render() }
for (const b of sorts) b.onclick = () => {
  const current = Number(b.dataset.sort)
  desc = current === order && !desc
  order = current
  render()
}
el('search').oninput = render
el('clear').onclick = () => {
  metric = initial
  selected = groups[0]
  order = -1
  desc = false
  el('search').value = ''
  render()
}
`
