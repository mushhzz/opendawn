import { randomUUID } from 'node:crypto'
import { Router, type Request, type Response } from 'express'
import {
  normalizeBrowserUrl,
  type BrowserReading,
  type BrowserStatus,
  type BrowserView,
} from '../../shared/browser.ts'
import { BrowserError, IsolatedPage, inputSchema, publicPageAddress } from './page.ts'
import { ResearchGroup } from './research.ts'
import { askSchema, choiceSchema, GuidanceError, SuggestedStep } from './guidance.ts'
import { LinkError } from './link.ts'

const researchCommands = ['links', 'visit-links', 'cancel-links', 'share-links'] as const

type Session = {
  sessionId: string
  id: string
  mode: 'loading' | 'assistant' | 'manual'
  page: IsolatedPage
  title: string
  url: string
  busy: boolean
  group?: ResearchGroup
  shared?: BrowserReading
  suggestion?: SuggestedStep
  idle?: NodeJS.Timeout
  expiry?: NodeJS.Timeout
}

function idle(error?: string): BrowserStatus {
  return { mode: 'closed', title: '', url: '', ...(error && { error }) }
}

/** One private, short-lived session per local server. Only openApproved and
 * read are assistant-facing. No general "run arbitrary browser tool" route. */
export class LocalBrowser {
  readonly router = Router()
  #session?: Session
  #error?: string

