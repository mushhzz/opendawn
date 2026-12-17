import { createContext, useContext, useState, useEffect, useCallback, useRef, type ReactNode } from 'react'
import { acceptWorkspace, workspaceChange, workspaceChanged, workspaceFetch, workspaceKey } from './connection.ts'
import type { Channel, Compose, Message, Workspace, Preferences, ArtifactKind } from '../shared/app.ts'
import { nativeNotice, notifyCompletion } from './notifications.ts'
import { mainId } from '../shared/app.ts'

export async function request<T>(
  path: string,
  body?: unknown,
  method = body === undefined ? 'GET' : 'POST',
  signal?: AbortSignal,
): Promise<T> {
  const binary = body instanceof Blob || body instanceof ArrayBuffer
  const headers: Record<string, string> = { 'X-OpenDawn': '1' }
  if (method !== 'GET') headers['Content-Type'] = binary ? 'application/octet-stream' : 'application/json'
  const res = await workspaceFetch('/api' + path, {
    signal,
    method,
    headers,
    body: body === undefined ? undefined : binary ? body : JSON.stringify(body),
  })
  if (!res.ok) {
    const details = await res.json().catch(() => ({}))
    throw new Error(details.error || 'Local request failed (' + res.status + ').')
  }
  return res.status === 204 ? (true as T) : res.json()
}
export function useSmall(width = 760) {
  const query = '(max-width: ' + width + 'px)'
  const [small, setSmall] = useState(() => matchMedia(query).matches)
  useEffect(() => {
    const q = matchMedia(query)
    const update = () => setSmall(q.matches)
    update()
    q.addEventListener('change', update)
    return () => q.removeEventListener('change', update)
  }, [query])
  return small
}
export function useLocal<T>(key: string, initial: T) {
  const [value, set] = useState<T>(() => {
    try {
      const v = localStorage.getItem(workspaceKey(key))
      return v === null ? initial : JSON.parse(v)
    } catch {
      return initial
    }
  })
  useEffect(() => {
    try {
      if (value === undefined) localStorage.removeItem(workspaceKey(key))
      else localStorage.setItem(workspaceKey(key), JSON.stringify(value))
    } catch {}
  }, [key, value])
  return [value, set] as const
}
export type Route = {
  view: 'chat' | 'make' | 'file' | 'tasks' | 'task' | 'sessions' | 'project' | 'browser'
  channel: string
  id?: string
  manual?: boolean
  anchor?: string
  kind?: ArtifactKind
}
export type Section =
  'General' | 'Models' | 'Plugins' | 'Rules' | 'Memory' | 'Skills' | 'Notifications' | 'Usage' | 'Account'
export type Overlay =
  | { name: 'settings'; section?: Section }
  | { name: 'channel'; kind?: Channel['kind']; id?: string; parent?: string }
  | { name: 'session'; title?: string }
  | { name: 'goal'; id: string }
  | { name: 'webSearch'; query?: string; request?: string; channel?: string; tab?: boolean }
  | { name: 'search'; saved?: boolean }
  | { name: 'past'; id?: string; query?: string }
  | { name: 'plugins'; id?: string }
  | { name: 'source'; id: string }
  | { name: 'sources'; id?: string }
  | { name: 'routine'; id?: string; history?: boolean }
  | { name: 'workflows'; channel: string; id?: string; teach?: boolean; message?: string }
  | {
      name: 'review'
      id?: string
      type?: Exclude<import('../shared/app.ts').ReviewAction['type'], 'draft_email'>
      connector?: string
      tool?: string
    }
  | { name: 'rename'; id: string; type: 'tasks' | 'artifacts' }
  | { name: 'move'; id: string }
  | { name: 'inbox'; channel?: string }
  | { name: 'mailSuggestion'; id: string; updatedAt: number; mode: 'shorten' | 'personalize' }
  | { name: 'import'; id?: string; selected?: File }
  | { name: 'image'; id: string }
  | { name: 'shortcuts' }
  | { name: 'voice' }
  | { name: 'recording'; channel: string; task?: string }
  | { name: 'about' }
  | { name: 'phone' }
  | { name: 'confirm'; title: string; body: string; label: string; action: () => void | Promise<unknown> }
