import { Parser } from 'htmlparser2'
import type { Attachment } from 'postal-mime'
import { mailTags, type MailNode, type MailView } from '../../shared/mail-view.ts'
import { validateImage } from '../files/images.ts'

export type DisplayMail = (html: string, attachments?: Attachment[]) => void

type Attributes = Record<string, string>
const omit = new Set(
  'head title script style template noscript iframe frame object embed svg math canvas audio video button input select textarea dialog'.split(
    ' ',
  ),
)
const replace = new Map([
  ['body', 'div'],
  ['section', 'div'],
  ['article', 'div'],
  ['header', 'div'],
  ['footer', 'div'],
  ['center', 'div'],
  ['font', 'span'],
  ['strike', 's'],
  ['del', 's'],
  ['ins', 'u'],
])

function link(value: string) {
  if (!value || value.length > 4096 || !/^https:\/\//i.test(value) || /[\s\\\p{Cc}\p{Bidi_Control}]/u.test(value))
    return
  const url = URL.parse(value)
  if (
    !url ||
    url.username ||
    url.password ||
    url.port ||
    !/\.[a-z][a-z0-9-]+$/i.test(url.hostname) ||
    /\.(localhost|local|internal|home|lan|onion|arpa|invalid|test|example|corp)$/.test(url.hostname)
  )
    return
  return url.href
}

// Convert only literal colors. No mail-supplied CSS, selectors, functions,
// positioning, generated content or network references enter the page.
function color(value: string, background: boolean) {
  let hex = /^#(?:[a-f\d]{3}|[a-f\d]{6})$/i.test(value) ? value : undefined
  const rgb = value.match(/^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i)
  if (rgb && rgb.slice(1).every((n) => Number(n) <= 255))
    hex =
      '#' +
      rgb
        .slice(1)
        .map((n) => Number(n).toString(16).padStart(2, '0'))
        .join('')
  if (!hex) return
  return 'color-mix(in srgb, ' + hex + ' 30%, var(' + (background ? '--bg' : '--ink') + '))'
}

function formatting(name: string, attrs: Attributes) {
  const style: Attributes = {}
  const css = new Map<string, string>()
  for (const rule of (attrs.style || '').slice(0, 4096).split(';')) {
    const i = rule.indexOf(':')
    if (i > 0)
      css.set(
        rule.slice(0, i).trim().toLowerCase(),
        rule
          .slice(i + 1)
          .toLowerCase()
          .replace(/!important\s*$/, '')
          .trim(),
      )
  }
  if (
    css.get('display') === 'none' ||
    css.get('visibility') === 'hidden' ||
    css.get('opacity') === '0' ||
    css.get('mso-hide') === 'all' ||
    /^(?:0|0px)$/.test(css.get('max-height') || '')
  )
    return
  const weight = css.get('font-weight') || ''
  if (/^(bold|bolder|[6-9]00)$/.test(weight)) style.fontWeight = 'bold'
  if (css.get('font-style') === 'italic') style.fontStyle = 'italic'
  const size = css.get('font-size')?.match(/^(\d{1,3}(?:\.\d{1,3})?)(px|pt)$/)
  if (size) style.fontSize = Math.min(34, Math.max(13, Number(size[1]) * (size[2] === 'pt' ? 4 / 3 : 1))) + 'px'
  const line = css.get('text-decoration') || css.get('text-decoration-line')
  if (line === 'underline' || line === 'line-through') style.textDecoration = line
  const align = css.get('text-align') || attrs.align || (name === 'center' ? 'center' : '')
  if (/^(left|right|center|justify)$/i.test(align)) style.textAlign = align.toLowerCase()
  if (css.get('white-space') === 'pre-wrap' || css.get('white-space') === 'pre') style.whiteSpace = 'pre-wrap'
  const foreground = color(css.get('color') || attrs.color || '', false)
  const background = color(css.get('background-color') || css.get('background') || attrs.bgcolor || '', true)
  if (foreground) style.color = foreground
  if (background) style.backgroundColor = background
  return style
}

const cid = (s: string) => s.trim().replace(/^<(.+)>$/, '$1')
function inlineImages(files: Attachment[]) {
  const byId = new Map<string, Attachment | null>()
  for (const file of files) {
    const id = cid(file.contentId || '')
    if (id) byId.set(id, byId.has(id) ? null : file)
  }
  let bytes = 1024 * 1024,
    pixels = 24_000_000,
    attempts = 24
  return (src: string) => {
    if (bytes <= 0 || pixels <= 0 || attempts <= 0) return
    let mime: string, data: Buffer
    if (/^cid:/i.test(src)) {
      const file = byId.get(cid(src.slice(4)))
      if (
        !file ||
        !(file.disposition === 'inline' || (file.related && !file.disposition)) ||
        typeof file.content === 'string' ||
        file.content.byteLength > bytes
      )
        return
      mime = file.mimeType
      data = Buffer.from(new Uint8Array(file.content))
    } else {
      const encoded =
        src.length <= bytes && /^data:(image\/(?:png|jpeg|webp));base64,([a-z\d+/]+={0,2})$/i.exec(src)
      if (!encoded) return
      mime = encoded[1].toLowerCase()
      data = Buffer.from(encoded[2], 'base64')
    }
    attempts--
    try {
      const size = validateImage(data, mime)
      if (size > pixels) return
      const url = 'data:' + mime + ';base64,' + data.toString('base64')
      if (url.length > bytes) return
      pixels -= size
      bytes -= url.length
      return url
    } catch {
      // Keep the rest of the message readable when one image is malformed.
    }
  }
}

/** Translate untrusted mail without parsing it in a browser. Unknown tags
 * lose their attributes. Excessively large or empty trees use plain text. */
export function mailView(html: string, files: Attachment[] = []): MailView | undefined {
  if (!html || html.length > 1024 * 1024) return
  const view: MailView = { content: [], blockedImages: false }
  const stack = [view.content]
  const imageUrl = inlineImages(files)
  let skip = 0,
    count = 0,
    visible = false
  const parser = new Parser({
    onopentag(name, attrs) {
      if (stack.length > 64 || ++count > 12000) throw new RangeError()
      const parent = stack.at(-1)!
      stack.push(parent)
      if (skip) return
      const style = formatting(name, attrs)
      if (omit.has(name) || Object.hasOwn(attrs, 'hidden') || !style) {
        skip = stack.length
        return
      }
      const tag = replace.get(name) || name
      if (!mailTags.has(tag)) return
      const node: Exclude<MailNode, string> = { tag, children: [] }
      if (Object.keys(style).length) node.style = style
      if (attrs.dir === 'ltr' || attrs.dir === 'rtl' || attrs.dir === 'auto') node.dir = attrs.dir
      if (tag === 'a') {
        node.href = link(attrs.href)
        if (!node.href) node.tag = 'span'
      }
      if (tag === 'img') {
        const src = attrs.src || ''
        const image = imageUrl(src)
        const width = Number(attrs.width)
        if (image) {
          node.image = image
          visible = true
          if (Number.isInteger(width) && width > 0 && width <= 1600) node.width = width
        } else {
          if (/^(?:https?:)?\/\//i.test(src) || attrs.srcset) view.blockedImages = true
          if (!attrs.alt?.trim() || width <= 2 || Number(attrs.height) <= 2) return
        }
        node.alt = (attrs.alt || '').slice(0, 240)
      }
      if (tag === 'ol' && /^-?\d{1,5}$/.test(attrs.start)) node.start = Number(attrs.start)
      if (tag === 'table' && /^(presentation|none)$/i.test(attrs.role)) node.presentation = true
      if (tag === 'td' || tag === 'th') {
        if (/^\d{1,2}$/.test(attrs.colspan)) node.colSpan = Number(attrs.colspan)
        if (/^\d{1,2}$/.test(attrs.rowspan)) node.rowSpan = Number(attrs.rowspan)
      }
      parent.push(node)
      stack[stack.length - 1] = node.children
    },
    onclosetag() {
      if (skip === stack.length) skip = 0
      stack.pop()
    },
    ontext(value) {
      if (skip) return
      const parent = stack.at(-1)!
      if (/\S/.test(value)) visible = true
      const last = parent.at(-1)
      if (typeof last === 'string') parent[parent.length - 1] = last + value
      else parent.push(value)
    },
  })
  try {
    parser.end(html.trim())
    if (visible) return view
  } catch {
    // Formatting is optional and must never prevent a signed source read.
  }
}
