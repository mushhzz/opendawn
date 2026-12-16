import { randomUUID } from 'node:crypto'
import type { Router } from 'express'
import { z } from 'zod'
import {
  browserSourceLimit,
  researchSourceLimit,
  type ComparisonFocus,
  type BrowserLink,
  type BrowserReading,
  type BrowserResult,
  type SearchOffer,
  type SearchReview,
} from '../../shared/browser.ts'
import type { WebSearchResult } from '../../shared/web-search.ts'
import {
  tabEvidence,
  tabProblem,
  tabLabelLimit,
  type TabReview,
  type TabSelection,
} from '../../shared/browser-transfer.ts'
import { modelConfig } from '../schema.ts'
import { LinkError, researchAddress } from './link.ts'
import { readPage } from './excerpt.ts'
import { Comparison, planInput, stepInput } from './comparison.ts'

const selection = z.strictObject({
  group: z.uuid(),
  choices: z.array(z.uuid()).min(1).max(browserSourceLimit),
})
const share = selection.extend({ choices: z.array(z.uuid()).min(1).max(researchSourceLimit) })
const cancel = z.strictObject({ group: z.uuid() })
const shareTab = z
  .strictObject({
    group: z.uuid(),
    labels: z.array(z.uuid()).max(tabLabelLimit),
    consent: z.enum(['local', 'online']),
    recipients: z
      .array(modelConfig.strict().refine((m) => m.provider === 'claude' || m.provider === 'codex'))
      .max(2),
  })
  .refine(
    ({ recipients, consent }) =>
      (consent === 'local') === (recipients.length === 0) &&
      new Set(recipients.map(({ provider, model }) => provider + '|' + model)).size === recipients.length,
  )
const reviewTime = 5 * 60_000
const tokenTime = 60_000
const maxGroups = 8
const maxAttempts = 12
const perPage = 9_000
const expired = 'This selection expired. Search again for fresh results.'
const wait = 'Another read is running or the reading limit was reached. Wait a minute and try again.'

type Stage =
  | { kind: 'choose'; links: BrowserLink[] }
  | { kind: 'reading'; controller: AbortController }
  | { kind: 'comparison'; plan: Comparison; controller?: AbortController }
  | { kind: 'review'; results: BrowserResult[]; plan?: Comparison }
  | { kind: 'tab'; source: TabReview['source']; labels: TabReview['labels'] }
  | { kind: 'send'; token: string; reading: BrowserReading }

type Entry = { stage: Stage; expiresAt: number; timer: NodeJS.Timeout }

function pick<T extends BrowserLink>(items: T[], keys: string[]) {
  const chosen = items.filter((item) => keys.includes(item.key))
  return chosen.length === keys.length ? chosen : undefined
}

async function readOne(
  link: BrowserLink,
  stop: AbortSignal,
  focus: ComparisonFocus = 'listed',
  follow = false,
): Promise<{ result: BrowserResult; next?: string }> {
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), perPage)
  const signal = AbortSignal.any([stop, timeout.signal])
  const cancelled = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
  try {
    // A system DNS lookup can outlive cancellation. readDocument checks this
    // same signal again before creating a socket if a late answer arrives.
    const { source, next } = await Promise.race([readPage(link.url, signal, focus, follow), cancelled])
    return { result: { key: link.key, ...source }, next }
  } catch (error) {
    return {
      result: {
        key: link.key,
        title: link.title,
        url: link.url,
        error: timeout.signal.aborted
          ? 'This page took too long to respond.'
          : error instanceof LinkError
            ? error.message
            : 'Couldn’t read this public page. It may be unavailable or blocked.',
      },
    }
  } finally {
    clearTimeout(timer)
  }
}

const active = (stage: Stage) => stage.kind === 'reading' || (stage.kind === 'comparison' && !!stage.controller)

/** Per-workspace, in-memory capabilities. A comparison preview can stage
 * addresses without visiting. Read and share actions accept only keys. */
export class SearchReadings {
  readonly #groups = new Map<string, Entry>()
  #attempts: number[] = []

