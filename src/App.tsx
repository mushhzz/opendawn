import { useEffect, useLayoutEffect, useRef, type CSSProperties, lazy, Suspense, type ReactNode } from 'react'
import { CircleNotch } from '@phosphor-icons/react'
import { useApp, useLocal } from './workspace.tsx'
import { Sidebar, MobileNav, SessionList } from './Navigation.tsx'
import { Chat } from './Chat.tsx'
import { cx, Empty } from './ui.tsx'
const Dialogs = lazy(() => import('./Dialogs.tsx').then((m) => ({ default: m.Dialogs })))
const Tasks = lazy(() => import('./Tasks.tsx').then((m) => ({ default: m.Tasks })))
const TaskDetail = lazy(() => import('./Tasks.tsx').then((m) => ({ default: m.TaskDetail })))
const Make = lazy(() => import('./Make.tsx').then((m) => ({ default: m.Make })))
const FilePanel = lazy(() => import('./FilePanel.tsx').then((m) => ({ default: m.FilePanel })))
const BrowserPanel = lazy(() => import('./browser/BrowserPanel.tsx').then((m) => ({ default: m.BrowserPanel })))
const ProjectPanel = lazy(() => import('./projects/index.tsx').then((m) => ({ default: m.ProjectPanel })))

function Loading() {
  return (
    <div className="loading-view" role="status">
      <CircleNotch className="spinning" size={20} />
      <span className="sr-only">Loading</span>
    </div>
  )
}

function BrowserView() {
  const { route, data, send, go, back, notice } = useApp()
  const m = data.messages.find((m) => m.id === route.id)
  if (!m?.browserSession)
    return (
      <Empty title="This browser session isn’t open">
        <button className="btn" onClick={back}>
          Back to chat
        </button>
      </Empty>
    )
  return (
    <BrowserPanel
      sessionId={m.browserSession}
      autoTake={route.manual}
      step={data.tasks.find((t) => t.id === m.task)?.title || m.browserTitle}
      onClose={back}
      onHandBack={async (reading) => {
        const next = await send({
          text: reading.sources?.length
            ? 'Compare the pages I shared for my original request. Cite each finding with its source URL.'
            : 'Continue from the page I handed back.',
          channel: m.channel,
          task: m.task,
          browser: true,
          browserSession: m.browserSession,
        })
        if (next) {
          notice('Handed back to OpenDawn')
          go(
            next.internal && m.task
              ? { view: 'task', channel: m.channel, id: m.task }
              : { view: 'chat', channel: m.channel },
          )
        }
      }}
    />
  )
}
function Split({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  const [width, setWidth] = useLocal<number | undefined>(wide ? 'wide-width' : 'panel-width', undefined)
  const resize = (w: number) =>
    setWidth(Math.round(Math.min(Math.max(w, 350), Math.max(350, window.innerWidth - 340))))
  return (
    <aside
      className={cx('panel-wrap', wide && width === undefined && 'wide')}
      style={{ '--panel-width': width ? width + 'px' : undefined } as CSSProperties}
      aria-label="Details"
      tabIndex={-1}
    >
      <div
        role="separator"
        aria-label="Resize panel"
        className="resize-handle"
        aria-orientation="vertical"
        tabIndex={0}
        aria-valuenow={width || 420}
        aria-valuemin={350}
        aria-valuemax={window.innerWidth}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          e.preventDefault()
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(window.innerWidth - e.clientX)
        }}
        onDoubleClick={() => setWidth(undefined)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            resize((width || 420) + (e.key === 'ArrowLeft' ? 20 : -20))
            e.preventDefault()
          }
        }}
      />
      {children}
    </aside>
  )
}