  constructor() {
    this.router.use((req, res, next) => {
      res.set('Cache-Control', 'no-store')
      if (req.method !== 'GET' && (req.get('X-OpenDawn') !== '1' || !req.is('application/json'))) {
        res.status(403).json({ error: 'Use the local browser panel to control this session.' })
        return
      }
      next()
    })
    this.router.get('/status', (_req, res) => {
      res.json(this.status())
    })
    this.router.get(['/view', '/preview'], async (req, res) => {
      const preview = req.path === '/preview'
      const requested = req.query.session
      const s = this.#session
      const closed = { ...idle(), id: '' }
      if ((preview && !requested) || (requested && s?.sessionId !== requested)) {
        res.json(closed)
      } else if (preview && s?.mode !== 'assistant') {
        // A card in chat must never capture a manual sign-in.
        res.json({ ...this.status(), id: '' })
      } else {
        const view = await this.#view()
        if (requested && requested !== view.sessionId) res.json(closed)
        else if (preview) res.json({ ...this.status(), frame: view.mode === 'assistant' ? view.frame : undefined })
        else res.json(view)
      }
    })
    for (const operation of ['take', 'hand-back', 'input', 'close'] as const) {
      this.router.post('/' + operation, async (req, res) => {
        await this.#command(operation, req, res)
      })
    }
    for (const operation of researchCommands) {
      this.router.post('/' + operation, async (req, res) => {
        await this.#research(operation, req, res)
      })
    }
    for (const operation of ['suggest', 'approve-suggestion', 'cancel-suggestion'] as const) {
      this.router.post('/' + operation, async (req, res) => this.#navigate(operation, req, res))
    }
  }

  status(): BrowserStatus {
    const s = this.#session
    if (!s) return idle(this.#error)
    if (s.mode === 'manual') return { sessionId: s.sessionId, mode: 'manual', url: '', title: '' }
    return { sessionId: s.sessionId, mode: s.mode, title: s.title, url: s.url }
  }

  #touch(s: Session) {
    clearTimeout(s.idle)
    s.idle = setTimeout(() => {
      void this.#end(s, 'The browser was closed after 10 minutes of inactivity.')
    }, 10 * 60_000).unref()
  }

  async #end(s: Session, error?: string) {
    if (s !== this.#session) return
    this.#session = undefined
    this.#error = error
    s.group?.cancel()
    s.suggestion?.cancel()
    s.shared = undefined
    clearTimeout(s.idle)
    clearTimeout(s.expiry)
    await s.page.close()
  }

  async close(): Promise<void> {
    if (this.#session) await this.#end(this.#session)
    this.#error = undefined
  }

  async openApproved(input: string, signal?: AbortSignal): Promise<BrowserReading> {
    signal?.throwIfAborted()
    const url = normalizeBrowserUrl(input)
    const previous = this.#session
    if (previous?.mode === 'manual') {
      throw new BrowserError('Hand back or close your current browser before opening a new page.')
    }
    if (previous?.mode === 'loading') throw new BrowserError('The browser is already loading a page.')
    // Never reuse a signed-in browser for an unrelated approval.
    const disposed = previous && this.#end(previous)
    this.#error = undefined
    const s: Session = {
      sessionId: randomUUID(),
      id: randomUUID(),
      mode: 'loading',
      url: publicPageAddress(url),
      title: '',
      busy: false,
      page: new IsolatedPage((why) => {
        void this.#end(s, why)
      }),
    }
    this.#session = s
    const cancel = () => {
      void this.#end(s)
    }
    signal?.addEventListener('abort', cancel, { once: true })
    s.expiry = setTimeout(() => {
      void this.#end(s, 'The 30-minute browser session has ended.')
    }, 30 * 60_000).unref()
    const openingLimit = setTimeout(() => {
      void this.#end(s, 'The page took too long to open.')
    }, 40_000).unref()
    try {
      await disposed
      if (s !== this.#session) throw new BrowserError('The browser session ended.')
      await s.page.start(url)
      const reading = await s.page.extract()
      if (s !== this.#session) throw new BrowserError('The browser session ended.')
      s.url = reading.url
      s.title = reading.title
      s.mode = 'assistant'
      this.#touch(s)
      return reading
    } catch (reason) {
      const message =
        reason instanceof BrowserError
          ? reason.message
          : 'Could not open the page. Check the address and network. Only public websites are supported.'
      await this.#end(s, message)
      signal?.throwIfAborted()
      throw new BrowserError(message)
    } finally {
      clearTimeout(openingLimit)
      signal?.removeEventListener('abort', cancel)
    }
  }

  async read(expectedSessionId?: string): Promise<BrowserReading> {
    const s = this.#session
    if (s?.mode !== 'assistant') throw new BrowserError('No page is currently available to OpenDawn.')
    if (expectedSessionId && s.sessionId !== expectedSessionId)
      throw new BrowserError('This browser session has ended.')
    if (s.shared) return structuredClone(s.shared)
    const id = s.id
    const reading = await s.page.extract().catch(() => {
      throw new BrowserError('This page is not readable.')
    })
    if (s !== this.#session || s.id !== id)
      throw new BrowserError('Browser control changed before the page could be read.')
    return reading
  }

  async #view(): Promise<BrowserView> {
    const s = this.#session
    const id = s?.id ?? ''
    if (!s || s.mode === 'loading') return { ...this.status(), id }
    try {
      const snapshot = await s.page.capture()
      if (s === this.#session && id === s.id)
        return { ...this.status(), id, ...snapshot, visiting: s.group?.visiting }
    } catch {
      if (s === this.#session && id === s.id) return { ...this.status(), id, error: 'Refreshing the page…' }
    }
    return { ...this.status(), id: this.#session?.id ?? '' }
  }

  async #research(operation: (typeof researchCommands)[number], req: Request, res: Response) {
    const s = this.#session
    // A disconnect may invalidate the batch before the panel's cleanup arrives.
    if (
      operation === 'cancel-links' &&
      (!s?.group || s.id !== req.body?.id || s.group.id !== req.body?.action?.group)
    ) {
      res.json({ ok: true })
      return
    }
    if (!s || s.id !== req.body?.id || s.mode !== 'assistant' || s.busy || s.suggestion?.opening) {
      res.status(409).json({ error: 'Return to the current browser page to explore its links.' })
      return
    }
    this.#touch(s)
    try {
      if (operation === 'links') {
        s.suggestion?.cancel()
        s.suggestion = undefined
        s.group?.cancel()
        s.group = new ResearchGroup(s.page)
      }
      const group = s.group
      if (!group || (operation !== 'links' && group.id !== req.body.action?.group)) {
        res.status(409).json({ error: 'This selection expired. Open Explore links again.' })
        return
      }
      const discard = () => {
        group.cancel()
        if (s.group === group) s.group = undefined
      }
      if (operation === 'cancel-links') {
        discard()
        res.json({ ok: true })
      } else if (operation === 'share-links') {
        s.shared = group.share(req.body.action)
        discard()
        res.json({ reading: s.shared })
      } else {
        res.once('close', () => {
          if (!res.writableFinished) discard()
        })
        const data = operation === 'links' ? await group.discover() : await group.visit(req.body.action)
        if (s !== this.#session || group !== s.group) throw new BrowserError('This selection expired.')
        res.json(data)
      }
    } catch (error) {
      res.status(400).json({
        error:
          error instanceof BrowserError ? error.message : 'The page could not be read. Open Explore links again.',
      })
    }
  }

  async #navigate(operation: 'suggest' | 'approve-suggestion' | 'cancel-suggestion', req: Request, res: Response) {
    const body = (operation === 'suggest' ? askSchema : choiceSchema).safeParse(req.body)
    if (!body.success) {
      res.status(400).json({
        error:
          operation === 'suggest'
            ? 'Enter a short public topic without private or account details.'
            : 'Choose a current suggestion.',
      })
      return
    }
    const { id, action } = body.data
    const s = this.#session
    const expected = s?.id === id && 'key' in action && s.suggestion?.key === action.key ? s.suggestion : undefined
    if (operation === 'cancel-suggestion') {
      if (s && expected) {
        expected.cancel()
        s.suggestion = undefined
      }
      res.json({ ok: true })
      return
    }
    if (!s || s.id !== id || s.mode !== 'assistant' || s.busy || s.group || s.suggestion?.opening) {
      res.status(409).json({ error: 'Return to the current browser page before asking for a suggestion.' })
      return
    }
    if (!('topic' in action) && !expected) {
      res.status(409).json({ error: 'This suggestion is no longer available. Ask for a new one.' })
      return
    }
    const step = expected ?? new SuggestedStep()
    if (!expected) {
      s.suggestion?.cancel()
      s.suggestion = step
    }
    const discard = () => {
      step.cancel()
      if (s.suggestion === step) s.suggestion = undefined
    }
    this.#touch(s)
    res.once('close', () => {
      if (!res.writableFinished) discard()
    })
    try {
      if ('topic' in action) {
        const proposal = await s.page.suggest(step, action.topic, action.ollama)
        if (s === this.#session && s.id === id && s.suggestion === step && !step.signal.aborted) {
          res.json(proposal)
          return
        }
        throw new GuidanceError('Browser control changed. Ask again on the current page.')
      }
      const destination = await s.page.follow(step)
      if (s !== this.#session || s.id !== id || s.suggestion !== step || step.signal.aborted)
        throw new GuidanceError('This suggestion expired.')
      discard()
      s.shared = undefined
      s.id = randomUUID()
      s.title = destination.title
      s.url = destination.url
      res.json({ id: s.id, ...destination })
    } catch (error) {
      const stopped = step.signal.aborted
      discard()
      if (!res.destroyed)
        res.status(stopped ? 409 : 400).json({
          error: stopped
            ? 'This suggestion was stopped or expired. Ask again on the current page.'
            : error instanceof GuidanceError || error instanceof LinkError || error instanceof BrowserError
              ? error.message
              : 'This step could not finish. Check the page or take control.',
        })
    }
  }

  async #command(operation: 'take' | 'hand-back' | 'input' | 'close', req: Request, res: Response) {
    const s = this.#session
    if (!s || s.id !== req.body?.id) {
      res.status(409).json({ error: 'The browser changed. Try again on the current page.' })
      return
    }
    if (operation === 'close') {
      await this.#end(s)
      res.json(idle())
      return
    }
    if (s.busy || s.mode !== (operation === 'take' ? 'assistant' : 'manual')) {
      res.status(409).json({ error: 'Wait for the current browser action to finish.' })
      return
    }
    s.busy = true
    this.#touch(s)
    try {
      if (operation === 'take') {
        s.suggestion?.cancel()
        s.suggestion = undefined
        s.group?.cancel()
        s.group = undefined
        s.shared = undefined
        s.id = randomUUID()
        s.mode = 'manual'
        s.page.manual = true
      } else if (operation === 'hand-back') {
        s.page.manual = false
        try {
          const reading = await s.page.extract()
          if (s !== this.#session) throw new BrowserError('The browser session ended.')
          s.id = randomUUID()
          s.url = reading.url
          s.title = reading.title
          s.mode = 'assistant'
          res.json({ reading })
          return
        } catch (reason) {
          s.page.manual = true
          throw reason
        }
      } else {
        const input = inputSchema.safeParse(req.body.action)
        if (!input.success) throw new BrowserError('That control is not available in the browser.')
        await s.page.input(input.data)
      }
      res.json({ ok: true })
    } catch (reason) {
      res.status(400).json({
        error:
          reason instanceof BrowserError
            ? reason.message
            : 'This action could not finish. Check the page or try another address.',
      })
    } finally {
      s.busy = false
    }
  }
}
