import {
  SidebarToggle,
  EverythingMark,
  MakeMark,
  TasksMark,
  DevicesMark,
  NewsMark,
  PhoneChat,
  PhoneTasks,
  PhoneMake,
} from './controls.tsx'
import { useRef, useState, type ReactNode } from 'react'
import {
  Archive,
  ArrowCounterClockwise,
  Bell,
  BookmarkSimple,
  CaretDown,
  CaretRight,
  DotsThree,
  FolderPlus,
  FunnelSimple,
  GearSix,
  Hash,
  Info,
  Keyboard,
  Laptop,
  MagnifyingGlass,
  Moon,
  PencilSimple,
  Plus,
  PushPin,
  PushPinSlash,
  SlidersHorizontal,
  SquaresFour,
  Sun,
  Trash,
  X,
} from '@phosphor-icons/react'
import { mainId, type Channel } from '../shared/app.ts'
import { useApp, useLocal } from './workspace.tsx'
import { Avatar, ChannelMark, cx, Empty, FilterBox, IconButton, Item, Menu, Line } from './ui.tsx'

function NewChannel({ children }: { children: ReactNode }) {
  const { open } = useApp()
  return (
    <Menu
      align="end"
      trigger={
        <button className="icon-btn" aria-label="Add a channel or group">
          {children}
        </button>
      }
    >
      <Item icon={Hash} onClick={() => open({ name: 'channel' })}>
        New channel
      </Item>
      <Item icon={FolderPlus} onClick={() => open({ name: 'channel', kind: 'group' })}>
        New group
      </Item>
    </Menu>
  )
}

function WorkspaceRow({ item, children }: { item: Channel; children?: ReactNode }) {
  const { data, route, go, open, mutate, confirm } = useApp()
  const [expanded, setExpanded] = useLocal('group.' + item.id, true)
  const isGroup = item.kind === 'group',
    session = item.kind === 'session'
  const unread = data.messages.some(
    (m) => m.channel === item.id && m.createdAt > item.lastRead && m.role === 'assistant' && !m.internal,
  )
  const patch = (d: Partial<Channel>) => mutate('/channels/' + item.id, d, 'PATCH')
  const select = () => {
    if (isGroup) setExpanded(!expanded)
    else
      go({
        channel: item.id,
        view: session ? 'project' : route.view === 'tasks' && window.innerWidth > 760 ? 'tasks' : 'chat',
      })
  }
  const remove = () =>
    confirm(
      'Delete ' + (isGroup ? 'group' : session ? 'session' : 'channel') + '?',
      isGroup
        ? 'Channels in this group will stay in the sidebar.'
        : 'Messages, tasks and schedules in “' + item.title + '” will be removed. Saved files will stay in Make.',
      'Delete',
      async () => {
        if ((await mutate('/channels/' + item.id, {}, 'DELETE')) && route.channel === item.id)
          go({ view: 'chat', channel: mainId }, true)
      },
    )
  return (
    <>
      <div className={cx('nav-row', item.id === route.channel && 'selected', session && 'session-row')}>
        <button onClick={select} className="nav-main" aria-expanded={isGroup ? expanded : undefined}>
          <ChannelMark channel={item} />
          <span className="truncate">{item.title}</span>
          {isGroup && (expanded ? <CaretDown size={12} /> : <CaretRight size={12} />)}
          {unread && item.id !== route.channel && <span className="unread" aria-label="Unread" />}
        </button>
        <Menu
          align="start"
          trigger={
            <button className="icon-btn row-more" aria-label={'Options for ' + item.title}>
              <DotsThree size={17} weight="bold" />
            </button>
          }
        >
          {isGroup && (
            <Item icon={Plus} onClick={() => open({ name: 'channel', parent: item.id })}>
              Add channel
            </Item>
          )}
          <Item icon={PencilSimple} onClick={() => open({ name: 'channel', id: item.id, kind: item.kind })}>
            {isGroup || session ? 'Rename' : 'Edit channel'}
          </Item>
          <Item icon={item.pinned ? PushPinSlash : PushPin} onClick={() => patch({ pinned: !item.pinned })}>
            {item.pinned ? 'Unpin' : 'Pin'}
          </Item>
          {!isGroup && (
            <Item
              icon={Archive}
              onClick={async () => {
                if ((await patch({ archived: !item.archived })) && item.id === route.channel)
                  go({ view: 'chat', channel: mainId })
              }}
            >
              {item.archived ? 'Restore' : 'Archive'}
            </Item>
          )}
          <Line />
          <Item icon={Trash} danger onClick={remove}>
            Delete
          </Item>
        </Menu>
      </div>
      {isGroup && expanded && <div className="nav-nested">{children}</div>}
    </>
  )
}

