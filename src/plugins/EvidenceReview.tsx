import { useEffect, useRef, useState } from 'react'
import type { Approval } from '../../shared/app.ts'
import { isRemote } from '../../shared/goals.ts'
import { request, useApp } from '../workspace.tsx'

type Preview = { body: string; digest: string }

/** The enclosing card keys this component by review revision. A new reply,
 * owner edit or decision cancels the old preview and drops its replace button. */
export function EvidenceReview({ approval: a }: { approval: Approval }) {
  const { data, refresh, notice } = useApp()
  const pending = useRef<AbortController | null>(null)
  const [preview, setPreview] = useState<Preview>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => () => pending.current?.abort(), [])
  const act = async (mode: 'preview' | 'replace' | 'keep') => {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setError('')
    setBusy(true)
    try {
      const result = await request<Preview>(
        '/approvals/' + a.id + '/evidence',
        { mode, updatedAt: a.updatedAt, ...(mode === 'replace' && preview) },
        'POST',
        controller.signal,
      )
      if (controller.signal.aborted) return
      if (mode === 'preview') setPreview(result)
      else {
        notice('Draft saved for review. Nothing was sent.')
        await refresh()
      }
    } catch (e) {
      if (!controller.signal.aborted)
        setError(e instanceof Error ? e.message : 'Check the latest reply and try again.')
    } finally {
      pending.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  return (
    <div className="evidence-review" aria-busy={busy}>
      {preview && (
        <>
          <strong>Proposed update</strong>
          <div className="review-preview">{preview.body}</div>
        </>
      )}
      <p>{busy ? 'Checking the latest evidence…' : 'You’ll review the saved draft before sending.'}</p>
      {error && <p role="alert">{error}</p>}
      <div>
        {preview ? (
          <>
            <button disabled={busy} className="btn" onClick={() => setPreview(undefined)}>
              Cancel
            </button>
            <button disabled={busy} className="btn primary" onClick={() => act('replace')}>
              Use updated draft
            </button>
          </>
        ) : (
          <>
            <button disabled={busy} className="btn" onClick={() => act('keep')}>
              Keep my wording
            </button>
            {!isRemote(data.settings.model) && (
              <button disabled={busy} className="btn primary" onClick={() => act('preview')}>
                Preview update
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}
