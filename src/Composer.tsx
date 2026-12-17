import { workspaceKey } from './connection.ts'
import { isRemote, modelLabel } from '../shared/goals.ts'
import { CallMark, PhoneWave } from './controls.tsx'
import { useState, useEffect, useRef, type KeyboardEvent } from 'react'
import {
  ArrowBendDownLeft,
  ArrowUp,
  CalendarBlank,
  Browser,
  CaretDown,
  Cards,
  CircleNotch,
  Code,
  Envelope,
  File,
  FolderOpen,
  Globe,
  Image as Picture,
  ListChecks,
  Microphone,
  Paperclip,
  Plus,
  Quotes,
  Sparkle,
  Square,
  SquaresFour,
  Target,
  Waveform,
  TreeStructure,
  X,
} from '@phosphor-icons/react'
import { type Attachment, type Task, isRunning, type Compose } from '../shared/app.ts'
import { IconButton, Line, Menu, Item, cx, useAutoSize, FileMark } from './ui.tsx'
import { useApp, request } from './workspace.tsx'
import { canImport } from '../shared/formats.ts'
import { captureWindow } from './voice/screenshot.ts'
import { Dictate } from './voice/index.tsx'
import { useNativeFiles } from './native-files.ts'

type Draft = {
  text: string
  /** An inserted draft must be cleared before it can propose a chat preference. */
  typed?: boolean
  past?: import('../shared/past.ts').PastRef
  quote?: string
  sourceId?: string
  artifact?: string
  skill?: string
  files: Attachment[]
  intent?: Compose['intent']
}
const fresh = (): Draft => ({ text: '', files: [] })
function initial(key: string): Draft {
  try {
    return JSON.parse(sessionStorage.getItem(key) || 'null') || fresh()
  } catch {
    return fresh()
  }
}
function FileBlock({ file, remove }: { file: Attachment; remove?: () => void }) {
  const { open } = useApp()
  const label = file.name
  const ext = label.includes('.') ? label.split('.').pop()?.toUpperCase().slice(0, 5) : 'FILE'
  const displayName =
    remove && !file.image && label.lastIndexOf('.') > 0 ? label.slice(0, label.lastIndexOf('.')) : label
  const href = '/api/attachments/' + file.id
  const content = (
    <>
      {file.image ? (
        <img className="thumbnail" src={href + '?inline=1'} alt={label} />
      ) : (
        <>
          <span className="paper">
            {!remove && <File size={24} weight="thin" />}
            <small>{ext}</small>
          </span>
          <span className="truncate">{displayName}</span>
        </>
      )}
    </>
  )
  return (
    <span className={cx('file-block', file.image && 'photo')}>
      {file.image ? (
        <button type="button" onClick={() => open({ name: 'image', id: file.id })}>
          {content}
        </button>
      ) : (
        <a title={file.name} href={href} download>
          {content}
        </a>
      )}
      {!remove && canImport(label) && (
        <IconButton
          icon={Cards}
          label={'Import ' + label + ' into Make'}
          size={13}
          onClick={() => open({ name: 'import', id: file.id })}
        />
      )}
      {remove && <IconButton label={'Remove ' + label} icon={X} size={12} onClick={remove} />}
    </span>
  )
}
export function Attachments({ ids }: { ids: string[] }) {
  const { data } = useApp()
  return (
    <div className="attachments">
      {ids.map((id) => {
        const file = data.attachments.find((f) => f.id === id)
        return file ? <FileBlock file={file} key={id} /> : null
      })}
    </div>
  )
}
export function Composer({ task, compact = false }: { task?: Task; compact?: boolean }) {
  const {
    data,
    open,
    go,
    channel,
    route,
    mutate,
    send,
    confirm,
    notice,
    addition,
    consumed,
    online,
    small,
    overlay,
  } = useApp()
  const target = task?.channel || channel.id
  const key = workspaceKey('draft.' + (task?.id || target))
  const [draft, setDraft] = useState<Draft>(() => initial(key))
  const [pending, setPending] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [drag, setDrag] = useState(false)
  const [commands, setCommands] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [suggestion, setSuggestion] = useState(0)
  const input = useAutoSize(draft.text, small ? 148 : 210)
  const fileInput = useRef<HTMLInputElement>(null)
  const sending = useRef(false)
  const quote = data.messages.find((m) => m.id === draft.quote)
  const file = data.artifacts.find((a) => a.id === draft.artifact)
  const skill = data.notes.find((n) => n.id === draft.skill)
  const targetChannel = data.channels.find((c) => c.id === target) || channel
  const busy = data.messages.find(
    (m) => m.channel === target && isRunning(m.status) && (!task || m.task === task.id),
  )
  const canSend = Boolean(draft.text.trim() || draft.files.length)
  const set = (v: Partial<Draft>) => setDraft((d) => ({ ...d, ...v }))
  const focus = () => requestAnimationFrame(() => input.current?.focus())
  const active = task ? route.view === 'task' : route.view !== 'task'
  const enabledSkills = data.notes.filter((n) => n.kind === 'skill' && n.enabled)
  const choices = [
    {
      title: 'Morning brief',
      description: 'Review your day and open tasks',
      action: () => set({ text: 'Give me my morning brief.', intent: 'brief' }),
    },
    { title: 'Task', description: 'Start a background task', action: () => set({ text: '', intent: 'task' }) },
    ...(!task && targetChannel.kind !== 'session'
      ? [
          {
            title: 'Goal',
            description: 'Review a plan and work through several steps',
            action: () =>
              set({
                text: '',
                intent: 'goal',
                quote: undefined,
                artifact: undefined,
                past: undefined,
                sourceId: undefined,
                skill: undefined,
              }),
          },
        ]
      : []),
    {
      title: 'Remind me',
      description: 'Set a reminder in plain language',
      action: () => set({ text: 'Remind me ' }),
    },
    {
      title: 'New routine',
      description: 'Schedule a task',
      action: () => {
        set({ text: 'Schedule ' })
        focus()
      },
    },
    ...(!task && targetChannel.kind !== 'session'
      ? [
          {
            title: 'Review inbox',
            description: 'Sort recent mail locally',
            action: () => {
              set({ text: '' })
              open({ name: 'inbox' })
            },
          },
        ]
      : []),
    {
      title: 'Email',
      description: 'Prepare an email for review',
      action: () => set({ text: 'Draft an email to ', intent: 'email' }),
    },
    ...(!task && targetChannel.kind !== 'session'
      ? [
          {
            title: 'Search the web',
            description: 'Find sources to read',
            action: () => {
              set({ text: '' })
              open({ name: 'webSearch' })
            },
          },
        ]
      : []),
    {
      title: 'Browse',
      description: 'Look at a public website',
      action: () => set({ text: 'Open https://', intent: 'browser' }),
    },
    {
      title: 'Make',
      description: 'Create a file',
      action: () => {
        set({ text: '' })
        go({ view: 'make' })
      },
    },
    ...enabledSkills.map((n) => ({
      title: n.title,
      description: n.body,
      action: () => set({ text: '', skill: n.id }),
    })),
  ].filter((c) => c.title.toLowerCase().includes(draft.text.slice(1).toLowerCase()))
  // WebKit can refocus the previous value while a successful send clears the draft.
  const showCommands = commands && draft.text.startsWith('/') && !draft.text.includes('\n') && choices.length > 0
  async function upload(files: File[]) {
    if (!files.length || uploading) return
    if (draft.files.length + files.length > 8) {
      notice('Attach up to eight files per message.')
      return
    }
    const previousFocus = document.activeElement
    setUploading(true)
    try {
      for (const blob of files) {
        if (blob.size > 15 * 1024 * 1024) {
          notice(blob.name + ' is over 15 MB.')
          continue
        }
        const file = await request<Attachment>('/attachments?name=' + encodeURIComponent(blob.name), blob)
        setDraft((d) => ({ ...d, files: [...d.files, file] }))
        if (file.warning) notice(file.warning)
      }
    } catch (e) {
      notice(e instanceof Error ? e.message : 'Upload failed.')
    } finally {
      setUploading(false)
      // Finish in the draft only if the user hasn't moved to a different control.
      if (document.activeElement === previousFocus || document.activeElement === document.body)
        input.current?.focus()
    }
  }
  useNativeFiles({
    key,
    label: task?.title || targetChannel.title,
    active: active && !overlay && online && !uploading && !pending && !addition,
    remaining: 8 - draft.files.length,
    upload,
  })
  useEffect(() => {
    try {
      if (
        draft.past ||
        draft.text ||
        draft.files.length ||
        draft.sourceId ||
        draft.quote ||
        draft.artifact ||
        draft.skill
      )
        sessionStorage.setItem(key, JSON.stringify(draft))
      else sessionStorage.removeItem(key)
    } catch {}
    setExpanded(
      (input.current?.scrollHeight || 0) > 30 ||
        draft.files.length > 0 ||
        Boolean(quote || draft.past || draft.sourceId || file || skill || draft.intent || uploading),
    )
  }, [draft, key, quote, file, skill, uploading])
  useEffect(() => {
    if (!addition || addition.channel !== target || !active) return
    const { text, sourceId, quote, files, artifact, skill, past } = addition
    setDraft((d) => ({
      ...d,
      ...(past ? { past, intent: undefined, artifact: undefined, sourceId: undefined } : {}),
      ...(text !== undefined ? { text, typed: false } : {}),
      ...(sourceId ? { sourceId } : {}),
      ...(quote ? { quote } : {}),
      ...(artifact ? { artifact } : {}),
      ...(skill ? { skill } : {}),
    }))
    if (files) void upload(files)
    consumed()
    focus()
  }, [addition, active])
  useEffect(() => {
    if (!active || overlay) return
    function shortcut(e: globalThis.KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'u') {
        e.preventDefault()
        fileInput.current?.click()
      }
    }
    function over(e: DragEvent) {
      if (!e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
      setDrag(true)
    }
    function leave(e: DragEvent) {
      if (!e.relatedTarget) setDrag(false)
    }
    function drop(e: DragEvent) {
      setDrag(false)
      if (!e.dataTransfer?.files.length) return
      e.preventDefault()
      void upload(Array.from(e.dataTransfer.files))
    }
    window.addEventListener('keydown', shortcut)
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('keydown', shortcut)
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  }, [active, overlay, draft.files, uploading])
  async function submit(shareGoal = false) {
    if (sending.current || !canSend || !online || uploading) return
    if (task && busy) {
      notice('Wait for this step or stop it before replying.')
      return
    }
    const goalModel = task?.goal ? data.settings.model : undefined
    if (goalModel && isRemote(goalModel) && !shareGoal) {
      confirm(
        'Share this goal with ' + modelLabel(goalModel) + '?',
        'This reply can include your task conversation, the completed work, file excerpts and review notes. Audio stays on this device.',
        'Share and reply',
        () => submit(true),
      )
      return
    }
    sending.current = true
    setPending(true)
    const next = await send({
      goalModel,
      channel: target,
      past: draft.past?.id,
      text: draft.text.trim(),
      typed: draft.typed ? true : undefined,
      attachments: draft.files.map((f) => f.id),
      task: task?.id,
      quote: quote?.id,
      artifact: file?.id,
      sourceId: draft.sourceId,
      skill: skill?.id,
      intent: draft.intent,
    })
    if (next) {
      setDraft(fresh())
      setCommands(false)
      if (draft.intent === 'task' && !compact && !small && route.view === 'chat') go({ view: 'tasks' })
      if (!small) focus()
    }
    setPending(false)
    sending.current = false
  }
  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return
    if (showCommands) {
      if (e.key === 'Escape') {
        e.preventDefault()
        setCommands(false)
        return
      }
      if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
        e.preventDefault()
        setSuggestion((s) => (s + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length)
        return
      }
      if (['Enter', 'Tab'].includes(e.key)) {
        e.preventDefault()
        choices[suggestion]?.action()
        setCommands(false)
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && (!small || e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      void submit()
    }
  }
  const record = () => open({ name: 'recording', channel: target, task: task?.id })
  const placeholder = task
    ? 'Reply to task'
    : draft.intent === 'goal'
      ? 'Describe the result you want'
      : draft.intent === 'task'
        ? 'Describe your task'
        : targetChannel.kind === 'channel'
          ? 'Message ' + targetChannel.title
          : targetChannel.kind === 'session'
            ? 'Message session'
            : small
              ? 'Message'
              : 'Message OpenDawn'
  return (
    <div className={cx('composer-area', compact && 'compact')}>
      {drag && (
        <div className="drop-overlay">
          <Paperclip size={34} />
          Drop files to attach
        </div>
      )}
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        aria-label="Add files"
        onChange={(e) => {
          void upload(Array.from(e.target.files || []))
          e.currentTarget.value = ''
        }}
      />
      {showCommands && (
        <div className="menu commands" role="listbox">
          {choices.map((c, i) => (
            <button
              type="button"
              role="option"
              aria-selected={i === suggestion}
              key={c.title + i}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                c.action()
                setCommands(false)
                focus()
              }}
            >
              <span>/{c.title}</span>
              <small className="truncate">{c.description}</small>
            </button>
          ))}
        </div>
      )}
      <div className={cx('composer', expanded && 'expanded')}>
        {(draft.files.length > 0 || uploading) && (
          <div className="attachments">
            {draft.files.map((f) => (
              <FileBlock
                key={f.id}
                file={f}
                remove={() => {
                  set({ files: draft.files.filter((item) => item.id !== f.id) })
                  void mutate('/attachments/' + f.id, {}, 'DELETE')
                }}
              />
            ))}
            {uploading && <CircleNotch className="spinning" size={20} />}
          </div>
        )}
        {draft.past && (
          <div className="reply-chip">
            <Quotes />
            <button type="button" className="truncate" onClick={() => open({ name: 'past', id: draft.past!.id })}>
              {draft.past.title}
            </button>
            <IconButton label="Remove past chat" icon={X} size={14} onClick={() => set({ past: undefined })} />
          </div>
        )}
        {quote && (
          <div className="reply-chip">
            <Quotes />
            <span className="truncate">{quote.text || 'Message'}</span>
            <IconButton
              label="Remove quoted message"
              icon={X}
              size={14}
              onClick={() => set({ quote: undefined })}
            />
          </div>
        )}
        {file && (
          <div className="reply-chip">
            <FileMark kind={file.kind} size={15} />
            <span className="truncate">{file.title}</span>
            <IconButton label="Remove file" icon={X} size={14} onClick={() => set({ artifact: undefined })} />
          </div>
        )}
        {draft.sourceId && (
          <div className="reply-chip">
            <FolderOpen />
            <button onClick={() => open({ name: 'source', id: draft.sourceId! })}>Connected source</button>
            <IconButton label="Remove source" icon={X} size={14} onClick={() => set({ sourceId: undefined })} />
          </div>
        )}
        {(skill || draft.intent) && (
          <div className="reply-chip">
            <Sparkle />
            <span className="truncate">{skill?.title || draft.intent}</span>
            <IconButton
              label="Remove instruction"
              icon={X}
              size={14}
              onClick={() => set({ intent: undefined, skill: undefined })}
            />
          </div>
        )}
        <Menu
          align="start"
          side="top"
          trigger={
            <button type="button" className="icon-btn attach-btn" aria-label="Add to chat">
              <Plus size={small ? 23 : 19} />
            </button>
          }
        >
          <Item icon={Paperclip} onClick={() => fileInput.current?.click()} hint="⌘U">
            Add files
          </Item>
          <Item
            icon={Picture}
            onClick={async () => {
              try {
                await upload([await captureWindow()])
              } catch (error) {
                notice(error instanceof Error ? error.message : 'Couldn’t capture this window.')
              }
            }}
          >
            Take Window Screenshot
          </Item>
          <Item icon={Microphone} disabled={!online || Boolean(task && busy)} onClick={record}>
            Record voice message
          </Item>
          <Item icon={FolderOpen} onClick={() => open({ name: 'sources' })}>
            Add from connected apps
          </Item>
          {!task && targetChannel.kind !== 'session' && (
            <Item icon={Envelope} onClick={() => open({ name: 'inbox' })}>
              Review inbox
            </Item>
          )}
          <Line />
          {!task && targetChannel.kind !== 'session' && (data.pastCount || 0) > 0 && (
            <Item icon={Quotes} onClick={() => open({ name: 'past' })}>
              Add a past chat
            </Item>
          )}
          <Item icon={Cards} onClick={() => go({ view: 'make' })}>
            Make
          </Item>
          <Item icon={Code} onClick={() => open({ name: 'session' })}>
            New session
          </Item>
          <Item
            icon={ListChecks}
            onClick={() => {
              set({ intent: 'task' })
              focus()
            }}
          >
            Add a task
          </Item>
          {!task && targetChannel.kind !== 'session' && (
            <Item
              icon={Target}
              onClick={() => {
                set({
                  intent: 'goal',
                  quote: undefined,
                  artifact: undefined,
                  past: undefined,
                  sourceId: undefined,
                  skill: undefined,
                })
                focus()
              }}
            >
              Start a goal
            </Item>
          )}
          {!task && targetChannel.kind !== 'session' && (
            <Item icon={TreeStructure} onClick={() => open({ name: 'workflows', channel: targetChannel.id })}>
              Workflows
            </Item>
          )}
          <Item
            icon={CalendarBlank}
            onClick={() => {
              set({ text: draft.text ? draft.text.trimEnd() + ' every ' : 'Schedule ' })
              focus()
            }}
          >
            Schedule a task
          </Item>
          {!task && targetChannel.kind !== 'session' && (
            <Item icon={Globe} onClick={() => open({ name: 'webSearch' })}>
              Search the web
            </Item>
          )}
          {!task && targetChannel.kind !== 'session' && (
            <Item icon={Browser} onClick={() => open({ name: 'webSearch', tab: true })}>
              Share a tab
            </Item>
          )}
          <Item icon={Globe} onClick={() => open({ name: 'review', type: 'open_browser' })}>
            Open browser
          </Item>
          <Line />
          <Item icon={SquaresFour} onClick={() => open({ name: 'plugins' })}>
            Plugins
          </Item>
          <Item
            icon={Sparkle}
            onClick={() => {
              if (enabledSkills.length) {
                set({ text: '/' })
                setCommands(true)
                focus()
              } else open({ name: 'settings', section: 'Skills' })
            }}
          >
            Skills
          </Item>
        </Menu>
        <textarea
          rows={1}
          aria-label={placeholder}
          autoCapitalize="sentences"
          placeholder={placeholder}
          value={draft.text}
          ref={input}
          readOnly={pending}
          maxLength={20000}
          onKeyDown={onKey}
          onChange={(e) => {
            const text = e.target.value
            const type = (e.nativeEvent as InputEvent).inputType || ''
            const typed = (!draft.text || !!draft.typed) && !/paste|drop|yank|replacement/i.test(type)
            set({ text, typed })
            setSuggestion(0)
            setCommands(text.startsWith('/') && !text.includes('\n'))
          }}
          onPaste={(e) => {
            if (e.clipboardData.files.length) {
              e.preventDefault()
              void upload(Array.from(e.clipboardData.files))
            }
          }}
          onBlur={() => setCommands(false)}
          onFocus={() => setCommands(draft.text.startsWith('/'))}
        />
        <div className="composer-actions">
          <Dictate
            onText={(text) => {
              setDraft((d) => ({ ...d, text: (d.text + ' ' + text).trim(), typed: false }))
              focus()
            }}
            size={small ? 22 : 18}
          />
          {!compact && !small && (
            <Menu
              align="end"
              side="top"
              trigger={
                <button className="icon-btn mic-options" aria-label="Voice options" type="button">
                  <CaretDown size={10} weight="bold" />
                </button>
              }
            >
              <Item icon={Microphone} disabled={!online} onClick={record}>
                Record voice message
              </Item>
              <Item icon={Waveform} onClick={() => open({ name: 'voice' })}>
                Talk with OpenDawn
              </Item>
              <Item icon={Sparkle} onClick={() => open({ name: 'settings', section: 'General' })}>
                Voice settings
              </Item>
            </Menu>
          )}
          {canSend ? (
            <IconButton
              className="send-btn"
              label="Send message"
              icon={pending ? CircleNotch : small ? ArrowUp : ArrowBendDownLeft}
              disabled={uploading || pending || !online}
              onClick={() => submit()}
            />
          ) : busy ? (
            <IconButton
              className="stop-btn"
              icon={Square}
              label="Stop response"
              size={13}
              weight="fill"
              onClick={() => mutate('/messages/' + busy.id + '/stop')}
            />
          ) : (
            !compact && (
              <IconButton
                className="talk-btn"
                icon={small ? PhoneWave : CallMark}
                label="Talk with OpenDawn"
                size={small ? 23 : 18}
                onClick={() => open({ name: 'voice' })}
              />
            )
          )}
        </div>
      </div>
      {!compact && !small && (
        <div className="composer-caption">
          <span>OpenDawn is AI and can make mistakes.</span>
          {data.settings.model.provider !== 'ollama' && (
            <button onClick={() => open({ name: 'settings', section: 'Models' })}>
              {data.settings.model.provider === 'claude'
                ? 'Claude Code'
                : data.settings.model.provider === 'codex'
                  ? 'Codex'
                  : 'Local API'}
              <CaretDown size={12} />
            </button>
          )}
        </div>
      )}
    </div>
  )
}
