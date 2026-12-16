import { useEffect, useRef, useState } from 'react'
import { artifactLabels, type Artifact } from '../../shared/app.ts'
import type { PhonePreview, PhoneResultChoice, PhoneReview } from '../../shared/companion.ts'
import { request, useApp } from '../workspace.tsx'

export type Picked = PhoneReview['choice']
export function matches(item: Artifact, pick: PhoneResultChoice) {
  return item.id === pick.id && item.version === pick.version && item.channel === pick.channel
}

function Excerpt({ preview }: { preview: PhonePreview }) {
  return (
    <section aria-label="Phone preview" className="phone-excerpt">
      <strong>{preview.title}</strong>
      <p>
        {artifactLabels[preview.kind]} · Version {preview.version}
        {preview.truncated ? ' · Shortened' : ''}
      </p>
      <div className="phone-excerpt-body" tabIndex={0} role="region" aria-label="Shared content">
        {'text' in preview ? (
          <div className="selectable">{preview.text}</div>
        ) : (
          <table aria-label={preview.title}>
            <thead>
              <tr>
                {preview.cells[0].map((cell, i) => (
                  <th key={i} scope="col">
                    {cell || '—'}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {preview.cells.slice(1).map((row, r) => (
                <tr key={r}>
                  {row.map((cell, c) => (
                    <td key={c}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <p>This is what paired phones can read. Check for sensitive text, names or figures before sharing.</p>
    </section>
  )
}

export function PreviewList({
  items,
  remove,
  disabled,
}: {
  items: PhoneResultChoice[]
  remove: (id: string) => void
  disabled?: boolean
}) {
  const { data } = useApp()
  return items.map((item) => {
    const channel = data.channels.find((c) => c.id === item.channel && !c.archived)
    const file = channel && data.artifacts.find((candidate) => matches(candidate, item))
    const title = file?.title || 'Unavailable preview'
    return (
      <div key={item.id} className="phone-device">
        <div>
          <strong>{title}</strong>
          <p>
            {file ? channel?.title + ' · Version ' + item.version : 'This result has changed or is unavailable.'}
          </p>
        </div>
        <button
          className="btn"
          type="button"
          disabled={disabled}
          aria-label={'Remove preview of ' + title}
          onClick={() => remove(item.id)}
        >
          Remove
        </button>
      </div>
    )
  })
}

export function PreviewPicker({
  channels,
  items,
  onChange,
}: {
  channels: string[]
  items: Picked[]
  onChange: (picks: Picked[]) => void
}) {
  const { data } = useApp()
  const [id, select] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [review, setReview] = useState<PhoneReview>()
  const pending = useRef<AbortController | undefined>(undefined)
  const options = data.artifacts
    .filter(
      (f) =>
        channels.includes(f.channel) &&
        ['document', 'slides', 'data', 'sheet'].includes(f.kind) &&
        !f.webReview &&
        !f.sources?.length &&
        !f.webSources?.length &&
        !items.some((item) => item.id === f.id),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt)
  const file = options.find((f) => f.id === id)
  const current = file && review && matches(file, review.choice) ? review : undefined

  function reset() {
    pending.current?.abort()
    pending.current = undefined
    setError('')
    setBusy(false)
    setReview(undefined)
  }
  useEffect(() => {
    const conceal = () => {
      if (document.hidden) reset()
    }
    document.addEventListener('visibilitychange', conceal)
    return () => {
      pending.current?.abort()
      document.removeEventListener('visibilitychange', conceal)
    }
  }, [])

  async function inspect() {
    if (!file || busy) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError('')
    try {
      const result = await request<PhoneReview>(
        '/companion/preview',
        { id: file.id, channel: file.channel, version: file.version },
        'POST',
        controller.signal,
      )
      if (!controller.signal.aborted && !document.hidden) setReview(result)
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Could not load this preview.')
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return (
    <div className="phone-previews">
      <p>
        Review up to eight current documents, presentations or tables. Edited and deleted versions stop appearing.
        New results stay on this computer.
      </p>
      <PreviewList items={items} remove={(id) => onChange(items.filter((item) => item.id !== id))} />
      {items.length < 8 &&
        (options.length ? (
          <>
            <label className="phone-field">
              Make result
              <select
                className="input"
                value={file?.id || ''}
                onChange={(e) => {
                  reset()
                  select(e.target.value)
                }}
              >
                <option value="">Choose a result…</option>
                {options.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title} · {data.channels.find((c) => c.id === item.channel)?.title}
                  </option>
                ))}
              </select>
            </label>
            {error && (
              <div className="phone-failure" role="alert">
                {error}
              </div>
            )}
            {current ? (
              <>
                <Excerpt preview={current.preview} />
                <div className="row phone-actions">
                  <button
                    className="btn"
                    type="button"
                    onClick={() => {
                      onChange([...items, current.choice])
                      reset()
                      select('')
                    }}
                  >
                    Share this preview
                  </button>
                  <button type="button" className="btn" onClick={reset}>
                    Cancel
                  </button>
                </div>
              </>
            ) : (
              <div className="row">
                <button className="btn" type="button" disabled={!file || busy} onClick={inspect}>
                  {busy ? 'Checking…' : 'Review phone preview'}
                </button>
              </div>
            )}
          </>
        ) : (
          <p>
            {items.length
              ? 'No more results to review.'
              : 'Select a channel with a document, presentation or table first.'}
          </p>
        ))}
    </div>
  )
}
