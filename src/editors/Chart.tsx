import { useEffect, useRef, useState } from 'react'
import {
  Chart as ChartJS,
  LineController,
  DoughnutController,
  BarController,
  ArcElement,
  BarElement,
  CategoryScale,
  LinearScale,
  LineElement,
  PointElement,
  Tooltip,
  Legend,
} from 'chart.js'
import { DownloadSimple } from '@phosphor-icons/react'
import { IconButton, Segments, Empty } from '../ui.tsx'
import { numberCell, totalRow, percentColumn } from '../../shared/cells.ts'

ChartJS.register(
  LineController,
  DoughnutController,
  BarController,
  ArcElement,
  BarElement,
  CategoryScale,
  LinearScale,
  LineElement,
  PointElement,
  Tooltip,
  Legend,
)

export default function Chart({
  values,
  title,
  initial,
}: {
  values: string[][]
  title: string
  initial?: import('../../shared/app.ts').Artifact['chart']
}) {
  const surface = useRef<HTMLCanvasElement>(null)
  const [style, setStyle] = useState<'Bar' | 'Line' | 'Donut'>(initial?.style || 'Bar')
  const [preferred, setPreferred] = useState(() =>
    initial?.series ? (values[0]?.indexOf(initial.series) ?? -1) : -1,
  )
  const colors = ['#367968', '#c66b4a', '#546fb2', '#c39b42', '#8e5f8c', '#6491ab', '#7e9048', '#aa5c63']
  const records = values.slice(1).filter((row) => !totalRow(row))
  const rows = records.slice(0, 200)
  const headings = values[0] || []
  const measures = headings
    .map((label, i) => ({ i, label: label || 'Column ' + (i + 1) }))
    .filter((c) => c.i > 0 && rows.some((r) => numberCell(r[c.i] || '') !== null))
  const chosen = measures.find((c) => c.i === preferred)
  const amounts = measures.filter(({ label }) => !percentColumn(label))
  const group = amounts.length ? amounts : measures
  const active = chosen ? [chosen] : group.slice(0, style === 'Donut' ? 1 : 6)
  const hasNegatives =
    style === 'Donut' && active.some(({ i }) => rows.some((row) => (numberCell(row[i] || '') ?? 0) < 0))
  useEffect(() => {
    if (!surface.current || !active.length || hasNegatives) return
    const node = surface.current
    const chart = new ChartJS(node, {
      type: style === 'Bar' ? 'bar' : style === 'Line' ? 'line' : 'doughnut',
      data: {
        labels: rows.map((r, i) => r[0] || String(i + 1)),
        datasets: active.map(({ i, label }, index) => ({
          label,
          data: rows.map((r) => numberCell(r[i] || '')),
          backgroundColor: style === 'Donut' ? colors : colors[index],
          borderColor: style === 'Donut' ? '#ffffff' : colors[index],
          borderWidth: style === 'Bar' ? 0 : 2,
          borderRadius: style === 'Bar' ? 4 : 0,
          tension: 0,
        })),
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        plugins: {
          legend: {
            position: 'bottom',
            labels: { usePointStyle: true, pointStyle: 'circle', boxHeight: 7, color: '#555', padding: 18 },
          },
        },
        scales:
          style === 'Donut'
            ? {}
            : {
                x: { grid: { display: false }, ticks: { maxTicksLimit: 10 } },
                y: { beginAtZero: true, ticks: { maxTicksLimit: 7 } },
              },
      },
      plugins: [
        {
          id: 'background',
          beforeDraw(c) {
            c.ctx.save()
            c.ctx.globalCompositeOperation = 'destination-over'
            c.ctx.fillStyle = '#ffffff'
            c.ctx.fillRect(0, 0, c.width, c.height)
            c.ctx.restore()
          },
        },
      ],
    })
    return () => chart.destroy()
  }, [style, values, preferred])
  if (!measures.length)
    return (
      <Empty title="Add numeric data">
        <p>Use the first column for labels and add numbers in a second column to see a chart.</p>
      </Empty>
    )
  const download = () => {
    if (!surface.current) return
    surface.current.toBlob((blob) => {
      if (!blob) return
      const a = document.createElement('a')
      const url = URL.createObjectURL(blob)
      a.href = url
      a.download = title + '.png'
      document.body.append(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 60000)
    }, 'image/png')
  }
  return (
    <div className="file-chart">
      <div className="chart-tools">
        <Segments value={style} choices={['Bar', 'Line', 'Donut'] as const} onChange={setStyle} />
        <span className="spacer" />
        <select aria-label="Chart data" value={preferred} onChange={(e) => setPreferred(Number(e.target.value))}>
          <option value="-1">
            {style === 'Donut' ? group[0].label : group.length < measures.length ? 'Amounts' : 'All series'}
          </option>
          {measures.map((c) => (
            <option key={c.i} value={c.i}>
              {c.label}
            </option>
          ))}
        </select>
        <IconButton
          icon={DownloadSimple}
          label="Download chart as PNG"
          disabled={hasNegatives}
          onClick={download}
        />
      </div>
      {hasNegatives ? (
        <Empty title="This series includes negative values">
          <p>Choose Bar or Line to show losses, or select a nonnegative column for a donut chart.</p>
        </Empty>
      ) : (
        <section className="chart-paper">
          <strong>{title}</strong>
          <div className="canvas-host">
            <canvas ref={surface} aria-label={title + ' chart'} />
          </div>
        </section>
      )}
      {records.length !== values.length - 1 && (
        <p className="form-note">Total rows are excluded from the chart.</p>
      )}
      {records.length > 200 && <p className="form-note">Showing the first 200 rows.</p>}
      {!chosen && group.length > 6 && style !== 'Donut' && (
        <p className="form-note">Showing the first six numeric series. Choose a column to view it individually.</p>
      )}
    </div>
  )
}
