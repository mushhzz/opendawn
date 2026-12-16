import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  browserSourceLimit,
  type BrowserLink,
  type BrowserLinks,
  type BrowserReading,
  type BrowserReview,
  type BrowserResult,
} from '../../shared/browser.ts'
import { LinkError } from './link.ts'
import { BrowserError, type IsolatedPage } from './page.ts'

const choices = z.array(z.uuid()).min(1).max(browserSourceLimit)
const selection = z.strictObject({ group: z.uuid(), choices })

/** A group can be visited once. Staged excerpts are never returned to a model
 * until the person explicitly chooses which results to share. */
export class ResearchGroup {
  readonly id = randomUUID()
  readonly #stop = new AbortController()
  readonly #page: IsolatedPage
  readonly #origin: string
  #available?: BrowserLink[]
  #review?: BrowserReview
  visiting?: string

  constructor(page: IsolatedPage) {
    this.#page = page
    this.#origin = page.location
  }

  cancel() {
    this.#stop.abort()
    this.#available = undefined
    this.#review = undefined
  }

  #verifyPage() {
    if (this.#stop.signal.aborted) throw new BrowserError('Research cancelled.')
    if (this.#page.manual || this.#page.location !== this.#origin)
      throw new BrowserError('The original page changed. Open Explore links again.')
  }

  async discover(): Promise<BrowserLinks> {
    const { links, text } = await this.#page.extract('links')
    this.#verifyPage()
    this.#available = links.map(({ text, url }) => ({ key: randomUUID(), title: text, url }))
    return { group: this.id, pageText: text, items: this.#available }
  }

  #select<T extends BrowserLink>(action: unknown, options?: T[]): T[] {
    this.#verifyPage()
    const selected = selection.safeParse(action)
    if (!selected.success || selected.data.group !== this.id || !options)
      throw new BrowserError('Choose up to three links from the current list.')
    const keys = selected.data.choices
    const approved = options.filter((item) => keys.includes(item.key))
    if (approved.length !== keys.length) throw new BrowserError('Select each available link only once.')
    return approved
  }

  async visit(action: unknown): Promise<BrowserReview> {
    const approved = this.#select(action, this.#available)
    // Consume the group synchronously so a duplicate click cannot start a second visit.
    this.#available = undefined
    const page = await this.#page.extract('links')
    this.#verifyPage()
    if (approved.some((item) => !page.links.some(({ url, text }) => item.url === url && item.title === text)))
      throw new BrowserError('A selected link changed. Open Explore links again to review the new list.')
    const root = { title: page.title, url: page.url, text: page.text.slice(0, 2000) }
    const results: BrowserResult[] = []
    for (const item of approved) {
      this.#verifyPage()
      this.visiting = item.key
      try {
        const source = await this.#page.readSource(item, this.#stop.signal)
        results.push({ key: item.key, ...source })
      } catch (error) {
        results.push({
          ...item,
          error:
            error instanceof LinkError
              ? error.message
              : 'Could not read this public page. It may be blocked or unavailable.',
        })
      } finally {
        this.visiting = undefined
      }
    }
    this.#verifyPage()
    this.#review = { root, results }
    return this.#review
  }

  share(action: unknown): BrowserReading {
    const selected = this.#select(action, this.#review?.results)
    if (!this.#review) throw new BrowserError('Review the selected pages before sharing.')
    const sources = selected.map(({ title, url, text }) => {
      if (!text) throw new BrowserError('Only readable pages can be shared.')
      return { title, url, text }
    })
    return { ...this.#review.root, links: [], sources }
  }
}
