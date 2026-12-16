import { parentPort, workerData } from 'node:worker_threads'
import { marked, Renderer, type Tokens } from 'marked'
import { editableSlides } from '../../shared/formats.ts'

const tooLarge = 'This PDF would be too complex. Split the file into smaller sections.'
class LayoutError extends Error {}
function limit(ok: unknown, message = tooLarge) {
  if (!ok) throw new LayoutError(message)
}
const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

// Only typeset text. No hyperlinks, media elements, user styles or raw HTML.
// Never trust "escaped" tokens from Markdown raw blocks.
class PrintRenderer extends Renderer {
  override text(token: Tokens.Text | Tokens.Escape): string {
    if ('tokens' in token && token.tokens) return this.parser.parseInline(token.tokens)
    return escape(token.text).replace(/&amp;((?:#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z\d]{1,24});)/gi, '&$1')
  }
  override html({ text }: Tokens.HTML | Tokens.Tag) {
    if (/^<br\s*\/?>$/i.test(text)) return '<br>'
    if (/^\s*<!--|^\s*<(?:script|style|iframe|object|embed|img|link|meta)\b/i.test(text)) return ''
    return escape(text)
  }
  override link({ tokens }: Tokens.Link) {
    return '<span class="reference">' + this.parser.parseInline(tokens) + '</span>'
  }
  override image({ text }: Tokens.Image) {
    return text ? '<em>' + escape(text) + '</em>' : ''
  }
  override code({ text }: Tokens.Code) {
    return '<pre><code>' + escape(text) + '</code></pre>'
  }
  override checkbox({ checked }: Tokens.Checkbox) {
    return '<span class="check">' + (checked ? '✓' : '') + '</span> '
  }
  override listitem(item: Tokens.ListItem) {
    return '<li' + (item.task ? ' class="task"' : '') + '>' + this.parser.parse(item.tokens) + '</li>'
  }
  override table(table: Tokens.Table) {
    limit(table.header.length <= 10, 'Split tables wider than 10 columns before exporting a PDF.')
    limit(table.rows.length * table.header.length <= 10000)
    return super.table(table).replace('<table>', table.header.length > 6 ? '<table class="dense">' : '<table>')
  }
}

const renderer = new PrintRenderer()
let budget = 40000
const walkTokens = () => limit(--budget >= 0)
const inline = (value: string) => marked.parseInline(value, { renderer, walkTokens, async: false })

function documentSource(title: string, body: string) {
  const html = marked.parse(body, { renderer, walkTokens, async: false })
  const heading = /^\s*<h1>/.test(html) ? '' : '<h1 dir="auto">' + escape(title) + '</h1>'
  return '<main>' + heading + html + '</main>'
}

function boardSource(title: string, body: string) {
  const lines = body
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const heading = lines[0]?.startsWith('# ') ? lines.shift()!.slice(2) : title
  limit(heading.length <= 220, 'Shorten the whiteboard title before exporting a PDF.')
  const lanes: { name: string; cards: string[] }[] = []
  for (const line of lines) {
    if (line.startsWith('## ')) {
      limit(line.length <= 180, 'Shorten the column headings before exporting a whiteboard PDF.')
      lanes.push({ name: line.slice(3), cards: [] })
    } else {
      if (!lanes.length) lanes.push({ name: '', cards: [] })
      lanes.at(-1)!.cards.push(line.replace(/^(?:[-*+•]|\d+[.)])\s+/, ''))
    }
  }
  limit(lanes.length <= 60 && lines.length <= 2000)
  if (!lanes.length) lanes.push({ name: '', cards: [] })
  let html = ''
  for (let i = 0; i < lanes.length; i += 3) {
    const columns = lanes.slice(i, i + 3).map(({ name, cards }) => {
      const items = cards.map((card) => '<p dir="auto">' + inline(card) + '</p>').join('')
      return (
        '<section class="lane">' +
        (name ? '<h2 dir="auto">' + inline(name) + '</h2>' : '') +
        '<div class="flow">' +
        items +
        '</div></section>'
      )
    })
    html +=
      '<article class="frame"><h1 dir="auto">' +
      inline(heading) +
      '</h1><div class="columns">' +
      columns.join('') +
      '</div></article>'
  }
  return html
}

function deckSource(title: string, body: string) {
  // Also handle older, hand-authored notes containing unescaped slide
  // separators. Strip them before identifying any slide boundaries.
  const marker = /<!--\s*(?:speaker\s+)?notes?\s*:/gi
  const visible: string[] = []
  let from = 0,
    match
  while ((match = marker.exec(body))) {
    const end = body.indexOf('-->', marker.lastIndex)
    limit(end !== -1, 'Close the unfinished speaker note before exporting a PDF.')
    visible.push(body.slice(from, match.index))
    from = marker.lastIndex = end + 3
  }
  visible.push(body.slice(from))
  const slides = editableSlides(visible.join(''))
  limit(slides.length && slides.length <= 120, 'Choose a presentation with 1 to 120 slides for PDF export.')
  return slides
    .map((slide, index) => {
      const lines = slide.body
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
      limit(lines.length <= 1500)
      const heading = Array.from(slide.title)
      if (heading.length > 200) lines.unshift(heading.splice(200).join(''))
      const copy = lines
        .map((line) => {
          const bullet = /^[-*+•]\s+/.test(line)
          return (
            '<p dir="auto"' +
            (bullet ? ' class="bullet"' : '') +
            '>' +
            inline(line.replace(/^([-+*•]|#{1,6})\s+/, '')) +
            '</p>'
          )
        })
        .join('')
      const label =
        index && title.toLowerCase() !== slide.title.toLowerCase()
          ? '<div class="topic">' + escape(title) + '</div>'
          : ''
      return (
        '<article class="frame' +
        (!index ? ' cover' : '') +
        '">' +
        label +
        '<h1 dir="auto">' +
        escape(heading.join('')) +
        '</h1><div class="flow">' +
        copy +
        '</div></article>'
      )
    })
    .join('')
}

try {
  const { kind, title, body } = workerData
  const html =
    kind === 'document'
      ? documentSource(title, body)
      : kind === 'slides'
        ? deckSource(title, body)
        : boardSource(title, body)
  limit(html.length <= 1_800_000)
  parentPort!.postMessage({ html })
} catch (error) {
  parentPort!.postMessage({ error: error instanceof LayoutError ? error.message : tooLarge })
}
