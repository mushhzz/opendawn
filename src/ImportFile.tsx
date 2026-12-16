import { useEffect, useMemo, useState } from 'react'
import { DownloadSimple, FileArrowUp, CircleNotch } from '@phosphor-icons/react'
import { type Artifact, type ArtifactKind, type Attachment, artifactLabels } from '../shared/app.ts'
import { canImport, csvRows, slideParts } from '../shared/formats.ts'
import { Modal, FileMark } from './ui.tsx'
import { request, useApp } from './workspace.tsx'

type Imported = { kind: ArtifactKind; title: string; body: string; notes: string[]; sheets?: string[] }
const types = '.docx,.pdf,.xlsx,.csv,.tsv,.pptx,.txt,.md,.markdown'

function Sample({ value }: { value: Imported }) {
  const rows = useMemo(() => (value.kind === 'sheet' ? csvRows(value.body) : undefined), [value])
  const slides = useMemo(() => (value.kind === 'slides' ? slideParts(value.body) : undefined), [value])
  const summary = rows
    ? rows.length + ' rows'
    : slides
      ? slides.length + ' slides'
      : value.body.length.toLocaleString() + ' characters'
  return (
    <div className="import-sample">
      <div className="row">
        <FileMark size={16} kind={value.kind} />
        <span>
          {artifactLabels[value.kind]} · {summary}
        </span>
        <span className="spacer" />
        Preview
      </div>
      <div className="import-preview selectable" tabIndex={0} aria-label="File preview" role="region">
        {rows ? (
          <table>
            <tbody>
              {rows.slice(0, 8).map((row, i) => (
                <tr key={i}>
                  {row.slice(0, 12).map((cell, j) => (
                    <td key={j}>{cell.slice(0, 200)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        ) : slides ? (
          <ol>
            {slides.slice(0, 10).map((s, i) => (
              <li key={i}>{s.title}</li>
            ))}
          </ol>
        ) : (
          <p>
            {value.body.slice(0, 1800)}
            {value.body.length > 1800 ? '…' : ''}
          </p>
        )}
      </div>
    </div>
  )
}

/** Conversions stay in the local window until the user accepts the copy.
 * The normal file-save route creates a version without contacting a model. */
export function ImportFile({ attachment, selected }: { attachment?: Attachment; selected?: File }) {
  const { go, open, channel, refresh } = useApp()
  const [local, setLocal] = useState<File | undefined>(selected)
  const [sheet, setSheet] = useState(0)
  const [sheets, setSheets] = useState<string[]>([])
  const [preview, setPreview] = useState<Imported>()
  const [title, setTitle] = useState('')
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const [drag, setDrag] = useState(false)
  const file = local || attachment
  function choose(next?: File) {
    if (!next || saving) return
    setSheets([])
    setSheet(0)
    setProblem('')
    setPreview(undefined)
    setLocal(next)
  }
  useEffect(() => {
    if (!file) return
    const controller = new AbortController()
    const signal = controller.signal
    async function read() {
      setBusy(true)
      setProblem('')
      setPreview(undefined)
      try {
        if (!file || !canImport(file.name))
          throw Error('Choose a Word, Excel, PowerPoint, PDF, Markdown, CSV, TSV or plain text file.')
        if (file.size > 15 * 1024 * 1024 || !file.size) throw Error('Choose a non-empty file up to 15 MB.')
        const path = local
          ? '/import-preview?name=' + encodeURIComponent(file.name) + '&sheet=' + sheet
          : '/attachments/' + attachment!.id + '/import-preview?sheet=' + sheet
        const result = await request<Imported>(path, local || {}, 'POST', signal)
        if (signal.aborted) return
        setTitle(result.title.slice(0, 160))
        setSheets(result.sheets || [])
        setPreview(result)
      } catch (e) {
        if (!signal.aborted) setProblem(e instanceof Error ? e.message : 'Could not read the file.')
      } finally {
        if (!signal.aborted) setBusy(false)
      }
    }
    void read()
    return () => controller.abort()
  }, [file, sheet])
  const close = () => {
    if (!saving) open(null)
  }
  async function save() {
    if (!preview || !title.trim() || saving || busy) return
    setSaving(true)
    try {
      const copy = await request<Artifact>('/artifacts', {
        kind: preview.kind,
        title: title.trim(),
        channel: channel.id,
        body: preview.body,
      })
      await refresh()
      go({ view: 'file', id: copy.id, channel: copy.channel })
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'Could not create the file.')
    } finally {
      setSaving(false)
    }
  }
  return (
    <Modal
      title="Import a copy"
      className="import-file"
      close={close}
      footer={
        <>
          {attachment && (
            <a className="btn small original-file" href={'/api/attachments/' + attachment.id} download>
              <DownloadSimple size={14} />
              Original
            </a>
          )}
          <span className="spacer" />
          <button className="btn" disabled={saving} onClick={close}>
            Cancel
          </button>
          <button className="btn primary" disabled={!preview || !title.trim() || busy || saving} onClick={save}>
            {saving ? 'Creating…' : 'Create copy'}
          </button>
        </>
      }
    >
      <div className="modal-body stack">
        {attachment ? (
          <div className="row">
            <FileArrowUp size={20} />
            <strong className="truncate">{attachment.name}</strong>
          </div>
        ) : (
          <label
            className={'import-drop' + (drag ? ' over' : '')}
            onDragOver={(e) => {
              e.preventDefault()
              setDrag(true)
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => {
              e.preventDefault()
              setDrag(false)
              choose(e.dataTransfer.files[0])
            }}
          >
            <input
              type="file"
              aria-label="Choose file to import"
              disabled={saving}
              accept={types}
              onChange={(e) => {
                choose(e.target.files?.[0])
                e.currentTarget.value = ''
              }}
            />
            <FileArrowUp size={21} />
            <span className="truncate">{file?.name || 'Choose a file or drop it here'}</span>
            <small>
              {file ? 'Choose another file' : 'Word, Excel, PowerPoint, PDF, Markdown, TXT, CSV or TSV · 15 MB'}
            </small>
          </label>
        )}
        {sheets.length > 1 && (
          <label className="field">
            Worksheet
            <select value={sheet} disabled={busy || saving} onChange={(e) => setSheet(Number(e.target.value))}>
              {sheets.map((s, i) => (
                <option key={i} value={i}>
                  {s}
                </option>
              ))}
            </select>
          </label>
        )}
        {busy && (
          <div className="row muted" role="status">
            <CircleNotch className="spinning" size={16} />
            {/\.pdf$/i.test(file?.name || '')
              ? 'Reading this PDF locally. Scanned pages may take longer.'
              : 'Reading the file on this computer…'}
          </div>
        )}
        {problem && (
          <p className="import-error" role="alert">
            {problem}
          </p>
        )}
        {preview && (
          <>
            <label className="field">
              Copy name
              <input maxLength={160} value={title} disabled={saving} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <Sample value={preview} />
            {preview.notes.length > 0 && (
              <ul className="import-notes">
                {preview.notes.map((note, i) => (
                  <li key={i}>{note}</li>
                ))}
              </ul>
            )}
          </>
        )}
        <p className="form-note">
          Make saves an editable copy on this computer. The original stays unchanged. Importing doesn’t use a
          model.
        </p>
      </div>
    </Modal>
  )
}
