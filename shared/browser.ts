export interface BrowserSource {
  title: string
  url: string
  text: string
}

/** Only explicitly shared linked pages belong in this model-facing shape. */
export interface BrowserReading extends BrowserSource {
  links: { text: string; url: string }[]
  sources?: BrowserSource[]
  /** Imported excerpts carry their delivery approval. The selected page
   * was provided by the user and must never trigger a visit. */
  tabConsent?: 'local' | 'online'
  tabRecipients?: import('./providers.ts').ModelConfig[]
}

export const browserSourceLimit = 3
/** Comparison plans may inspect two public pages at each listed site, but only
 * individually checked excerpts count against the model-facing limit. */
export const researchSourceLimit = 6

/** Search results are display data. Only server-issued keys in the matching
 * position can enter a read-only batch. A null key means single visits only. */
export interface SearchOffer {
  group: string
  keys: (string | null)[]
  expiresAt: number
}

export interface SearchReview {
  results: BrowserResult[]
  expiresAt: number
}

/** Local review UI only. Opaque keys are bound to one snapshot of the original page. */
export interface BrowserLink {
  key: string
  title: string
  url: string
}

export interface BrowserLinks {
  group: string
  pageText: string
  items: BrowserLink[]
}

export type BrowserResult = BrowserLink & ({ text: string; error?: never } | { text?: never; error: string })

export interface BrowserReview {
  root: BrowserSource
  results: BrowserResult[]
}

export interface BrowserStatus {
  sessionId?: string
  mode: 'closed' | 'loading' | 'assistant' | 'manual'
  title: string
  url: string
  error?: string
}

export const browserViewport = { width: 1024, height: 768 } as const

export const phoneViewport = { width: 390, height: 585 } as const

export type BrowserInput =
  | { kind: 'viewport'; phone: boolean }
  | { kind: 'navigate'; url: string }
  | { kind: 'back' | 'forward' | 'reload' }
  | { kind: 'click' | 'move'; x: number; y: number }
  | { kind: 'drag'; x: number; y: number; toX: number; toY: number }
  | { kind: 'scroll'; x: number; y: number; dx: number; dy: number }
  | { kind: 'type'; text: string }
  | { kind: 'key'; key: string }

/**
 * Canonicalise before displaying an approval. Actual DNS results MUST also be
 * checked and pinned by the browser transport for every outbound connection.
 */
