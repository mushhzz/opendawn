import { workspaceFetch } from '../connection.ts'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { BrowserInput, BrowserReading, BrowserView } from '../../shared/browser.ts'

type Command = 'take' | 'hand-back' | 'input' | 'close'

export async function request<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await workspaceFetch('/api/browser/' + path, {
    signal,
    cache: 'no-store',
    ...(body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-OpenDawn': '1' },
          body: JSON.stringify(body),
        }
      : {}),
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || 'The browser could not complete this action.')
  return data
}

export function useBrowser(sessionId?: string) {
  const [view, setView] = useState<BrowserView>()
  const [problem, setProblem] = useState('')
  const [offline, setOffline] = useState(false)
  const [busy, setBusy] = useState(false)
  const refresh = useRef(() => {})
  const generation = useRef(0)
  const waiting = useRef(0)
  const queue = useRef(Promise.resolve())

  useEffect(() => {
    const ctrl = new AbortController()
    const channel = ++generation.current
    setBusy(false)
    setOffline(false)
    setProblem('')
    let timer: number | undefined
    let polling = false
    let again = false
    async function poll() {
      window.clearTimeout(timer)
      if (document.hidden || ctrl.signal.aborted) return
      if (polling) {
        again = true
        return
      }
      polling = true
      let delay = 1400
      try {
        const next = await request<BrowserView>(
          sessionId ? 'view?session=' + encodeURIComponent(sessionId) : 'view',
          undefined,
          AbortSignal.any([ctrl.signal, AbortSignal.timeout(9000)]),
        )
        if (channel !== generation.current) return
        setOffline(false)
        setView(next)
        if (next.mode === 'manual') delay = 330
        else if (next.mode === 'loading') delay = 450
      } catch {
        if (!ctrl.signal.aborted) setOffline(true)
      } finally {
        polling = false
        if (!ctrl.signal.aborted) timer = window.setTimeout(poll, again ? 0 : delay)
        again = false
      }
    }
    refresh.current = () => {
      void poll()
    }
    void poll()
    document.addEventListener('visibilitychange', poll)
    return () => {
      generation.current++
      ctrl.abort()
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', poll)
    }
  }, [sessionId])

  const current = !sessionId || !view?.sessionId || view.sessionId === sessionId ? view : undefined
  const id = current?.id
  // Serialize physical input and hand-back so a final keystroke cannot land in
  // a different session. Discard queued input when the user leaves the panel.
  const post = useCallback(
    (command: Command, action?: BrowserInput) => {
      const owner = generation.current
      const blocking =
        command !== 'input' || ['navigate', 'back', 'forward', 'reload', 'viewport'].includes(action?.kind ?? '')
      if (blocking) setBusy(true)
      waiting.current++
      if (action?.kind !== 'move') setProblem('')
      const execute = async () => {
        try {
          if (owner !== generation.current || !id) return
          const result = await request<{ reading?: BrowserReading }>(
            command,
            { id, action },
            AbortSignal.timeout(22000),
          )
          return result
        } catch (error) {
          if (owner === generation.current)
            setProblem(error instanceof Error ? error.message : 'The browser did not respond.')
        } finally {
          waiting.current--
          if (owner === generation.current) {
            if (blocking) setBusy(false)
            if (!waiting.current && action?.kind !== 'move') refresh.current()
          }
        }
      }
      const sent = queue.current.then(execute)
      queue.current = sent.then(() => {})
      return sent
    },
    [id],
  )

  const manual = view?.mode === 'manual'
  const input = useCallback(
    (action: BrowserInput) => {
      if (busy || !manual || offline || (action.kind === 'move' && waiting.current)) return
      if (waiting.current >= 48) {
        setProblem('Waiting for the browser to catch up. Try again in a moment.')
        return
      }
      void post('input', action)
    },
    [busy, manual, offline, post],
  )

  return { view: current, busy, offline, problem, setProblem, post, input, refresh: () => refresh.current() }
}