export type DraftAddition = {
  channel: string
  past?: import('../shared/past.ts').PastRef
  quote?: string
  sourceId?: string
  skill?: string
  artifact?: string
  text?: string
  files?: File[]
  focus?: boolean
}
type Nav = Partial<Route> & { view: Route['view'] }
type Toast = { text: string; action?: () => void; label?: string }
export interface WorkspaceContext {
  data: Workspace
  route: Route
  channel: Channel
  overlay: Overlay | null
  open: (o: Overlay | null) => void
  go: (route: Nav, replace?: boolean) => void
  back: () => void
  notice: (text: string, label?: string, action?: () => void) => void
  mutate: <T = boolean>(
    path: string,
    body?: unknown,
    method?: 'POST' | 'PATCH' | 'DELETE' | 'PUT',
  ) => Promise<T | undefined>
  send: (compose: Compose) => Promise<Message | undefined>
  refresh: () => Promise<void>
  small: boolean
  sidebar: boolean
  drawer: boolean
  setSidebar: (v: boolean) => void
  tasksTab: 'All' | 'Suggested' | 'Scheduled'
  setTasksTab: (value: 'All' | 'Suggested' | 'Scheduled') => void
  compose: (d: DraftAddition) => void
  addition?: DraftAddition
  consumed: () => void
  confirm: (title: string, body: string, label: string, action: () => void | Promise<unknown>) => void
  online: boolean
  beforeLeave: React.MutableRefObject<(() => boolean) | undefined>
}
const Context = createContext<WorkspaceContext | null>(null)
export function useApp() {
  return useContext(Context)!
}
const defaultRoute = (): Route => ({
  view: window.innerWidth >= 1120 && localStorage.getItem(workspaceKey('tasks')) === 'open' ? 'tasks' : 'chat',
  channel: mainId,
})
function routeFromLocation(): Route {
  if (history.state?.opendawn) return history.state.opendawn
  const [, path, id] = location.pathname.split('/')
  const channel = new URLSearchParams(location.search).get('channel') || mainId
  if (path === 'make') return { channel, view: id ? 'file' : 'make', id }
  if (path === 'tasks') return { channel, view: 'tasks' }
  if (path === 'task' && id) return { channel, view: 'task', id }
  if (path === 'channel' && id) return { channel: id, view: 'chat' }
  if (path === 'session' && id) return { channel: id, view: 'project' }
  return defaultRoute()
}
function urlFor(r: Route) {
  const query = r.channel === mainId ? '' : '?channel=' + encodeURIComponent(r.channel)
  switch (r.view) {
    case 'task':
      return '/task/' + r.id + query
    case 'tasks':
      return '/tasks' + query
    case 'file':
      return '/make/' + r.id + query
    case 'make':
      return '/make' + query
    case 'project':
      return '/session/' + r.channel
    default:
      return r.channel === mainId ? '/' : '/channel/' + r.channel
  }
}
function applyTheme(p: Preferences) {
  const root = document.documentElement
  root.dataset.theme = p.theme
  root.dataset.motion = p.motion || 'system'
  root.style.setProperty('--transcript', p.width === 'wide' ? '1080px' : p.width === 'medium' ? '900px' : '768px')
}
function playSound() {
  try {
    const audio = new AudioContext(),
      gain = audio.createGain(),
      osc = audio.createOscillator()
    osc.type = 'sine'
    osc.frequency.value = 660
    gain.gain.value = 0.035
    gain.gain.exponentialRampToValueAtTime(0.00001, audio.currentTime + 0.25)
    osc.connect(gain)
    gain.connect(audio.destination)
    osc.start()
    osc.stop(audio.currentTime + 0.26)
    osc.onended = () => void audio.close()
  } catch {}
}
export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<Workspace>()
  const [switched, setSwitched] = useState(workspaceChanged)
  const [online, setOnline] = useState(true)
  const [route, setRoute] = useState(routeFromLocation)
  const latestRoute = useRef(route)
  latestRoute.current = route
  const [overlay, open] = useState<Overlay | null>(() =>
    location.pathname === '/settings' ? { name: 'settings' } : null,
  )
  const [tasksTab, setTasksTab] = useState<WorkspaceContext['tasksTab']>('All')
  const small = useSmall()
  const snuggled = useSmall(1030)
  const [pinned, setPinned] = useLocal('sidebar', true)
  const [temporary, setTemporary] = useState(false)
  const drawer = snuggled && temporary
  useEffect(() => {
    if (!snuggled) setTemporary(false)
  }, [snuggled])
  const sidebar = snuggled ? temporary : pinned
  const setSidebar = snuggled ? setTemporary : setPinned
  const [addition, compose] = useState<DraftAddition>()
  const [toast, setToast] = useState<Toast>()
  const timer = useRef<number>(0)
  const previous = useRef<Workspace | undefined>(undefined)
  const sequence = useRef(0)
  const beforeLeave = useRef<(() => boolean) | undefined>(undefined)
  const notice = useCallback((text: string, label?: string, action?: () => void) => {
    window.clearTimeout(timer.current)
    setToast({ text, label, action })
    timer.current = window.setTimeout(() => setToast(undefined), action ? 7000 : 4200)
  }, [])
  const refresh = useCallback(async () => {
    if (workspaceChanged()) return
    const load = ++sequence.current
    try {
      const d = await request<Workspace>('/state')
      if (workspaceChanged()) return
      const old = previous.current
      // A mutation awaits its own read before opening a newly created item.
      // Starting an SSE or focus refresh does not make that response stale.
      // Only a state already applied at this revision or newer supersedes it.
      if (old && (d.revision < old.revision || (d.revision === old.revision && load !== sequence.current))) return
      if (old) {
        const done = new Set(old.messages.filter((m) => m.status === 'done' && !m.internal).map((m) => m.id))
        const finished = d.messages.filter(
          (m) =>
            m.role === 'assistant' &&
            !m.introduction &&
            !m.onboarding &&
            !m.suggestion &&
            !m.internal &&
            m.status === 'done' &&
            !done.has(m.id) &&
            m.updatedAt >= Date.now() - 30000,
        )
        if (d.settings.notifications) for (const item of finished) notifyCompletion(item)
        if (finished.length && d.settings.sounds) playSound()
      }
      previous.current = d
      applyTheme(d.settings)
      setOnline(true)
      setData(d)
    } catch {
      if (sequence.current === load) setOnline(false)
    }
  }, [])
  useEffect(() => {
    let loading = false,
      pending = false
    const sync = async () => {
      if (loading) {
        pending = true
        return
      }
      loading = true
      do {
        pending = false
        await refresh()
      } while (pending)
      loading = false
    }
    if (workspaceChanged()) return
    const source = new EventSource('/api/events')
    const switchedWorkspace = () => {
      source.close()
      sequence.current++
      setOnline(false)
      setSwitched(true)
    }
    window.addEventListener(workspaceChange, switchedWorkspace)
    void sync()
    source.onmessage = (e) => {
      if (e.lastEventId && !acceptWorkspace(e.lastEventId)) return
      if (previous.current?.revision !== Number(e.data)) void sync()
    }
    source.addEventListener('reply', (e) => {
      if (e.lastEventId && !acceptWorkspace(e.lastEventId)) return
      const current = previous.current
      const frame = JSON.parse(e.data) as { base: number; revision: number; messages: Message[] }
      if (!current || current.revision < frame.base) {
        void sync()
        return
      }
      if (current.revision >= frame.revision) return
      const updates = new Map(frame.messages.map((m) => [m.id, m]))
      const messages = current.messages.map((m) => {
        const next = updates.get(m.id)
        if (!next) return m
        updates.delete(m.id)
        return next
      })
      // Recover from missed inserts and never let an older in-flight read overwrite streamed text.
      if (updates.size) {
        void sync()
        return
      }
      sequence.current++
      const fresh = { ...current, revision: frame.revision, messages }
      previous.current = fresh
      setData(fresh)
    })
    source.onopen = () => {
      void sync()
    }
    source.onerror = () => setOnline(false)
    const focus = () => void sync()
    const pop = () => {
      const r = routeFromLocation()
      if (beforeLeave.current && !beforeLeave.current()) {
        history.pushState({ opendawn: latestRoute.current }, '', urlFor(latestRoute.current))
        return
      }
      setRoute(r)
      open(null)
      setTemporary(false)
    }
    window.addEventListener('focus', focus)
    window.addEventListener('popstate', pop)
    return () => {
      source.close()
      window.removeEventListener(workspaceChange, switchedWorkspace)
      window.removeEventListener('focus', focus)
      window.removeEventListener('popstate', pop)
    }
  }, [refresh])
  useEffect(() => {
    history.replaceState({ opendawn: route, depth: history.state?.depth || 0 }, '', location.href)
    const google = new URLSearchParams(location.search).get('google')
    if (google) {
      notice(
        google === 'connected'
          ? 'Google account connected'
          : 'Google connection didn’t finish. Check the requested permissions.',
      )
      open({ name: 'plugins' })
      history.replaceState(history.state, '', urlFor(route))
    }
  }, [])
  const go = (next: Nav, replace = false) => {
    const r: Route = { channel: route.channel, ...next }
    if (beforeLeave.current && !beforeLeave.current()) return
    if (r.view === 'tasks' && !small) localStorage.setItem(workspaceKey('tasks'), 'open')
    if (r.view === 'chat' && route.view === 'tasks' && !small)
      localStorage.setItem(workspaceKey('tasks'), 'closed')
    setRoute(r)
    setTemporary(false)
    open(null)
    const state = { opendawn: r, depth: (history.state?.depth || 0) + (replace ? 0 : 1) }
    if (replace) history.replaceState(state, '', urlFor(r))
    else history.pushState(state, '', urlFor(r))
  }
  const back = () => {
    if (history.state?.depth) history.back()
    else go({ view: route.view === 'task' ? 'tasks' : route.view === 'file' ? 'make' : 'chat' }, true)
  }
  useEffect(() => {
    function handleEvent(e: Event) {
      const id = (e as CustomEvent<{ id: string }>).detail?.id
      const m = previous.current?.messages.find((m) => m.id === id)
      if (!m) return
      if (m.task) go({ view: 'task', channel: m.channel, id: m.task, anchor: m.id })
      else go({ view: 'chat', channel: m.channel, anchor: m.id })
    }
    window.addEventListener('opendawn-notification-open', handleEvent)
    return () => window.removeEventListener('opendawn-notification-open', handleEvent)
  }, [go])
  useEffect(() => {
    if (data)
      void nativeNotice()
        ?.postMessage({ action: 'status' })
        .catch(() => {})
  }, [Boolean(data)])
  const mutate = useCallback(
    async <T,>(path: string, body: unknown = {}, method: 'POST' | 'PATCH' | 'DELETE' | 'PUT' = 'POST') => {
      try {
        const result = await request<T>(path, body, method)
        if (path !== '/reset') await refresh()
        return result
      } catch (err) {
        notice(err instanceof Error ? err.message : 'Couldn’t reach OpenDawn.')
        return undefined
      }
    },
    [refresh, notice],
  )
  const send = useCallback(
    (c: Compose) =>
      mutate<Message>('/messages', { ...c, idempotencyKey: c.idempotencyKey || crypto.randomUUID() }),
    [mutate],
  )
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (overlay || e.defaultPrevented || e.isComposing) return
      if (e.key === 'Escape' && drawer) {
        e.preventDefault()
        setTemporary(false)
        return
      }
      if (!e.metaKey && !e.ctrlKey) return
      if (e.metaKey && e.ctrlKey && e.key.toLowerCase() === 't') {
        e.preventDefault()
        open({ name: 'voice' })
        return
      }
      if (e.key.toLowerCase() === 'k') {
        e.preventDefault()
        open({ name: 'search' })
      }
      if (e.key === '/') {
        e.preventDefault()
        open({ name: 'shortcuts' })
      }
      if (e.key === ',') {
        e.preventDefault()
        open({ name: 'settings' })
      }
      if (e.key.toLowerCase() === 'b' && e.shiftKey) {
        e.preventDefault()
        setSidebar(!sidebar)
      }
    }
    function voice() {
      if (!overlay) open({ name: 'voice' })
    }
    window.addEventListener('opendawn-open-voice', voice)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('opendawn-open-voice', voice)
      window.removeEventListener('keydown', key)
    }
  }, [overlay, sidebar, drawer, setSidebar])
  const channel =
    data?.channels.find((c) => c.id === route.channel && c.kind !== 'group' && !c.archived) ||
    data?.channels.find((c) => c.id === mainId)
  useEffect(() => {
    if (!channel) return
    if (channel.id !== route.channel) {
      go({ view: 'chat', channel: mainId }, true)
      return
    }
    const latest = data?.messages
      .filter((m) => m.channel === channel.id && m.role === 'assistant' && !m.internal)
      .at(-1)
    if (
      channel.kind !== 'main' &&
      latest?.status === 'done' &&
      latest.createdAt > channel.lastRead &&
      document.visibilityState === 'visible' &&
      (!small || route.view === 'chat')
    )
      void mutate('/channels/' + channel.id, { read: true }, 'PATCH')
  }, [data, channel, route.channel, small, route.view])
  if (switched)
    return (
      <main className="starting" role="alert">
        <h2>Workspace changed</h2>
        <p>
          This window has stopped sending and receiving updates. Reopen OpenDawn to connect to your workspace.
        </p>
      </main>
    )
  if (!data || !channel)
    return (
      <main className="starting">
        <img src="/mark.svg" alt="OpenDawn" />
        {!online && (
          <>
            <h2>Can’t reach OpenDawn</h2>
            <button className="btn" onClick={refresh}>
              Try again
            </button>
          </>
        )}
      </main>
    )
  const confirm: WorkspaceContext['confirm'] = (title, body, label, action) =>
    open({ name: 'confirm', title, body, label, action })
  const context: WorkspaceContext = {
    data,
    route,
    channel,
    overlay,
    open,
    go,
    back,
    notice,
    mutate,
    send,
    refresh,
    small,
    sidebar,
    drawer,
    setSidebar,
    tasksTab,
    setTasksTab,
    compose,
    addition,
    consumed: () => compose(undefined),
    confirm,
    online,
    beforeLeave,
  }
  return (
    <Context.Provider value={context}>
      {children}
      {toast && (
        <div className="toast" role="status">
          <span>{toast.text}</span>
          {toast.action && (
            <button
              onClick={() => {
                toast.action?.()
                setToast(undefined)
              }}
            >
              {toast.label}
            </button>
          )}
        </div>
      )}
      {!online && (
        <div className="offline" role="alert">
          Connection lost. Reconnecting…
        </div>
      )}
    </Context.Provider>
  )
}