  #remove(id: string) {
    const entry = this.#groups.get(id)
    if (!entry) return
    this.#groups.delete(id)
    clearTimeout(entry.timer)
    if (entry.stage.kind === 'reading' || entry.stage.kind === 'comparison') entry.stage.controller?.abort()
  }

  #available(count: number) {
    this.#attempts = this.#attempts.filter((time) => time > Date.now() - 60_000)
    return (
      this.#attempts.length + count <= maxAttempts &&
      ![...this.#groups.values()].some(({ stage }) => active(stage))
    )
  }

  #reserve() {
    if (this.#groups.size < maxGroups) return true
    const oldest = [...this.#groups].find(([, entry]) => !active(entry.stage))
    if (!oldest) return false
    this.#remove(oldest[0])
    return true
  }

  #stage(id: string) {
    const entry = this.#groups.get(id)
    if (!entry) return
    if (entry.expiresAt > Date.now()) return entry.stage
    this.#remove(id)
  }

  #set(id: string, stage: Stage) {
    this.#remove(id)
    const lifetime = stage.kind === 'send' ? tokenTime : reviewTime
    const expiresAt = Date.now() + lifetime
    const timer = setTimeout(() => this.#remove(id), lifetime)
    timer.unref()
    this.#groups.set(id, { stage, expiresAt, timer })
    return expiresAt
  }

  offer(results: WebSearchResult[]): SearchOffer | undefined {
    const links: BrowserLink[] = []
    const keys = results.map(({ url, title }) => {
      if (researchAddress(url, title) !== url || /^(?:https:\/\/)(?:[\w.-]+\.)?doi\.org\//i.test(url)) return null
      const key = randomUUID()
      links.push({ key, url, title })
      return key
    })
    if (!links.length || !this.#reserve()) return
    const group = randomUUID()
    const expiresAt = this.#set(group, { kind: 'choose', links })
    return { group, keys, expiresAt }
  }

  consume = (token: string): BrowserReading | undefined => {
    for (const group of this.#groups.keys()) {
      const stage = this.#stage(group)
      if (stage?.kind !== 'send' || stage.token !== token) continue
      this.#remove(group)
      return stage.reading
    }
  }

  clear = () => {
    for (const group of this.#groups.keys()) this.#remove(group)
  }

  #finish(group: string, plan: Comparison) {
    const results = plan.finish()
    const expiresAt = this.#set(group, { kind: 'review', results, plan })
    return plan.view(group, expiresAt, results)
  }

  #comparisonRoutes(router: Router) {
    router.post('/compare/plan', (req, res) => {
      const input = planInput.safeParse(req.body)
      if (!input.success)
        return res
          .status(400)
          .json({ error: 'Enter up to six distinct public HTTPS pages without queries or sign-in details.' })
      if (!this.#reserve()) return res.status(429).json({ error: wait })
      const group = randomUUID()
      const plan = new Comparison(input.data)
      const expiresAt = this.#set(group, { kind: 'comparison', plan })
      res.json(plan.view(group, expiresAt))
    })
    router.post('/compare/step', async (req, res) => {
      const input = stepInput.safeParse(req.body)
      if (!input.success) return res.status(400).json({ error: 'Choose a page from the current plan.' })
      const { group, key, cursor, skip } = input.data
      const stage = this.#stage(group)
      if (stage?.kind !== 'comparison') return res.status(410).json({ error: expired })
      const plan = stage.plan
      const page = plan.pages.find((p) => p.key === key && p.state === 'queued')
      if (!page || stage.controller || cursor !== plan.cursor)
        return res.status(409).json({ error: 'This page or plan changed. Review the sites again.' })
      if (!skip && !this.#available(1)) return res.status(429).json({ error: wait })
      plan.cursor = randomUUID()
      if (skip) page.state = 'skipped'
      else {
        const controller = new AbortController()
        stage.controller = controller
        this.#attempts.push(Date.now())
        const disconnect = () => {
          if (this.#stage(group) === stage) this.#remove(group)
        }
        res.once('close', disconnect)
        try {
          const { result, next } = await readOne(page, controller.signal, plan.focus, !page.parent)
          if (res.destroyed || controller.signal.aborted || this.#stage(group) !== stage) {
            if (!res.destroyed) res.status(410).json({ error: 'Reading was stopped.' })
            return
          }
          plan.record(page, result, next)
        } finally {
          res.off('close', disconnect)
          stage.controller = undefined
        }
      }
      res.json(plan.complete ? this.#finish(group, plan) : plan.view(group, this.#groups.get(group)!.expiresAt))
    })
    router.post('/compare/stop', (req, res) => {
      const input = cancel.safeParse(req.body)
      if (!input.success) return res.status(400).json({ error: 'Choose an active plan.' })
      const { group } = input.data
      const stage = this.#stage(group)
      // If stop and the final response crossed in transit, show the same
      // evidence. Never replay a request or discard the completed review.
      if (stage?.kind === 'review' && stage.plan)
        return res.json(stage.plan.view(group, this.#groups.get(group)!.expiresAt, stage.results))
      if (stage?.kind !== 'comparison') return res.status(410).json({ error: expired })
      res.json(this.#finish(group, stage.plan))
    })
  }

  mount(router: Router) {
    this.#comparisonRoutes(router)
    // User-provided text is a separate capability. No search, DNS lookup,
    // browser visit or provider call happens during preview or confirmation.
    router.post('/tab/review', (req, res) => {
      const problem = tabProblem(req.body)
      if (problem) return res.status(400).json({ error: problem })
      if (!this.#reserve()) return res.status(429).json({ error: 'Finish an existing review and try again.' })
      const input = req.body as TabSelection
      const group = randomUUID()
      const source = { title: 'Shared tab selection · ' + input.title, url: input.url, text: input.text }
      const labels = input.labels.map((label) => ({ key: randomUUID(), label }))
      const expiresAt = this.#set(group, { kind: 'tab', source, labels })
      res.json({ group, source, labels, expiresAt } satisfies TabReview)
    })
    router.post('/tab/share', (req, res) => {
      const parsed = shareTab.safeParse(req.body)
      if (!parsed.success) return res.status(400).json({ error: 'Review the selection and delivery model again.' })
      const { group, labels, consent, recipients } = parsed.data
      const stage = this.#stage(group)
      if (stage?.kind !== 'tab')
        return res.status(410).json({ error: 'This tab selection expired. Review it again.' })
      const picked = stage.labels.filter(({ key }) => labels.includes(key)).map(({ label }) => label)
      if (picked.length !== labels.length)
        return res.status(400).json({ error: 'Choose only the reviewed labels.' })
      const token = randomUUID()
      this.#set(group, {
        kind: 'send',
        token,
        reading: {
          ...stage.source,
          text: tabEvidence(stage.source, picked),
          links: [],
          tabConsent: consent,
          tabRecipients: recipients,
        },
      })
      res.json({ token })
    })
    router.post('/cancel', (req, res) => {
      const parsed = cancel.safeParse(req.body)
      if (!parsed.success) return res.status(400).json({ error: 'Choose an active search.' })
      this.#remove(parsed.data.group)
      res.status(204).end()
    })
    router.post('/read', async (req, res) => {
      const input = selection.safeParse(req.body)
      if (!input.success) return res.status(400).json({ error: 'Choose one to three search results.' })
      const { group, choices } = input.data
      const stage = this.#stage(group)
      if (stage?.kind !== 'choose') return res.status(410).json({ error: expired })
      const approved = pick(stage.links, choices)
      if (!approved) return res.status(400).json({ error: 'Choose each eligible result only once.' })
      if (!this.#available(approved.length)) return res.status(429).json({ error: wait })
      const controller = new AbortController()
      this.#set(group, { kind: 'reading', controller })
      const disconnect = () => this.#remove(group)
      res.once('close', disconnect)
      const results: BrowserResult[] = []
      try {
        // One request at a time, in displayed order, even for one hostname.
        for (const link of approved) {
          if (controller.signal.aborted) break
          this.#attempts.push(Date.now())
          results.push((await readOne(link, controller.signal)).result)
        }
      } finally {
        res.off('close', disconnect)
      }
      if (res.destroyed || controller.signal.aborted) {
        this.#remove(group)
        if (!res.destroyed) res.status(410).json({ error: 'Reading was cancelled.' })
        return
      }
      const expiresAt = this.#set(group, { kind: 'review', results })
      res.json({ results, expiresAt } satisfies SearchReview)
    })
    router.post('/share', (req, res) => {
      const input = share.safeParse(req.body)
      if (!input.success) return res.status(400).json({ error: 'Choose one to six readable excerpts.' })
      const { group, choices } = input.data
      const stage = this.#stage(group)
      if (stage?.kind !== 'review') return res.status(410).json({ error: expired })
      const selected = pick(stage.results, choices)
      const sources = selected?.flatMap(({ title, url, text }) => (text ? [{ title, url, text }] : []))
      if (!sources || sources.length !== choices.length)
        return res.status(400).json({ error: 'Only readable excerpts can be shared.' })
      const [first, ...rest] = sources
      const token = randomUUID()
      this.#set(group, {
        kind: 'send',
        token,
        reading: { ...first, links: [], ...(rest.length ? { sources: rest } : {}) },
      })
      res.json({ token })
    })
  }
}