export function normalizeBrowserUrl(input: string): string {
  const invalid = 'Enter a public http or https website without credentials or a custom port.'
  if (typeof input !== 'string' || input.length > 4096 || /[\u0000-\u001f\u007f\\]/.test(input)) {
    throw new Error(invalid)
  }
  const raw = input.trim()
  let url: URL
  try {
    url = new URL(/^[a-z][\w+.-]*:/i.test(raw) ? raw : 'https://' + raw)
  } catch {
    throw new Error(invalid)
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  // URL canonicalises IP address variants. Require ordinary public DNS names.
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    host.length > 253 ||
    !/^(?:[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(host) ||
    /\.(?:localhost|local|internal|home|lan|onion|arpa|invalid|test|example|corp)$/.test(host) ||
    url.href.length > 4096
  ) {
    throw new Error(invalid)
  }
  url.hostname = host
  return url.href
}

/** Local user's live view. Never pass this shape to a model or store it. */
export interface BrowserView extends BrowserStatus {
  id: string
  visiting?: string
  /** A reviewed destination is rendered offline until an explicit manual reload. */
  restricted?: boolean
  suggestionBlocked?: boolean
  frame?: string
  phone?: boolean
  back?: boolean
  forward?: boolean
}

/** A single-use reference to one rendered anchor. No selectors or actions
 * supplied by a page or model are accepted from the client. */
export interface BrowserSuggestion extends BrowserLink {
  rationale: string
  source: 'ollama' | 'rules' | 'fallback'
  expiresAt: number
}

export const navigationTopicLimit = 120

export const browserKeys = [
  'Tab',
  'Shift+Tab',
  'Enter',
  'Escape',
  'Backspace',
  'Delete',
  'Home',
  'End',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'PageUp',
  'PageDown',
  'ControlOrMeta+a',
  'ControlOrMeta+z',
  'ControlOrMeta+Shift+z',
] as const

// Limit exploration to ordinary document paths. This is deliberately narrower
// than a URL a person can type in the browser. A path is never proof of intent.
const actions =
  /(?:^|[\W_])(?:accounts?|admin|auth|oauth2?|sso|session|profile|settings|sign[-_ ]?(?:in|out|up)|log[-_ ]?(?:in|out|off)|register|accept|approve|checkout|cart|buy|purchase|orders?|pay(?:ment)?|billing|subscribe|unsubscribe|confirm|delete|remove|cancel|reset|password|tokens?|verify|activate|invite|join|revoke|redeem|submit|send|post|edit|save|update|add|download|upload|api|redirect|track(?:ing)?|pixel|webhook)(?:$|[\W_])/i
const opaque = /[a-f0-9]{24,}|[a-z0-9]{48,}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/i

/** Return the exact URL that will be shown and fetched, without a local fragment.
 * Never turn a query-bearing link into a different, query-free request. */
export function researchAddress(input: string, label = ''): string {
  try {
    if (!input.startsWith('https://') || input.length > 1024 || input.includes('?')) return ''
    const url = new URL(normalizeBrowserUrl(input))
    const path = decodeURIComponent(url.pathname)
    if (
      url.protocol !== 'https:' ||
      url.href.length > 1024 ||
      /[^\p{L}\p{M}\p{N} .~_()/+-]/u.test(path) ||
      /%2f|\/\//i.test(url.pathname) ||
      actions.test(url.hostname + path) ||
      actions.test(label) ||
      opaque.test(url.hostname + path)
    )
      return ''
    const extension = path
      .split('/')
      .at(-1)
      ?.match(/\.([a-z][a-z0-9]{0,7})$/i)?.[1]
    if (extension && !/^(?:html?|xhtml|php|aspx?|txt|md)$/i.test(extension)) return ''
    url.hash = ''
    return url.href
  } catch {
    return ''
  }
}

/** The follow-up scope is an exact path list, never a domain wildcard.
 * A path has to occur in a real link on the starting page to be requested. */
export const comparisonFocuses = ['listed', 'pricing', 'features', 'about'] as const
export type ComparisonFocus = (typeof comparisonFocuses)[number]
export const comparisonPaths: Record<ComparisonFocus, string[]> = {
  listed: [],
  pricing: ['/pricing', '/plans', '/prices', '/pricing-plans'],
  features: ['/features', '/product', '/products', '/platform'],
  about: ['/about', '/about-us', '/company', '/overview'],
}

/** Human input can omit the scheme, but comparisons may only stage safe
 * public HTTPS page URLs. Apply this on both sides of the preview. */
export function comparisonUrl(raw: string) {
  const input = raw.trim()
  if (!input || input.length > 1024 || /[?#\\\s]/.test(input) || input.startsWith('/')) return ''
  const url = researchAddress(/^[a-z][\w+.-]*:/i.test(input) ? input : 'https://' + input)
  if (!url || /(?:^|\.)doi\.org$/i.test(new URL(url).hostname)) return ''
  return url
}

export interface ComparisonPage extends BrowserLink {
  parent?: string
  state: 'queued' | 'read' | 'skipped' | 'failed'
  note?: string
  sample?: string
}

export interface ComparisonView {
  group: string
  cursor: string
  expiresAt: number
  focus: ComparisonFocus
  pages: ComparisonPage[]
  review?: SearchReview
}

/** A reading aid only. A matching currency or keyword does not verify a claim. */
export function evidenceOffset(text: string, focus: ComparisonFocus) {
  if (focus === 'listed') return 0
  const match =
    focus === 'pricing'
      ? /(?:[$€£¥₹]\s*\d|\b(?:USD|AUD|EUR|GBP|CAD|NZD)\s*\d|\d+(?:[.,]\d+)?\s*(?:USD|AUD|EUR|GBP|CAD|NZD)\b)/i
      : focus === 'features'
        ? /\b(?:features?|capabilities|platform|products?)\b/i
        : /\b(?:our (?:company|mission|story)|about us|founded)\b/i
  return text.search(match)
}

/** One contiguous quote, identical during a pause and the final review. */
export function evidenceSample(text: string, focus: ComparisonFocus) {
  const match = evidenceOffset(text, focus)
  const start = Math.max(0, match - 76)
  const end = Math.min(text.length, start + 232)
  return {
    quote: (start ? '…' : '') + text.slice(start, end).toWellFormed() + (end < text.length ? '…' : ''),
    truncated: start > 0 || end < text.length,
    matched: match >= 0,
  }
}
