import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ChatCircle, Check, FileArrowUp, Trash } from '@phosphor-icons/react'
import { mainId } from '../../shared/app.ts'
import { type PastConversation, type ImportReview, type PastListing, maxImportBytes } from '../../shared/past.ts'
import { Empty, FilterBox, IconButton, Modal, Submit, cx, timeLabel } from '../ui.tsx'
import { request, useApp } from '../workspace.tsx'
import './past.css'

export function usePastSearch(query: string, enabled: boolean, amount = 10) {
  const [result, setResult] = useState<{ query: string; items: PastListing[]; error?: string; more?: boolean }>()
  useEffect(() => {
    if (!enabled) {
      setResult(undefined)
      return
    }
    const ac = new AbortController()
    const timer = window.setTimeout(
      async () => {
        try {
          const items: PastListing[] = []
          for (let start = 0; start <= amount; start += 100) {
            const n = Math.min(amount + 1 - start, 100)
            const more = await request<PastListing[]>(
              `/past?q=${encodeURIComponent(query.trim().slice(0, 500))}&limit=${n}&offset=${start}`,
              undefined,
              'GET',
              ac.signal,
            )
            items.push(...more)
            if (more.length < n) break
          }
          if (!ac.signal.aborted) setResult({ query, items: items.slice(0, amount), more: items.length > amount })
        } catch {
          if (!ac.signal.aborted) setResult({ query, items: [], error: 'Past chats couldn’t be searched.' })
        }
      },
      query ? 120 : 0,
    )
    return () => {
      ac.abort()
      clearTimeout(timer)
    }
  }, [query, enabled, amount])
  return enabled && result?.query === query ? result : undefined
}

const summary = (chat: PastConversation | PastListing, zone: string) => {
  const n = 'count' in chat ? chat.count : chat.messages.length
  return (
    chat.origin +
    ' · ' +
    n +
    (n === 1 ? ' message' : ' messages') +
    (chat.at ? ' · ' + timeLabel(chat.at, zone) : '')
  )
}

