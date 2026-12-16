import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  comparisonFocuses,
  comparisonPaths,
  comparisonUrl,
  evidenceSample,
  researchSourceLimit,
  type BrowserResult,
  type ComparisonFocus,
  type ComparisonPage,
  type ComparisonView,
} from '../../shared/browser.ts'

export const planInput = z.strictObject({
  focus: z.enum(comparisonFocuses),
  urls: z
    .array(
      z
        .string()
        .min(1)
        .max(1024)
        .refine((url) => comparisonUrl(url) === url),
    )
    .min(1)
    .max(researchSourceLimit)
    .refine((urls) => new Set(urls).size === urls.length),
})
export const stepInput = z.strictObject({
  group: z.uuid(),
  cursor: z.uuid(),
  key: z.uuid(),
  skip: z.boolean().optional(),
})

function nextPage(url: string, parent?: string): ComparisonPage {
  return { key: randomUUID(), url, title: new URL(url).hostname, state: 'queued', parent }
}

/** The UI holds a cursor, not the queue. A step can only visit (or skip) a
 * pending key at the current revision. An approved site can add one hop,
 * admitted by the focus path list and only if found in a real anchor. */
export class Comparison {
  readonly pages: ComparisonPage[]
  readonly focus: ComparisonFocus
  readonly #collected = new Map<string, BrowserResult>()
  cursor = randomUUID()

  constructor(plan: z.infer<typeof planInput>) {
    this.pages = plan.urls.map((url) => nextPage(url))
    this.focus = plan.focus
  }

  record(page: ComparisonPage, result: BrowserResult, next?: string) {
    this.#collected.set(page.key, result)
    page.title = result.title
    page.state = result.text ? 'read' : 'failed'
    page.note = result.error
    if (result.text) page.sample = evidenceSample(result.text, this.focus).quote
    if (page.parent || this.focus === 'listed') return
    const existing = new URL(page.url)
    const paths = comparisonPaths[this.focus]
    if (paths.includes(existing.pathname.replace(/\/$/, ''))) return
    if (!next) {
      page.note ||= 'No matching link found'
      return
    }
    // Independently enforce origin, path, uniqueness and depth even if link
    // discovery changes. No further pages can be added by the second hop.
    const candidate = new URL(next)
    if (
      comparisonUrl(next) !== next ||
      candidate.origin !== existing.origin ||
      !paths.includes(candidate.pathname.replace(/\/$/, '')) ||
      this.pages.some((p) => p.url === next || p.parent === page.key)
    )
      return
    this.pages.splice(this.pages.indexOf(page) + 1, 0, nextPage(next, page.key))
  }

  get complete() {
    return !this.pages.some((p) => p.state === 'queued')
  }

  finish() {
    for (const page of this.pages) {
      if (page.state === 'queued') page.state = 'skipped'
    }
    // Keep the same order on screen and in the model's numbered source list,
    // even when a person visited the pages in a different order.
    return this.pages.flatMap((page) => this.#collected.get(page.key) || [])
  }

  view(group: string, expiresAt: number, results?: BrowserResult[]): ComparisonView {
    return {
      group,
      expiresAt,
      cursor: this.cursor,
      focus: this.focus,
      pages: this.pages,
      review: results ? { results, expiresAt } : undefined,
    }
  }
}
