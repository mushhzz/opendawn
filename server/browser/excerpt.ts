import { Parser } from 'htmlparser2'
import {
  comparisonPaths,
  evidenceOffset,
  researchAddress,
  type BrowserSource,
  type ComparisonFocus,
} from '../../shared/browser.ts'
import { LinkError, readDocument } from './link.ts'

const excerptLength = 3200
const omit = new Set(
  'script style template noscript form fieldset button input textarea select option iframe object embed svg canvas audio video dialog'.split(
    ' ',
  ),
)
const chrome = new Set(['nav', 'aside', 'footer'])
const blocks = new Set('p li td th tr article section div br h1 h2 h3 h4 h5 h6 blockquote pre'.split(' '))

function clean(raw: string, limit: number) {
  const text = raw
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n[ \n]*/g, '\n')
    .trim()
  return text.length <= limit
    ? text
    : text
        .slice(0, limit - 1)
        .toWellFormed()
        .trimEnd() + '…'
}

/** Keep evidence in document order, with enough preceding context to read
 * headings and labels. Never synthesize a price or join distant fragments. */
function excerpt(raw: string, focus: ComparisonFocus) {
  if (focus === 'listed') return clean(raw, excerptLength)
  const text = clean(raw, 28_000)
  if (text.length <= excerptLength) return text
  const index = evidenceOffset(text, focus)
  if (index < excerptLength - 400) return clean(text, excerptLength)
  const offset = Math.min(index - 650, text.length - excerptLength + 1)
  const line = text.indexOf('\n', offset)
  const start = line > 0 && line < offset + 320 ? line + 1 : offset
  return clean('…' + text.slice(start).toWellFormed(), excerptLength)
}

interface Exploration {
  origin: string
  paths: string[]
  next?: string
}

// Candidate URLs must match a displayed path on the same origin. We never
// fetch a generated URL, honor <base>, consume form actions or follow a chain.
function considerLink(scope: Exploration, href: string, label: string) {
  if (!href || href.length > 1024 || /[?\\\u0000-\u0020\u007f]/.test(href)) return
  try {
    const url = new URL(href, scope.origin)
    if (url.origin !== new URL(scope.origin).origin) return
    const path = url.pathname.replace(/\/$/, '')
    const rank = scope.paths.indexOf(path)
    if (rank < 0 || researchAddress(url.href, label) !== url.origin + url.pathname) return
    if (scope.next && rank >= scope.paths.indexOf(new URL(scope.next).pathname.replace(/\/$/, ''))) return
    scope.next = url.origin + url.pathname
  } catch {
    // A malformed page link is not a reason to fail the document.
  }
}

// Static text only. Navigation may supply a candidate link for comparison,
// but its wording, forms, scripts, hidden elements and media are never evidence.
function extractHtml(raw: string, focus: ComparisonFocus, scope?: Exploration) {
  let depth = 0,
    elements = 0,
    omitted = 0,
    navigation = 0,
    titleDepth = 0,
    bodyDepth = 0,
    paragraph = 0
  let anchor: { href: string; label: string; depth: number } | undefined
  let title = '',
    all = '',
    body = '',
    prose = ''
  const capacity = focus === 'listed' ? 9000 : 28_000
  const collect = (value: string) => {
    if (all.length < capacity) all += value
    if (bodyDepth && body.length < capacity) body += value
    if (paragraph && prose.length < capacity) prose += value
  }
  const parser = new Parser({
    onopentag(name, attrs) {
      if (++depth > 120 || ++elements > 45_000) throw new LinkError('This page is too complex to read.')
      if (omitted) return
      if (
        omit.has(name) ||
        Object.hasOwn(attrs, 'hidden') ||
        Object.hasOwn(attrs, 'contenteditable') ||
        attrs['aria-hidden'] === 'true' ||
        /^(?:dialog|textbox)$/.test(attrs.role || '') ||
        /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(attrs.style || '')
      ) {
        omitted = depth
        return
      }
      if (
        scope &&
        name === 'a' &&
        attrs.href &&
        !Object.hasOwn(attrs, 'download') &&
        !Object.hasOwn(attrs, 'onclick') &&
        !Object.hasOwn(attrs, 'ping') &&
        !/(?:^|\s)(?:nofollow|sponsored|ugc)(?:$|\s)/i.test(attrs.rel || '')
      )
        anchor = { href: attrs.href, depth, label: (attrs['aria-label'] || attrs.title || '').slice(0, 350) + ' ' }
      if (navigation) return
      if (chrome.has(name) || /^(?:navigation|banner|contentinfo)$/.test(attrs.role || '')) {
        navigation = depth
        return
      }
      if (name === 'title') titleDepth = depth
      if (!bodyDepth && (name === 'main' || name === 'article' || attrs.role === 'main')) bodyDepth = depth
      if (name === 'p') paragraph = depth
      if (blocks.has(name)) collect('\n')
    },
    ontext(value) {
      if (omitted) return
      if (anchor && anchor.label.length < 512) anchor.label += value.slice(0, 512)
      if (navigation) return
      if (titleDepth) {
        if (title.length < 512) title += value.slice(0, 512)
        return
      }
      // Source indentation is whitespace. Paragraph and block boundaries
      // come from the tags, so inline links preserve their natural spacing.
      collect(value.slice(0, capacity).replace(/\s+/g, ' '))
      if (prose.length >= capacity && focus === 'listed') parser.pause()
    },
    onclosetag(name) {
      if (anchor?.depth === depth && scope) {
        considerLink(scope, anchor.href, anchor.label)
        anchor = undefined
      }
      if (!omitted && !navigation && blocks.has(name)) collect('\n')
      if (depth === omitted) omitted = 0
      if (depth === navigation) navigation = 0
      if (depth === titleDepth) titleDepth = 0
      if (depth === bodyDepth) bodyDepth = 0
      if (depth === paragraph) paragraph = 0
      depth--
    },
  })
  parser.end(raw)
  const paragraphs = excerpt(prose, focus)
  const main = excerpt(body, focus)
  const text = focus === 'listed' && paragraphs.length >= 350 ? paragraphs : main || excerpt(all, focus)
  return { text, title: clean(title, 200) }
}

export async function readPage(
  url: string,
  signal: AbortSignal,
  focus: ComparisonFocus = 'listed',
  follow = false,
): Promise<{ source: BrowserSource | { title: string; url: string; error: string }; next?: string }> {
  // The shared reader checks the exact URL and all resolved addresses, pins
  // TLS to a public answer and enforces the 2 MiB limit on this one document.
  const file = await readDocument(url, signal, () => {})
  signal.throwIfAborted()
  const raw = new TextDecoder(file.contentType.split('charset=')[1]).decode(file.body)
  const paths = comparisonPaths[focus]
  const scope: Exploration | undefined =
    follow && paths.length && !paths.includes(new URL(url).pathname.replace(/\/$/, ''))
      ? { origin: url, paths }
      : undefined
  const { title, text } = file.contentType.startsWith('text/plain;')
    ? { title: '', text: excerpt(raw.slice(0, 32_000).replace(/\r\n?/g, '\n'), focus) }
    : extractHtml(raw, focus, scope)
  // A JS-rendered homepage can still have a perfectly ordinary, approved
  // pricing link in static navigation. Never treat navigation as evidence.
  const identity = { url, title: title || new URL(url).hostname }
  const source = /[\p{L}\p{N}]/u.test(text)
    ? { ...identity, text }
    : { ...identity, error: 'No readable excerpt was found. This page may require a browser.' }
  return { source, next: scope?.next }
}
