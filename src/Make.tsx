import { workspaceFetch } from './connection.ts'
import { SidebarToggle, MakeMark } from './controls.tsx'
import { useState, useRef, useMemo } from 'react'
import {
  ArrowBendDownLeft,
  ArrowRight,
  BookOpen,
  Cards,
  CaretLeft,
  ChartBar,
  Copy,
  DotsThree,
  DownloadSimple,
  FileArrowUp,
  FunnelSimple,
  ListBullets,
  ListChecks,
  ListDashes,
  MagnifyingGlass,
  Paperclip,
  PencilSimple,
  Plus,
  PushPin,
  PushPinSlash,
  Sparkle,
  SquaresFour,
  Trash,
  X,
} from '@phosphor-icons/react'
import { type Artifact, type ArtifactKind, type Attachment, artifactLabels, artifactKinds } from '../shared/app.ts'
import { extension } from '../shared/formats.ts'
import { useApp, useLocal, useSmall, request } from './workspace.tsx'
import {
  cx,
  fileIcons,
  FileMark,
  IconButton,
  Menu,
  Item,
  Line,
  Tip,
  Empty,
  relative,
  Segments,
  FilterBox,
  useAutoSize,
} from './ui.tsx'
import { AccountMenu } from './Navigation.tsx'
import { blank, starters, type Starter } from './templates.ts'
import './make.css'

export const office: Partial<Record<ArtifactKind, string>> = {
  document: 'docx',
  whiteboard: 'docx',
  sheet: 'xlsx',
  data: 'xlsx',
  slides: 'pptx',
}
const formatNames: Record<string, string> = {
  md: 'Markdown',
  docx: 'Word document',
  xlsx: 'Excel workbook',
  pptx: 'PowerPoint',
  html: 'HTML',
  csv: 'CSV',
  pdf: 'PDF',
}
export function FileDownloads({ file, version }: { file: Artifact; version?: number }) {
  const { notice } = useApp()
  const pdf = ['document', 'whiteboard', 'slides'].includes(file.kind)
  const formats = [office[file.kind], pdf ? 'pdf' : undefined, extension[file.kind]].filter(Boolean) as string[]
  return (
    <>
      {formats.map((ext) => (
        <Item
          icon={DownloadSimple}
          key={ext}
          onClick={async () => {
            const link = document.createElement('a')
            const revision = version ?? (ext === 'pdf' ? file.version : undefined)
            link.href =
              '/api/artifacts/' + file.id + '/download?format=' + ext + (revision ? '&version=' + revision : '')
            link.download = file.title + '.' + ext
            // Surface a missing local print engine or layout limit before the save
            // dialog. An error response must never be downloaded as a PDF.
            if (ext === 'pdf') {
              notice('Preparing PDF…')
              try {
                const response = await workspaceFetch(link.href, { headers: { 'X-OpenDawn': '1' } })
                if (!response.ok || !response.headers.get('content-type')?.startsWith('application/pdf')) {
                  const error = await response.json().catch(() => ({}))
                  notice(error.error || 'Couldn’t prepare this PDF.')
                  return
                }
                const name = response.headers.get('content-disposition')?.match(/filename\*=UTF-8''(.+)/i)?.[1]
                if (name) link.download = decodeURIComponent(name)
                const href = URL.createObjectURL(await response.blob())
                link.href = href
                setTimeout(() => URL.revokeObjectURL(href), 60000)
                notice('PDF ready')
              } catch {
                notice('Couldn’t prepare this PDF. Check the local app and try again.')
                return
              }
            }
            document.body.append(link)
            link.click()
            link.remove()
          }}
        >
          {formatNames[ext]} <span className="muted">.{ext}</span>
        </Item>
      ))}
    </>
  )
}
export function FileMenu({
  file,
  disabled = false,
  panel = false,
}: {
  file: Artifact
  disabled?: boolean
  panel?: boolean
}) {
  const { go, mutate, open, notice, confirm, route } = useApp()
  const path = '/artifacts/' + file.id
  const duplicate = async () => {
    const f = await mutate<Artifact>(path + '/duplicate')
    if (f) go({ view: 'file', id: f.id, channel: f.channel })
  }
  const remove = () =>
    confirm(
      'Delete file?',
      '“' + file.title + '” and all of its saved versions and comments will be deleted.',
      'Delete',
      async () => {
        if (await mutate(path, {}, 'DELETE')) {
          notice('File deleted')
          if (route.view === 'file' && route.id === file.id) go({ view: 'make' }, true)
        }
      },
    )
  return (
    <Menu
      align="end"
      trigger={
        <button className="icon-btn file-menu" aria-label={'Options for ' + file.title}>
          <DotsThree weight="bold" size={18} />
        </button>
      }
    >
      {!panel && (
        <Item icon={ArrowRight} onClick={() => go({ view: 'file', id: file.id, channel: file.channel })}>
          Open
        </Item>
      )}
      <Item icon={PencilSimple} onClick={() => open({ name: 'rename', type: 'artifacts', id: file.id })}>
        Rename
      </Item>
      <Item
        icon={file.pinned ? PushPinSlash : PushPin}
        onClick={() => mutate(path, { pinned: !file.pinned }, 'PATCH')}
      >
        {file.pinned ? 'Unpin' : 'Pin'}
      </Item>
      <Item icon={Copy} disabled={disabled} onClick={duplicate}>
        Make a copy
      </Item>
      {file.task && (
        <Item
          icon={ListChecks}
          disabled={disabled}
          onClick={() => go({ view: 'task', id: file.task, channel: file.channel })}
        >
          View task
        </Item>
      )}
      {!panel && (
        <>
          <Line />
          <FileDownloads file={file} />
        </>
      )}
      <Line />
      <Item danger icon={Trash} disabled={disabled} onClick={remove}>
        Delete
      </Item>
    </Menu>
  )
}

