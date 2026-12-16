import { useEffect, useId, useRef, useState, type MouseEvent } from 'react'
import { CircleNotch, FolderOpen } from '@phosphor-icons/react'
import './folder-picker.css'

type Purpose = 'plugin' | 'project'
type NativePicker = {
  postMessage(request: { action: 'choose'; purpose: Purpose }): Promise<unknown>
}

function nativePicker(): NativePicker | undefined {
  if (typeof window === 'undefined' || window.top !== window) return
  const host = window as Window & { webkit?: { messageHandlers?: { opendawnFolderPicker?: NativePicker } } }
  const picker = host.webkit?.messageHandlers?.opendawnFolderPicker
  return typeof picker?.postMessage === 'function' ? picker : undefined
}

function validPath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    path.startsWith('/') &&
    path.length > 1 &&
    path.length <= 2048 &&
    path.trim() === path &&
    !path.split('/').includes('..') &&
    !/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(path)
  )
}

export function useFolderPath() {
  const [path, setPath] = useState('')
  const [choosing, setChoosing] = useState(false)
  return { path, setPath, choosing, setChoosing }
}

/** The picker never submits a form. Connecting or browsing files requires a separate review. */
export function FolderPicker({
  purpose,
  field,
  disabled,
}: {
  purpose: Purpose
  field: ReturnType<typeof useFolderPath>
  disabled?: boolean
}) {
  const { path, setPath, choosing, setChoosing } = field
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const picker = nativePicker()
  const project = purpose === 'project'
  const help = project
    ? picker
      ? 'Review the path, then choose which files to share.'
      : 'Enter an absolute path. In Finder, select the folder and press ⌥⌘C to copy its path.'
    : picker
      ? 'Review the path before connecting. OpenDawn can read supported files in this folder and its subfolders.'
      : 'Paste the full path to an existing folder on this computer. OpenDawn can read supported files in its subfolders.'

  useEffect(() => () => setChoosing(false), [setChoosing])

  async function choose(event: MouseEvent<HTMLButtonElement>) {
    const target = input.current
    if (!picker || !target || !event.isTrusted || choosing || disabled) return
    setChoosing(true)
    setError('')
    try {
      const result = (await picker.postMessage({ action: 'choose', purpose })) as {
        status?: unknown
        path?: unknown
      } | null
      if (input.current !== target || result?.status === 'cancelled') return
      if (result?.status !== 'selected' || !validPath(result.path)) {
        setError('Choose one regular folder or enter its full path.')
        return
      }
      setPath(result.path)
      requestAnimationFrame(() => {
        if (input.current !== target) return
        target.focus()
        target.setSelectionRange(target.value.length, target.value.length)
      })
    } catch {
      if (input.current === target) setError('The folder picker is unavailable. Enter the path manually.')
    } finally {
      if (input.current === target) setChoosing(false)
    }
  }

  return (
    <div className="field folder-path-field">
      <div className="folder-path-head">
        <label htmlFor={id}>{project ? 'Local folder path' : 'Folder path'}</label>
        {picker && (
          <button
            type="button"
            className="btn small border folder-picker-action"
            data-opendawn-folder={purpose}
            onClick={choose}
            disabled={disabled || choosing}
            aria-busy={choosing}
          >
            {choosing ? <CircleNotch className="spinning" aria-hidden /> : <FolderOpen aria-hidden />}
            Choose folder…
          </button>
        )}
      </div>
      <input
        id={id}
        ref={input}
        type="text"
        required
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        maxLength={2048}
        spellCheck={false}
        placeholder={project ? '/Users/you/Projects/website' : '~/Documents/Project'}
        aria-describedby={id + '-help'}
        value={path}
        title={path || undefined}
        readOnly={choosing}
        disabled={disabled}
        onChange={(event) => {
          setError('')
          setPath(event.target.value)
        }}
      />
      {picker && path.length > 46 && <code className="selectable folder-path-review">{path}</code>}
      <small id={id + '-help'}>{help}</small>
      {error && (
        <small role="alert" className="danger">
          {error}
        </small>
      )}
    </div>
  )
}