export function SessionList({ all = false }: { all?: boolean }) {
  const { data, open, go } = useApp()
  const [filter, setFilter] = useState('')
  const [archived, setArchived] = useState(false)
  const rows = data.channels
    .filter(
      (c) =>
        c.kind === 'session' && c.archived === archived && c.title.toLowerCase().includes(filter.toLowerCase()),
    )
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
  if (!all)
    return rows.length ? (
      <>
        {rows.slice(0, 6).map((item) => (
          <WorkspaceRow key={item.id} item={item} />
        ))}
      </>
    ) : (
      <div className="nav-empty">No active sessions</div>
    )
  return (
    <section className="panel sessions-panel">
      <header className="panel-head">
        <strong>Sessions</strong>
        <span className="spacer" />
        <IconButton icon={Plus} label="New session" onClick={() => open({ name: 'session' })} />
        <IconButton icon={X} label="Close sessions" onClick={() => go({ view: 'chat' })} />
      </header>
      <div className="panel-padding">
        <FilterBox value={filter} onChange={setFilter} placeholder="Search sessions" />
        <div className="tabs">
          <button className={cx(!archived && 'active')} onClick={() => setArchived(false)}>
            Recent
          </button>
          <button className={cx(archived && 'active')} onClick={() => setArchived(true)}>
            Archived
          </button>
        </div>
        {rows.map((item) => (
          <WorkspaceRow key={item.id} item={item} />
        ))}
        {!rows.length && (
          <Empty
            title={filter ? 'No matching sessions' : archived ? 'No archived sessions' : 'No active sessions'}
            icon={Laptop}
          >
            {!archived && (
              <button className="btn" onClick={() => open({ name: 'session' })}>
                <Plus />
                New session
              </button>
            )}
          </Empty>
        )}
      </div>
    </section>
  )
}

