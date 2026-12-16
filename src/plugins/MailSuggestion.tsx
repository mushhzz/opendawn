import { useEffect, useRef, useState } from 'react'
import { CircleNotch, ArrowClockwise } from '@phosphor-icons/react'
import type { Approval } from '../../shared/app.ts'
import { isRemote, modelLabel, sameModel } from '../../shared/goals.ts'
import { request, useApp, type Overlay } from '../workspace.tsx'
import { Modal } from '../ui.tsx'

export function MailSuggestion({ id, updatedAt, mode }: Extract<Overlay, { name: 'mailSuggestion' }>) {
  const { data, open, mutate, notice } = useApp()
  const a = data.approvals.find((v) => v.id === id)
  const mail = a?.action.type === 'draft_email' || a?.action.type === 'send_email' ? a.action : undefined
  const [model] = useState(data.settings.model)
  const [style, setStyle] = useState('')
  const [suggestion, setSuggestion] = useState('')
  const [sharing, share] = useState(false)
  const [state, status] = useState<'ready' | 'busy' | 'saving'>('ready')
  const [error, setError] = useState('')
  const running = useRef<AbortController | undefined>(undefined)
  const personalize = mode === 'personalize'
  const remote = isRemote(model)
  const stale =
    !mail || !a || a.updatedAt !== updatedAt || a.state !== 'pending' || !sameModel(model, data.settings.model)
  const busy = state === 'busy'
  const saving = state === 'saving'
  const skills = data.notes.filter((n) => n.enabled && n.kind === 'skill' && n.body.length <= 1500)
  const allowed = !stale && !saving && (!remote || sharing) && (!personalize || !!style.trim())

  async function preview() {
    if (running.current || !allowed) return
    const controller = new AbortController()
    running.current = controller
    setError('')
    status('busy')
    try {
      const next = await request<{ body: string }>(
        '/approvals/' + encodeURIComponent(id) + '/suggest',
        {
          updatedAt,
          mode,
          model,
          style: personalize ? style : undefined,
          share: remote && sharing,
        },
        'POST',
        controller.signal,
      )
      if (!controller.signal.aborted) setSuggestion(next.body)
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Couldn’t edit this draft.')
    } finally {
      if (running.current === controller) {
        running.current = undefined
        status('ready')
      }
    }
  }
  useEffect(() => {
    // Local “Shorten” already specifies the full request. Defer until after
    // mounting to avoid duplicate dispatch if the mount is replayed.
    const launch = !personalize && !remote && !stale ? setTimeout(() => void preview(), 0) : undefined
    return () => {
      clearTimeout(launch)
      running.current?.abort()
      running.current = undefined
    }
  }, [])
  useEffect(() => {
    if (stale) running.current?.abort()
  }, [stale])
  const close = () => {
    if (saving) return
    running.current?.abort()
    open(null)
  }
  const editStyle = (text: string) => {
    setStyle(text)
    setSuggestion('')
    share(false)
    setError('')
  }
  const save = async () => {
    if (!mail || !allowed || !suggestion.trim() || busy) return
    status('saving')
    // Match the original revision and leave routing untouched. This only
    // replaces the body on the pending review, exactly like the Edit form.
    const result = await mutate<Approval>(
      '/approvals/' + encodeURIComponent(id),
      { updatedAt, action: { ...mail, body: suggestion } },
      'PUT',
    )
    if (!result) {
      status('ready')
      return
    }
    open(null)
    notice('Draft updated. Nothing was sent.')
  }
  return (
    <Modal
      title={personalize ? 'Personalize my writing' : 'Shorten email'}
      className="draft-refine"
      close={close}
      footer={
        <>
          <button type="button" className="btn" disabled={saving} onClick={close}>
            {busy ? 'Stop' : stale ? 'Close' : 'Cancel'}
          </button>
          {!stale && <div className="spacer" />}
          {!stale && !busy && (
            <>
              <button
                className={suggestion ? 'btn' : 'btn primary'}
                type="button"
                disabled={!allowed}
                onClick={preview}
              >
                {suggestion ? (
                  <>
                    <ArrowClockwise size={15} />
                    Try again
                  </>
                ) : error ? (
                  'Try again'
                ) : (
                  'Preview changes'
                )}
              </button>
              {suggestion && (
                <button
                  className="btn primary"
                  type="button"
                  disabled={!allowed || !suggestion.trim() || suggestion === mail?.body}
                  onClick={save}
                >
                  {saving ? 'Saving…' : 'Use this draft'}
                </button>
              )}
            </>
          )}
        </>
      }
    >
      <div className="modal-body draft-suggestion">
        {stale ? (
          <p role="alert">This email or model has changed. Reopen the current draft.</p>
        ) : (
          <>
            <p className="form-note">
              Only the body will change. Your subject and recipients stay the same. Nothing is sent.
            </p>
            <details open={!suggestion && !busy}>
              <summary>Original email</summary>
              <p className="mail-original">{mail.body}</p>
            </details>
            {personalize && (
              <>
                {!!skills.length && (
                  <label className="field">
                    Start with a saved skill
                    <select
                      value={skills.find((n) => n.body === style)?.id || ''}
                      disabled={busy || saving}
                      onChange={(e) => editStyle(skills.find((n) => n.id === e.currentTarget.value)?.body || '')}
                    >
                      <option value="">My own instructions</option>
                      {skills.map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.title}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="field">
                  How should it sound?
                  <textarea
                    data-autofocus
                    rows={3}
                    className="input"
                    value={style}
                    maxLength={1500}
                    onChange={(e) => editStyle(e.target.value)}
                    disabled={busy || saving}
                    placeholder="Warm and direct. Use Australian spelling. Sign off with Cheers."
                  />
                </label>
              </>
            )}
            {remote ? (
              <label className="draft-share">
                <input
                  type="checkbox"
                  checked={sharing}
                  disabled={busy || saving}
                  onChange={(e) => share(e.target.checked)}
                />
                <span>
                  Allow {modelLabel(model)} to receive the email body
                  {personalize ? ' and the writing instructions above' : ''} for this edit.
                </span>
              </label>
            ) : (
              <small className="form-note">Editing with {modelLabel(model)} on this computer.</small>
            )}
            {busy && (
              <p role="status" className="row">
                <CircleNotch size={17} className="spinning" />
                Preparing a suggestion…
              </p>
            )}
            {error && (
              <p className="danger" role="alert">
                {error}
              </p>
            )}
            {suggestion && (
              <>
                <label className="field">
                  Suggested wording
                  <textarea
                    className="input"
                    rows={7}
                    maxLength={12000}
                    value={suggestion}
                    onChange={(e) => setSuggestion(e.target.value)}
                    disabled={busy || saving}
                  />
                </label>
                <small className="form-note">Check the names, details and meaning before using this draft.</small>
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