export function MakeThumbnail({
  file,
  starter = false,
}: {
  file: Pick<Artifact, 'title' | 'kind' | 'preview' | 'thumbnail'>
  starter?: boolean
}) {
  const { kind, title, preview, thumbnail } = file
  const cover = thumbnail && 'heading' in thumbnail ? thumbnail : undefined
  const cells = thumbnail && 'cells' in thumbnail ? thumbnail.cells : undefined
  const Icon =
    kind === 'whiteboard' ? BookOpen : kind === 'sheet' ? ListChecks : kind === 'data' ? ChartBar : fileIcons[kind]
  const slide = kind === 'slides'
  return (
    <div className={cx('make-thumb', kind, starter && 'starter')} aria-hidden>
      {slide ? (
        <div className="thumb-slide">
          <small>{starter ? 'Company update' : cover ? title : 'Presentation'}</small>
          <strong>{cover?.heading || title}</strong>
          <small>
            {starter
              ? 'Progress, lessons and next steps'
              : (cover?.subtitle ?? preview.replace(title, '').slice(0, 50))}
          </small>
        </div>
      ) : kind === 'document' ? (
        <div className="thumb-doc">
          <strong>{title}</strong>
          <p>{preview.replace(title, '').replace(/[#*_]/g, '').trim().slice(0, 185)}</p>
        </div>
      ) : starter && kind === 'design' ? (
        <div className="thumb-poster">
          <span>Open studio</span>
          <b>After hours</b>
          <small>Friday · 6–9 PM</small>
        </div>
      ) : starter && kind === 'motion' ? (
        <div className="thumb-motion">
          <small>Chapter one</small>
          <strong>A new season</strong>
        </div>
      ) : starter && kind === 'data' ? (
        <div className="thumb-sheet template-data">
          {preview
            .split(/[\n,]/)
            .slice(0, 18)
            .map((cell, i) => (
              <span key={i}>{cell}</span>
            ))}
        </div>
      ) : cells?.[0]?.length ? (
        <div
          className="thumb-sheet"
          style={{ gridTemplateColumns: 'repeat(' + cells[0].length + ', minmax(0,1fr))' }}
        >
          {cells.map((row, r) =>
            row.map((cell, c) => (
              <span className={r === 0 ? 'heading' : undefined} key={r + '-' + c}>
                {cell}
              </span>
            )),
          )}
        </div>
      ) : (
        <Icon size={28} weight="regular" />
      )}
    </div>
  )
}
function Tile({ file }: { file: Artifact }) {
  const { go } = useApp()
  const mark =
    file.openedAt && file.openedAt >= file.updatedAt ? 'Opened' : file.version > 1 ? 'Edited' : 'Created'
  return (
    <div className="make-tile">
      <button className="tile-open" onClick={() => go({ view: 'file', channel: file.channel, id: file.id })}>
        <MakeThumbnail file={file} />
        <span className="make-tile-copy">
          <strong className="truncate">
            {file.pinned && <PushPin weight="fill" size={12} />}
            {file.title}
          </strong>
          <small>
            {mark} {relative(Math.max(file.openedAt || 0, file.updatedAt))}
          </small>
        </span>
      </button>
      <FileMenu file={file} />
    </div>
  )
}
function StarterTile({
  starter,
  create,
  choose,
}: {
  starter: Starter
  create: (s: Starter) => Promise<void>
  choose: (s: Starter) => void
}) {
  const Icon = fileIcons[starter.kind]
  return (
    <div className="make-tile">
      <button className="tile-open" onClick={() => create(starter)}>
        <MakeThumbnail starter file={{ ...starter, preview: starter.body }} />
        <span className="make-tile-copy">
          <strong className="truncate">{starter.title}</strong>
          <small>
            {artifactLabels[starter.kind]}
            {starter.kind === 'data' ? ' · Example data' : ''}
          </small>
        </span>
      </button>
      <Menu
        align="end"
        trigger={
          <button className="icon-btn file-menu" aria-label={'Options for ' + starter.title}>
            <DotsThree weight="bold" size={18} />
          </button>
        }
      >
        <Item icon={Icon} onClick={() => create(starter)}>
          Use template
        </Item>
        <Item icon={Sparkle} onClick={() => choose(starter)}>
          Describe a variation
        </Item>
      </Menu>
    </div>
  )
}

export function Make() {
  const { data, channel, send, mutate, go, open, route, sidebar, setSidebar, small, notice } = useApp()
  const [mode, setMode] = useLocal<'grid' | 'list'>('make.mode', 'grid')
  const [kind, setKind] = useState<ArtifactKind | undefined>(route.kind || 'page')
  const [text, setText] = useState('')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<ArtifactKind | 'pinned' | 'all'>('all')
  const [search, showSearch] = useState(false)
  const [all, showAll] = useState(false)
  const [working, setWorking] = useState(false)
  const [dropping, setDropping] = useState(false)
  const [loading, setLoading] = useState(false)
  const [files, setFiles] = useState<Attachment[]>([])
  const field = useAutoSize(text, 106)
  const picker = useRef<HTMLInputElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const narrow = useSmall(1030)
  const list = useMemo(
    () =>
      [...data.artifacts]
        .filter(
          (f) =>
            (filter === 'all' || (filter === 'pinned' ? f.pinned : f.kind === filter)) &&
            (f.title + ' ' + f.preview).toLowerCase().includes(query.trim().toLowerCase()),
        )
        .sort(
          (a, b) =>
            Number(b.pinned) - Number(a.pinned) ||
            Math.max(b.openedAt || 0, b.updatedAt) - Math.max(a.openedAt || 0, a.updatedAt),
        ),
    [data.artifacts, query, filter],
  )
  const focus = () => requestAnimationFrame(() => field.current?.focus())
  const choose = (k: ArtifactKind) => {
    setKind(k)
    if (all) showAll(false)
    root.current?.scrollTo({ top: 0, behavior: 'smooth' })
    focus()
  }
  const create = async (s: Pick<Starter, 'title' | 'kind' | 'body'>) => {
    if (working) return
    setWorking(true)
    const f = await mutate<Artifact>('/artifacts', { ...s, channel: channel.id })
    if (f) go({ view: 'file', id: f.id, channel: f.channel })
    setWorking(false)
  }
  const submit = async () => {
    if (working || loading || !text.trim()) return
    setWorking(true)
    const message = await send({
      channel: channel.id,
      text: text.trim(),
      kind: kind || undefined,
      attachments: files.map((f) => f.id),
    })
    if (message)
      go(
        message.task && !small
          ? { view: 'task', id: message.task, channel: message.channel }
          : { view: 'chat', channel: message.channel },
      )
    setWorking(false)
  }
  const attach = async (blobs: File[]) => {
    if (loading || !blobs.length) return
    if (blobs.length + files.length > 8) return notice('Choose up to eight files.')
    setLoading(true)
    try {
      for (const file of blobs) {
        if (file.size > 15 * 1024 * 1024) throw new Error('Each file must be under 15 MB.')
        const next = await request<Attachment>('/attachments?name=' + encodeURIComponent(file.name), file)
        setFiles((prev) => [...prev, next])
      }
    } catch (e) {
      notice(e instanceof Error ? e.message : 'Upload failed.')
    } finally {
      setLoading(false)
    }
  }
  const closeSearch = () => {
    setQuery('')
    showSearch(false)
  }
  const showGallery = all || search || list.length > 0
  const selected = kind && artifactLabels[kind]
  const heading = showGallery ? (all ? 'All files' : 'Recent') : 'Start from a template'
  return (
    <section
      className="make-view"
      aria-label="Make"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          setDropping(true)
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDropping(false)
        if (e.dataTransfer.files.length !== 1) return notice('Drop one file at a time to import it.')
        open({ name: 'import', selected: e.dataTransfer.files[0] })
      }}
    >
      {dropping && (
        <div className="make-drop">
          <FileArrowUp size={27} />
          Drop a file to import an editable copy
        </div>
      )}
      <header className="make-header">
        {all ? (
          <IconButton
            label="Back to Make"
            icon={CaretLeft}
            onClick={() => {
              showAll(false)
              closeSearch()
              setFilter('all')
            }}
          />
        ) : (
          (!sidebar || narrow) && (
            <IconButton
              label="Open sidebar"
              icon={small ? ListDashes : SidebarToggle}
              className={small ? 'round-btn' : ''}
              size={small ? 22 : 18}
              onClick={() => setSidebar(true)}
            />
          )
        )}
        {!small && <MakeMark />}
        <strong>{all ? 'All files' : 'Make'}</strong>
        <span className="spacer" />
        {small ? <AccountMenu mobile /> : null}
      </header>
      <div className="make-scroll" ref={root}>
        <div className="make-container">
          {!all && (
            <section className="make-hero">
              <div className="make-hero-content">
                <h1>Make something that works for you</h1>
                <div className="make-entry">
                  <input
                    type="file"
                    multiple
                    hidden
                    aria-label="Reference files"
                    ref={picker}
                    onChange={(e) => {
                      void attach(Array.from(e.target.files || []))
                      e.currentTarget.value = ''
                    }}
                  />
                  {(files.length > 0 || loading) && (
                    <div className="make-upload">
                      {files.map((f) => (
                        <button
                          className="btn small"
                          key={f.id}
                          onClick={() => {
                            setFiles(files.filter((x) => x.id !== f.id))
                            void mutate('/attachments/' + f.id, {}, 'DELETE')
                          }}
                        >
                          <span className="truncate">{f.name}</span>
                          <X size={13} />
                        </button>
                      ))}
                      {loading && 'Adding files…'}
                    </div>
                  )}
                  <div className={cx('format-control', kind)}>
                    <Menu
                      side="bottom"
                      trigger={
                        kind ? (
                          <button aria-label={'Choose format · ' + selected} className="format-trigger">
                            <FileMark kind={kind} size={16} />
                            {selected}
                          </button>
                        ) : (
                          <button aria-label="Choose format" className="icon-btn">
                            <Plus size={18} />
                          </button>
                        )
                      }
                    >
                      {artifactKinds.map((k) => (
                        <Item key={k} selected={kind === k} icon={fileIcons[k]} onClick={() => choose(k)}>
                          {artifactLabels[k]}
                        </Item>
                      ))}
                      <Line />
                      <Item icon={FileArrowUp} onClick={() => open({ name: 'import' })}>
                        Import a copy
                      </Item>
                      <Item icon={Paperclip} onClick={() => picker.current?.click()}>
                        Add reference files
                      </Item>
                      <Item icon={Plus} onClick={() => create(blank(kind || 'document'))}>
                        Start blank
                      </Item>
                    </Menu>
                    {kind && (
                      <button
                        aria-label="Remove format"
                        className="format-remove"
                        onClick={() => {
                          setKind(undefined)
                          focus()
                        }}
                      >
                        <X size={12} />
                      </button>
                    )}
                  </div>
                  <textarea
                    aria-label="Describe what to build"
                    ref={field}
                    value={text}
                    rows={1}
                    maxLength={20000}
                    onChange={(e) => setText(e.target.value)}
                    placeholder={
                      kind === 'page'
                        ? 'Describe what to build'
                        : kind === 'slides'
                          ? 'Describe your presentation'
                          : 'What would you like to make?'
                    }
                    onKeyDown={(e) => {
                      if (
                        e.key === 'Enter' &&
                        !e.shiftKey &&
                        !e.nativeEvent.isComposing &&
                        (!small || e.metaKey || e.ctrlKey)
                      ) {
                        e.preventDefault()
                        void submit()
                      }
                    }}
                    onPaste={(e) => {
                      if (e.clipboardData.files.length) {
                        e.preventDefault()
                        void attach(Array.from(e.clipboardData.files))
                      }
                    }}
                  />
                  <IconButton
                    label="Create with OpenDawn"
                    icon={ArrowBendDownLeft}
                    size={17}
                    className={text.trim() ? 'make-send active' : 'make-send'}
                    onClick={submit}
                    disabled={!text.trim() || working || loading}
                  />
                </div>
              </div>
              {(['left', 'right'] as const).map((side, i) => (
                <div className={'make-art ' + side} key={side}>
                  <img alt="" src={i ? '/make-slides.svg' : '/make-doc.svg'} />
                  {(i ? (['slides', 'data', 'design'] as const) : (['document', 'page', 'sheet'] as const)).map(
                    (k) => (
                      <Tip key={k} label={artifactLabels[k]} side="top">
                        <button
                          aria-label={'Make a ' + artifactLabels[k].toLowerCase()}
                          onClick={() => choose(k)}
                        />
                      </Tip>
                    ),
                  )}
                </div>
              ))}
            </section>
          )}
          <div className="make-controls">
            {search ? (
              <FilterBox focus value={query} onChange={setQuery} placeholder="Search files" clear={closeSearch} />
            ) : (
              <h2>{heading}</h2>
            )}
            <span className="spacer" />
            {all && (
              <Menu
                align="end"
                trigger={
                  <button aria-label="Filter files" className={cx('icon-btn', filter !== 'all' && 'has-dot')}>
                    <FunnelSimple size={18} />
                  </button>
                }
              >
                <Item selected={filter === 'all'} onClick={() => setFilter('all')}>
                  All files
                </Item>
                <Item icon={PushPin} selected={filter === 'pinned'} onClick={() => setFilter('pinned')}>
                  Pinned
                </Item>
                <Line />
                {artifactKinds.map((k) => (
                  <Item key={k} icon={fileIcons[k]} selected={filter === k} onClick={() => setFilter(k)}>
                    {artifactLabels[k]}
                  </Item>
                ))}
              </Menu>
            )}
            {!search && (
              <IconButton
                label="Import a file"
                icon={FileArrowUp}
                size={17}
                onClick={() => open({ name: 'import' })}
              />
            )}
            {!search && (
              <IconButton label="Search files" icon={MagnifyingGlass} size={17} onClick={() => showSearch(true)} />
            )}
            {(!search || !small) && (
              <Segments<'grid' | 'list'>
                value={mode}
                choices={[
                  { value: 'grid', label: <SquaresFour size={17} />, name: 'Grid view' },
                  { value: 'list', label: <ListBullets size={17} />, name: 'List view' },
                ]}
                onChange={setMode}
                label="File view"
              />
            )}
            {!all &&
              !search &&
              (showGallery ? (
                <button onClick={() => showAll(true)} className="see-all">
                  See all
                </button>
              ) : (
                <Menu
                  align="end"
                  trigger={
                    <button className="see-all new-blank">
                      <Plus size={15} />
                      Blank
                    </button>
                  }
                >
                  {artifactKinds.map((k) => (
                    <Item key={k} icon={fileIcons[k]} onClick={() => create(blank(k))}>
                      {artifactLabels[k]}
                    </Item>
                  ))}
                </Menu>
              ))}
          </div>
          {showGallery && (
            <div className={'make-gallery ' + mode}>
              {list.slice(0, all || search ? undefined : 8).map((f) => (
                <Tile key={f.id} file={f} />
              ))}
            </div>
          )}
          {showGallery && !list.length && (
            <Empty icon={Cards} title={query || filter !== 'all' ? 'No matching files' : 'No files yet'}>
              <p>{query ? 'Try searching for another name.' : 'New files from chat and Make will appear here.'}</p>
            </Empty>
          )}
          {!all && !search && (
            <>
              {showGallery && (
                <div className="make-controls template-controls">
                  <h2>Start from a template</h2>
                  <span className="spacer" />
                  <Menu
                    align="end"
                    trigger={
                      <button className="see-all new-blank">
                        <Plus size={15} />
                        Blank
                      </button>
                    }
                  >
                    {artifactKinds.map((k) => (
                      <Item key={k} icon={fileIcons[k]} onClick={() => create(blank(k))}>
                        {artifactLabels[k]}
                      </Item>
                    ))}
                  </Menu>
                </div>
              )}
              <div className={'make-gallery ' + mode}>
                {starters.map((s) => (
                  <StarterTile
                    starter={s}
                    key={s.kind}
                    create={create}
                    choose={(tpl) => {
                      setText(tpl.prompt)
                      choose(tpl.kind)
                    }}
                  />
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  )
}