export function AccountMenu({ mobile = false }: { mobile?: boolean }) {
  const { data, open, mutate } = useApp()
  const prefs = data.settings
  const label =
    prefs.model.provider === 'ollama' || prefs.model.provider === 'openai'
      ? 'Local'
      : prefs.model.provider === 'claude'
        ? 'Claude Code'
        : 'Codex'
  const appearance =
    prefs.theme === 'dark' || (prefs.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
  return (
    <Menu
      align={mobile ? 'end' : 'start'}
      side={mobile ? 'bottom' : 'top'}
      className="account-menu"
      trigger={
        <button
          className={cx('profile', mobile && 'mobile-profile')}
          aria-label={mobile ? 'Account and settings' : undefined}
        >
          <Avatar name={prefs.name} />
          {!mobile && (
            <>
              <span className="truncate">
                {prefs.name} <span className="muted">· {label}</span>
              </span>
              <span className="sr-only">Account and settings</span>
            </>
          )}
        </button>
      }
    >
      <div className="menu-identity">
        <Avatar name={prefs.name} />
        <div>
          <strong>{prefs.name}</strong>
          <small>
            {label} · {prefs.model.model || 'Default model'}
          </small>
        </div>
      </div>
      <Line />
      <Item icon={GearSix} onClick={() => open({ name: 'settings' })} hint="⌘,">
        Settings
      </Item>
      <Item icon={SquaresFour} onClick={() => open({ name: 'plugins' })}>
        Plugins
      </Item>
      <Item icon={SlidersHorizontal} onClick={() => open({ name: 'settings', section: 'Models' })}>
        Choose model
      </Item>
      <Item icon={Bell} onClick={() => open({ name: 'settings', section: 'Notifications' })}>
        Notifications
      </Item>
      <Line />
      <Item
        icon={appearance ? Sun : Moon}
        onClick={() => mutate('/settings', { theme: appearance ? 'light' : 'dark' }, 'PATCH')}
      >
        {appearance ? 'Light' : 'Dark'} mode
      </Item>
      <Item icon={Keyboard} onClick={() => open({ name: 'shortcuts' })}>
        Keyboard shortcuts
      </Item>
      <Item icon={Info} onClick={() => open({ name: 'about' })}>
        About OpenDawn
      </Item>
    </Menu>
  )
}
export function Sidebar() {
  const { data, channel, go, open, route, sidebar, drawer, setSidebar, small, mutate } = useApp()
  const [filter, setFilter] = useState('')
  const [search, setSearch] = useState(false)
  const searchTrigger = useRef<HTMLButtonElement | null>(null)
  const [mode, setMode] = useLocal<'all' | 'az' | 'archived' | 'unread'>('channels.sort', 'all')
  const isArchived = mode === 'archived'
  const rows = data.channels
    .filter(
      (c) =>
        c.archived === isArchived &&
        ['channel', 'group'].includes(c.kind) &&
        c.title.toLowerCase().includes(filter.toLowerCase()) &&
        (mode !== 'unread' ||
          data.messages.some((m) => m.channel === c.id && m.role === 'assistant' && m.createdAt > c.lastRead)),
    )
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        (mode === 'az' ? a.title.localeCompare(b.title) : a.createdAt - b.createdAt),
    )
  const mainSelected = channel.kind === 'main' && !['make', 'file'].includes(route.view)
  const activeTask = ['task', 'tasks'].includes(route.view)
  const back = () => {
    setSidebar(false)
  }
  const groupRows = rows.filter((c) => !c.parent || !rows.some((g) => g.id === c.parent))
  return (
    <div
      className={cx('sidebar', sidebar && 'open')}
      aria-label="Navigation"
      inert={!sidebar}
      aria-hidden={!sidebar || undefined}
      role={drawer ? 'dialog' : 'complementary'}
      aria-modal={drawer || undefined}
      onKeyDown={(e) => {
        if (!drawer || !e.currentTarget.contains(e.target as Node) || e.nativeEvent.isComposing) return
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          setSidebar(false)
          return
        }
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'u') {
          e.preventDefault()
          e.stopPropagation()
          return
        }
        if (e.defaultPrevented) return
        if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey) {
          const controls = Array.from(
            e.currentTarget.querySelectorAll<HTMLElement>('button,input,a[href],[tabindex="0"]'),
          ).filter((node) => node.tabIndex >= 0 && !node.matches(':disabled') && node.getClientRects().length)
          if (!controls.length) return
          e.preventDefault()
          const index = controls.indexOf(e.target as HTMLElement)
          controls[(index + (e.shiftKey ? -1 : 1) + controls.length) % controls.length].focus()
        }
      }}
    >
      <div className="side-inner">
        <header className="brand-row">
          <IconButton label="Close sidebar" icon={SidebarToggle} onClick={back} />
          <button className="brand" onClick={() => go({ view: 'chat', channel: mainId })}>
            <img src="/wordmark.svg" alt="OpenDawn" />
          </button>
          <div className="spacer" />
          <Menu
            align="start"
            trigger={
              <button className="icon-btn" aria-label="More options">
                <DotsThree size={18} weight="bold" />
              </button>
            }
          >
            <Item icon={MagnifyingGlass} onClick={() => open({ name: 'search' })} hint="⌘K">
              Search
            </Item>
            <Item icon={BookmarkSimple} onClick={() => open({ name: 'search', saved: true })}>
              Saved messages
            </Item>
            <Item icon={SquaresFour} onClick={() => open({ name: 'plugins' })}>
              Plugins
            </Item>
            <Item icon={GearSix} onClick={() => open({ name: 'settings' })} hint="⌘,">
              Settings
            </Item>
            <Line />
            <Item icon={Keyboard} onClick={() => open({ name: 'shortcuts' })}>
              Keyboard shortcuts
            </Item>
            <Item icon={Info} onClick={() => open({ name: 'about' })}>
              About OpenDawn
            </Item>
          </Menu>
        </header>
        <div className="side-scroll">
          <nav className="nav-top">
            <button
              className={cx('nav-link', mainSelected && 'selected')}
              aria-current={mainSelected ? 'page' : undefined}
              onClick={() => go({ channel: mainId, view: activeTask && !small ? 'tasks' : 'chat' })}
            >
              <EverythingMark />
              Everything
            </button>
            <button
              className={cx('nav-link', activeTask && 'showing')}
              onClick={() => go({ view: activeTask && !small ? 'chat' : 'tasks' })}
            >
              <TasksMark />
              Tasks{data.approvals.some((a) => a.state === 'pending') && <span className="unread" />}
            </button>
            <button
              className={cx('nav-link', ['make', 'file'].includes(route.view) && 'selected')}
              onClick={() => go({ view: 'make' })}
            >
              <MakeMark />
              Make
            </button>
          </nav>
          <section className="nav-section">
            <header className="side-subhead">
              <span>Channels</span>
              <span className="spacer" />
              <IconButton
                icon={MagnifyingGlass}
                size={15}
                label="Search channels"
                aria-expanded={search}
                onClick={(event) => {
                  searchTrigger.current = event.currentTarget
                  setFilter('')
                  setSearch((v) => !v)
                }}
              />
              <NewChannel>
                <Plus size={16} />
              </NewChannel>
              <Menu
                align="end"
                trigger={
                  <button className="icon-btn" aria-label="Filter channels">
                    <FunnelSimple size={16} />
                  </button>
                }
              >
                <Item selected={mode === 'all'} onClick={() => setMode('all')}>
                  All channels
                </Item>
                <Item selected={mode === 'unread'} onClick={() => setMode('unread')}>
                  Unread
                </Item>
                <Item selected={mode === 'az'} onClick={() => setMode('az')}>
                  Name, A to Z
                </Item>
                <Line />
                <Item icon={Archive} selected={isArchived} onClick={() => setMode('archived')}>
                  Archived
                </Item>
              </Menu>
            </header>
            {search && (
              <div className="side-search">
                <FilterBox
                  focus
                  value={filter}
                  onChange={setFilter}
                  placeholder="Search channels"
                  clear={() => {
                    setFilter('')
                    setSearch(false)
                    searchTrigger.current?.focus()
                  }}
                />
              </div>
            )}
            {mode !== 'all' && (
              <button className="nav-filter" onClick={() => setMode('all')}>
                {isArchived ? 'Archived' : mode === 'unread' ? 'Unread' : 'A to Z'} <X size={12} />
              </button>
            )}
            {groupRows.map((c) =>
              c.archived ? (
                <button
                  key={c.id}
                  className="nav-link"
                  onClick={() => mutate('/channels/' + c.id, { archived: false }, 'PATCH')}
                >
                  <ArrowCounterClockwise size={15} />
                  Restore {c.title}
                </button>
              ) : (
                <WorkspaceRow key={c.id} item={c}>
                  {rows
                    .filter((t) => t.parent === c.id)
                    .map((child) => (
                      <WorkspaceRow key={child.id} item={child} />
                    ))}
                </WorkspaceRow>
              ),
            )}
            {!rows.length && (filter || isArchived || mode === 'unread') && (
              <div className="nav-empty">No matching channels</div>
            )}
            {!isArchived && (
              <button className="nav-link add-row" onClick={() => open({ name: 'channel' })}>
                <Plus size={17} />
                New channel
              </button>
            )}
          </section>
          <section className="nav-section">
            <header className="side-subhead">
              <span>Sessions</span>
              <span className="spacer" />
              <IconButton icon={Plus} label="New session" size={16} onClick={() => open({ name: 'session' })} />
              <button className="show-all" onClick={() => go({ view: 'sessions' })}>
                Show all
              </button>
            </header>
            <SessionList />
          </section>
        </div>
        <footer className="side-bottom">
          <AccountMenu />
          <span className="spacer" />
          <IconButton
            label="OpenDawn on your devices"
            icon={DevicesMark}
            size={18}
            onClick={() => open({ name: 'phone' })}
          />
          <IconButton label="What’s new" icon={NewsMark} size={18} onClick={() => open({ name: 'about' })} />
        </footer>
      </div>
    </div>
  )
}

export function MobileNav() {
  const { route, go, data } = useApp()
  const active = route.view === 'task' ? 'tasks' : route.view === 'file' ? 'make' : route.view
  return (
    <nav className="mobile-nav" aria-label="Main tabs">
      {(['chat', 'tasks', 'make'] as const).map((view) => {
        const Icon = view === 'chat' ? PhoneChat : view === 'tasks' ? PhoneTasks : PhoneMake
        const label = view === 'chat' ? 'Chat' : view === 'tasks' ? 'Tasks' : 'Make'
        return (
          <button aria-current={active === view ? 'page' : undefined} key={view} onClick={() => go({ view })}>
            <Icon size={23} />
            {label}
            {view === 'tasks' && data.approvals.some((a) => a.state === 'pending') && <span className="unread" />}
          </button>
        )
      })}
    </nav>
  )
}