export function App() {
  const { route, small, drawer, setSidebar, channel, overlay, back, data } = useApp()
  const { view } = route
  const split = view !== 'chat' && view !== 'make'
  const nav = small && ['chat', 'tasks', 'make'].includes(view)
  const stage = useRef<HTMLElement>(null)
  const keyboard = useRef(false)
  const lastFocus = useRef<HTMLElement | null>(null)
  const panelTrigger = useRef<HTMLElement | null>(null)
  const dialogTrigger = useRef<HTMLElement | null>(null)
  const drawerTrigger = useRef<HTMLElement | null>(null)
  const previous = useRef({ route, drawer: false, dialog: false })
  // Menus and dialogs render in portals. Remember the workspace control that
  // launched a chain of dialogs, including when a menu item opened the first.
  useLayoutEffect(() => {
    const before = previous.current
    previous.current = { route, drawer, dialog: !!overlay }
    if (drawer && !before.drawer) drawerTrigger.current = lastFocus.current
    if (overlay && !before.dialog) dialogTrigger.current = lastFocus.current
    if (overlay) return
    function focus(el?: HTMLElement | null) {
      if (!el?.isConnected || el.closest('[inert]') || !el.getClientRects().length) return false
      if (small && !keyboard.current && el.matches('input,textarea,[contenteditable=true]')) return false
      el.focus({ preventScroll: true })
      return document.activeElement === el
    }
    if (before.route !== route) {
      const panel = stage.current?.querySelector<HTMLElement>('.panel-wrap')
      const trigger = panelTrigger.current
      if (!panel) panelTrigger.current = null
      else if (before.route.view === 'chat') panelTrigger.current = lastFocus.current
      if (!keyboard.current) return
      if (route.view === 'chat' && !route.anchor && route.channel === before.route.channel && focus(trigger))
        return
      focus(panel || stage.current)
    } else if (before.drawer && !drawer) {
      if (!focus(drawerTrigger.current))
        focus(stage.current?.querySelector<HTMLElement>('[aria-label="Open sidebar"]'))
    } else if (before.dialog && focus(dialogTrigger.current)) {
      return
    } else if (drawer && !before.drawer) {
      focus(document.querySelector<HTMLElement>('.sidebar .brand-row button'))
    }
  }, [route, drawer, overlay, small])
  useEffect(() => {
    const name =
      view === 'file'
        ? data.artifacts.find((f) => f.id === route.id)?.title
        : view === 'task'
          ? data.tasks.find((t) => t.id === route.id)?.title
          : view === 'make'
            ? 'Make'
            : view === 'tasks'
              ? 'Tasks'
              : channel.kind !== 'main'
                ? channel.title
                : null
    document.title = name ? name + ' – OpenDawn' : 'OpenDawn'
  }, [view, route.id, channel.title, data.tasks, data.artifacts])
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        !e.isComposing &&
        !overlay &&
        !drawer &&
        split &&
        !document.querySelector('[data-radix-popper-content-wrapper] [data-state="open"]')
      )
        back()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [split, overlay, drawer, back])
  return (
    <div
      className="workspace"
      onKeyDownCapture={() => {
        keyboard.current = true
      }}
      onPointerDownCapture={(e) => {
        keyboard.current = false
        const trigger = (e.target as Element).closest<HTMLElement>('button,input,textarea,select,[tabindex]')
        if (!overlay && trigger && e.currentTarget.contains(trigger)) lastFocus.current = trigger
      }}
      onFocusCapture={(e) => {
        if (!overlay && e.currentTarget.contains(e.target)) lastFocus.current = e.target
      }}
    >
      {view === 'chat' && !drawer && (
        <button
          className="btn primary skip-compose"
          type="button"
          onClick={() =>
            stage.current
              ?.querySelector<HTMLTextAreaElement>('.chat .composer textarea')
              ?.focus({ preventScroll: true })
          }
        >
          Skip to message box
        </button>
      )}
      <Sidebar />
      {drawer && (
        <button
          className="side-backdrop"
          aria-label="Dismiss navigation"
          tabIndex={-1}
          onClick={() => setSidebar(false)}
        />
      )}
      <main
        className="stage"
        ref={stage}
        tabIndex={-1}
        inert={drawer}
        aria-hidden={drawer || undefined}
        aria-label={view === 'make' ? 'Make' : undefined}
      >
        {view === 'make' ? (
          <Suspense fallback={<Loading />}>
            <Make />
          </Suspense>
        ) : (
          (!small || !split) && (
            <div className="stage-content">
              <Chat />
            </div>
          )
        )}
        {split && (
          <Split
            key={['browser', 'file'].includes(view) ? 'wide' : 'normal'}
            wide={['browser', 'file'].includes(view)}
          >
            <Suspense fallback={<Loading />}>
              {view === 'tasks' ? (
                <Tasks />
              ) : view === 'task' ? (
                <TaskDetail key={route.id} />
              ) : view === 'file' ? (
                <FilePanel key={route.id} />
              ) : view === 'sessions' ? (
                <SessionList all />
              ) : view === 'project' ? (
                <ProjectPanel key={channel.id} />
              ) : view === 'browser' ? (
                <BrowserView />
              ) : null}
            </Suspense>
          </Split>
        )}
        {nav && <MobileNav />}
      </main>
      {overlay && (
        <Suspense fallback={null}>
          <Dialogs />
        </Suspense>
      )}
    </div>
  )
}