export function PastDialog({ id, query = '' }: { id?: string; query?: string }) {
  const { data, channel, go, open, notice, compose, refresh } = useApp()
  const [active, setActive] = useState(id)
  const [chat, setChat] = useState<PastConversation>()
  const [q, search] = useState(query)
  const [limit, setLimit] = useState(40)
  const [preview, setPreview] = useState<ImportReview>()
  const [inspect, setInspect] = useState<number>()
  const [chosen, select] = useState<Set<number>>(new Set())
  const [remove, confirmRemove] = useState(false)
  const [working, progress] = useState('')
  const [error, fail] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const worker = useRef<Worker | undefined>(undefined)
  const count = data.pastCount || 0
  const found = usePastSearch(q, count > 0 && !preview && !active, limit)
  const current = inspect !== undefined ? preview?.conversations[inspect] : chat
  const zone = data.settings.timezone
  const local = ['ollama', 'openai'].includes(data.settings.model.provider)
  const close = () => {
    if (!working) open(null)
  }
  function reset() {
    setActive(undefined)
    setChat(undefined)
    setInspect(undefined)
    confirmRemove(false)
    fail('')
    setLimit(40)
  }
  useEffect(() => () => worker.current?.terminate(), [])
  useEffect(() => {
    if (!active) return
    const abort = new AbortController()
    request<PastConversation>('/past/' + active, undefined, 'GET', abort.signal)
      .then((c) => {
        if (!abort.signal.aborted) setChat(c)
      })
      .catch((e) => {
        if (!abort.signal.aborted) fail(e.message)
      })
    return () => abort.abort()
  }, [active])

  const chooseFile = (file?: File) => {
    if (input.current) input.current.value = ''
    if (!file || working) return
    fail('')
    if (file.size > maxImportBytes) {
      fail('Choose an export under 96 MB.')
      return
    }
    if (!/\.json$/i.test(file.name)) {
      fail('Unzip the export and choose a conversation JSON file.')
      return
    }
    progress('Reading chats…')
    try {
      const current = new Worker(new URL('./parse.worker.ts', import.meta.url), { type: 'module' })
      worker.current = current
      current.onmessage = ({ data }: { data: { review?: ImportReview; error?: string } }) => {
        current.terminate()
        progress('')
        if (data.error) {
          fail(data.error)
          return
        }
        setPreview(data.review)
        select(new Set())
        setLimit(40)
        search('')
      }
      current.onerror = () => {
        current.terminate()
        progress('')
        fail('Couldn’t read that file. Choose a smaller conversation export.')
      }
      current.postMessage(file)
    } catch {
      progress('')
      fail('Unable to start the import. Try opening OpenDawn in a browser.')
    }
  }
  async function save() {
    if (!preview || !chosen.size || working) return
    let added = 0,
      duplicates = 0
    try {
      const batch: PastConversation[] = []
      let bytes = 0,
        done = 0
      const send = async () => {
        if (!batch.length) return
        progress(`Importing ${done + 1}–${done + batch.length} of ${chosen.size}`)
        const result = await request<{ added: number; duplicates: number }>('/past', batch)
        added += result.added
        duplicates += result.duplicates
        done += batch.length
        batch.length = 0
        bytes = 0
      }
      for (const i of chosen) {
        const c = preview.conversations[i]
        const size = new Blob([JSON.stringify(c)]).size
        if (bytes + size > 3 * 1024 * 1024 || batch.length >= 100) await send()
        batch.push(c)
        bytes += size
      }
      await send()
      await refresh()
      notice(
        'Imported ' +
          added +
          (added === 1 ? ' chat' : ' chats') +
          (duplicates ? ' · ' + duplicates + ' already saved' : ''),
      )
      setPreview(undefined)
      reset()
      select(new Set())
      search('')
    } catch (e) {
      fail(
        (added ? added + ' chats saved before the import stopped. ' : '') +
          (e instanceof Error ? e.message : 'Import failed.'),
      )
    } finally {
      progress('')
    }
  }
  const discard = async () => {
    if (!active) return
    try {
      await request('/past/' + active, {}, 'DELETE')
      await refresh()
      reset()
      notice('Removed from past chats')
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Couldn’t remove this chat.')
    }
  }
  const resume = () => {
    if (!chat || !active) return
    const target = channel.kind === 'session' ? mainId : channel.id
    go({ view: 'chat', channel: target })
    compose({ channel: target, past: { id: active, title: chat.title, origin: chat.origin }, focus: true })
  }
  function toggle(i: number) {
    select((before) => {
      const next = new Set(before)
      if (next.has(i)) next.delete(i)
      else next.add(i)
      return next
    })
  }
  const candidates = preview?.conversations
    .map((v, i) => ({ v, i }))
    .filter(({ v }) => !q || v.title.toLowerCase().includes(q.toLowerCase()))
  const all = !!candidates?.length && candidates.every(({ i }) => chosen.has(i))
  const footer = current ? (
    remove ? (
      <>
        <button className="btn" onClick={() => confirmRemove(false)}>
          Cancel
        </button>
        <Submit className="btn destructive" onClick={discard}>
          Remove chat
        </Submit>
      </>
    ) : (
      <>
        {active && <IconButton icon={Trash} label="Remove past chat" onClick={() => confirmRemove(true)} />}
        <div className="spacer" />
        {inspect !== undefined ? (
          <button
            className="btn primary"
            onClick={() => {
              toggle(inspect)
              reset()
            }}
          >
            {chosen.has(inspect) ? 'Deselect' : 'Select chat'}
          </button>
        ) : (
          <button className="btn primary" onClick={resume}>
            Continue in chat
          </button>
        )}
      </>
    )
  ) : preview ? (
    <>
      <small className="muted">{chosen.size} selected</small>
      <div className="spacer" />
      <button
        className="btn"
        disabled={!!working}
        onClick={() => {
          setPreview(undefined)
          reset()
          search('')
        }}
      >
        Cancel
      </button>
      <Submit disabled={!chosen.size || !!working} onClick={save}>
        Import
      </Submit>
    </>
  ) : undefined

  return (
    <Modal
      className="past-dialog"
      title={current ? 'Past conversation' : preview ? 'Choose conversations' : 'Past chats'}
      close={close}
      footer={footer}
    >
      <input
        hidden
        type="file"
        accept=".json,application/json"
        ref={input}
        aria-label="Conversation export"
        onChange={(e) => chooseFile(e.target.files?.[0])}
      />
      {current || active ? (
        <>
          <div className="past-tools row">
            <IconButton label="Back to past chats" icon={ArrowLeft} onClick={reset} />
            <div>
              <strong>{current?.title || 'Opening conversation…'}</strong>
              {current && <small>{summary(current, zone)}</small>}
            </div>
          </div>
          {current && (
            <>
              <div className="past-messages selectable" key={active || inspect}>
                {current.messages.map((m, i) => (
                  <div className={cx('past-bubble', m.role)} key={i}>
                    <small>{m.role === 'user' ? 'You' : current.origin}</small>
                    <p>{m.text}</p>
                  </div>
                ))}
              </div>
              {active && (
                <p className="past-caption">
                  {remove
                    ? 'Remove this conversation from search and automatic recall? Replies already in the workspace will stay.'
                    : 'Continue in chat attaches the end of this conversation, up to 15,000 characters. ' +
                      (local
                        ? 'Only a new message sends it to the local model.'
                        : 'Sending a new message shares that text with your selected online provider.')}
                </p>
              )}
            </>
          )}
        </>
      ) : (
        <>
          <div className="past-tools row">
            {preview || count > 0 ? (
              <FilterBox
                value={q}
                onChange={(v) => {
                  search(v)
                  setLimit(40)
                }}
                placeholder={preview ? 'Filter titles' : 'Search past chats'}
                focus
              />
            ) : (
              <strong>Bring in earlier conversations</strong>
            )}
            <span className="spacer" />
            {preview ? (
              <button
                type="button"
                disabled={!candidates?.length || !!working}
                className="btn"
                onClick={() =>
                  select((prev) => {
                    const next = new Set(prev)
                    for (const { i } of candidates || [])
                      if (all) next.delete(i)
                      else next.add(i)
                    return next
                  })
                }
              >
                {all ? 'Deselect all' : q ? 'Select matches' : 'Select all'}
              </button>
            ) : (
              <button type="button" className="btn" disabled={!!working} onClick={() => input.current?.click()}>
                <FileArrowUp size={16} />
                Choose file
              </button>
            )}
          </div>
          <p className="past-caption">
            {preview
              ? 'Preview any conversation before importing. Only selected chat text is added to search on this computer. ' +
                (preview.skipped ? preview.skipped + ' empty, unsupported or oversized chats were skipped.' : '')
              : 'Choose conversations.json from an unzipped Claude or ChatGPT export, or an OpenDawn JSON export. Only visible message text is imported.'}
          </p>
          <div className="past-results">
            {preview
              ? candidates?.slice(0, limit).map(({ v, i }) => (
                  <div key={i} className="past-choice">
                    <button
                      type="button"
                      className="past-select"
                      role="checkbox"
                      aria-label={'Select ' + v.title}
                      disabled={!!working}
                      aria-checked={chosen.has(i)}
                      onClick={() => toggle(i)}
                    >
                      <span>{chosen.has(i) && <Check size={12} weight="bold" />}</span>
                    </button>
                    <button disabled={!!working} onClick={() => setInspect(i)}>
                      <strong className="truncate">{v.title}</strong>
                      <small>{summary(v, zone)}</small>
                    </button>
                  </div>
                ))
              : found?.items.map((v) => (
                  <button key={v.id} className="past-hit" onClick={() => setActive(v.id)}>
                    <ChatCircle size={19} />
                    <span>
                      <strong className="truncate">{v.title}</strong>
                      <small className="truncate">{summary(v, zone)}</small>
                      <span className="truncate">{v.excerpt}</span>
                    </span>
                  </button>
                ))}
            {((preview && !candidates?.length) || (!preview && found && !found.items.length)) && (
              <Empty icon={ChatCircle} title={found?.error || 'No matching conversations'} />
            )}
            {!preview && !count && !working && (
              <Empty icon={ChatCircle} title="No past chats">
                <p>The file stays on this device. You’ll choose which chats to keep before anything is saved.</p>
              </Empty>
            )}
            {(preview ? (candidates?.length || 0) > limit : found?.more) && (
              <button className="text-btn" onClick={() => setLimit(limit + 40)}>
                Show more
              </button>
            )}
          </div>
        </>
      )}
      {working && (
        <p role="status" className="past-caption">
          {working}
        </p>
      )}
      {error && (
        <p role="alert" className="past-caption danger">
          {error}
        </p>
      )}
    </Modal>
  )
}
