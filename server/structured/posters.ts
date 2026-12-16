import { Parser } from 'htmlparser2'
import type { Job } from '../store.ts'
import { requireFormat, label, type GeneratedFile } from './validate.ts'
import { checkEventCopy } from './web.ts'

/** Use a fixed responsive grid only when the brief describes one portrait
 * event poster. Other HTML, custom layouts, edits and conversions stay open. */
export function posterPlan(job: Job) {
  const c = job.compose
  if (
    job.mode !== 'artifact' ||
    c.kind !== 'design' ||
    c.artifact ||
    c.attachments?.length ||
    c.sourceId ||
    c.quote ||
    c.skill ||
    c.browser ||
    job.reference ||
    job.extraContext ||
    c.text.length > 1500
  )
    return
  const request = c.text
  if (
    !/\b(?:poster|flyer|flier)\b/i.test(request) ||
    !/\b(?:event|when|venue|admission|open house|doors|print exchange|exhibition|conference|party|festival|workshop|meetup|\d\s*[ap]m)\b/i.test(
      request,
    )
  )
    return
  if (
    /\b(?:landscape|horizontal|square|px|pixels?|panels|two[- ]sided|series|multiple|variations?|versions?|qr|logo|brand kit|photo\w*|3d|image of|illustration of|html|animation|animated|interactive|map|timetable)\b|\d\s*[x×:]\s*\d{2,4}\s*(?:px|mm|cm|in)\b/i.test(
      request,
    )
  )
    return
  const typeset =
    /\b(?:text[- ]only|type[- ]only|typography[- ]only|no (?:artwork|illustrations?|graphics?|images?|svg)|without (?:artwork|illustrations?|graphics?|images?|svg))\b/i.test(
      request,
    )
  const graphic =
    !typeset &&
    /\b(?:abstract|geometric|shapes|svg|graphic(?:s)?|waves?|illustration|pattern|line art)\b/i.test(request)
  if (
    !graphic &&
    !typeset &&
    /\b(?:draw|painting|painted|icon|illustrated|large picture|picture of|image|depict)\b/i.test(request)
  )
    return
  const fields = [
    'title',
    'description',
    'when',
    'where',
    'detail',
    'paper',
    'ink',
    'accent',
    'typeface',
    'alignment',
  ]
  if (graphic) fields.push('artwork')
  return {
    fields,
    guide: [
      'Make a single event poster in a JSON object. The app will compose all the copy and artwork into a portrait print. Supply exactly these string fields in this order: ' +
        fields.join(', ') +
        '.',
      'Use a short title. Copy the event description literally when supplied. Put the full date and time range (both endpoints, no added year) together in when. Put the place in where. Put remaining items like admission in detail. Omit labels, markdown and trailing punctuation. Leave any unknown fields empty. Never invent a venue, names, calendar details or wording.',
      'Choose paper (background), ink (readable main type) and accent (contrasting secondary color) as six-digit #RRGGBB colors from the brief. typeface is either sans or serif. alignment is left or center.',
      graphic
        ? "In artwork supply your own finished inline SVG as one string. Use single quotes on attributes, viewBox='0 0 600 400'. Make an original, striking, full-bleed abstract print using the requested colors. Use several BIG overlapping filled shapes spanning from x=0 to x=600 and y=0 to y=400 and smooth curves to express the requested subject. Use only svg, path, rect, circle, ellipse, polygon and line elements. Flat #RRGGBB fills and strokes. Use no text, transforms, styles, comments, links, code, repeated elements or groups. Keep artwork below 1800 characters."
        : '',
    ]
      .filter(Boolean)
      .join(' '),
    read: (data: Record<string, unknown>) => render(request, graphic, data),
  }
}

function escape(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}
function color(value: unknown, fallback: string) {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback
}

function lightness(hex: string) {
  const rgb = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]
}
function contrast(fg: string, bg: string) {
  const a = lightness(fg) + 0.05,
    b = lightness(bg) + 0.05
  return Math.max(a / b, b / a)
}

const shapes = new Set(['path', 'rect', 'circle', 'ellipse', 'polygon', 'polyline', 'line'])
const dimensions = new Set([
  'x',
  'y',
  'x1',
  'x2',
  'y1',
  'y2',
  'rx',
  'ry',
  'cx',
  'cy',
  'width',
  'height',
  'r',
  'stroke-width',
  'opacity',
  'stroke-opacity',
  'fill-opacity',
])
/** Retain only model-supplied vector primitives and literal paint values.
 * The generated document is also sanitized at the static preview boundary. */
function artwork(input: unknown) {
  requireFormat(typeof input === 'string' && input.length <= 12000, 'Use one compact inline SVG in artwork.')
  let html = '',
    count = 0,
    svg = false,
    finished = false
  const parser = new Parser(
    {
      onopentag(name, attrs) {
        if (name === 'svg') {
          requireFormat(!svg, 'Use one SVG element only.')
          svg = true
          const box =
            attrs.viewBox
              ?.trim()
              .split(/[\s,]+/)
              .map(Number) ?? []
          requireFormat(
            box.length === 4 &&
              box.every((v) => Number.isFinite(v) && Math.abs(v) < 10000) &&
              box[2] > 0 &&
              box[3] > 0,
            "Use viewBox='0 0 600 400' for the artwork.",
          )
          html += `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box.join(' ')}" preserveAspectRatio="xMidYMid slice" aria-hidden="true">`
          return
        }
        requireFormat(
          svg && !finished && shapes.has(name) && ++count <= 48,
          'Use only basic vector shapes inside a single SVG. No groups, effects, embedded resources or scripts.',
        )
        let attributes = ''
        for (const [key, value] of Object.entries(attrs)) {
          const v = value.trim()
          if (
            ((key === 'fill' || key === 'stroke') &&
              /^(?:#[0-9a-f]{3,8}|none|black|white|transparent)$/i.test(v)) ||
            (dimensions.has(key) && /^-?(?:\d+\.?\d*|\.\d+)%?$/.test(v)) ||
            (key === 'd' && /^[Mm][\s0-9MmLlZzVvHhCcQqTtSsAaEe.,+-]+$/.test(v)) ||
            (key === 'points' && /^[\s0-9Ee.,+-]+$/.test(v)) ||
            (key === 'stroke-linecap' && /^(?:round|square|butt)$/.test(v))
          )
            attributes += ' ' + key + '="' + v + '"'
        }
        requireFormat(name !== 'path' || attributes.includes(' d='), 'Give every SVG path valid coordinates.')
        html += '<' + name + attributes + '/>'
      },
      onclosetag(name, implicit) {
        if (name === 'svg' && !implicit) finished = true
      },
    },
    { xmlMode: true },
  )
  parser.end(input)
  requireFormat(svg && finished && count > 0, 'Include complete painted artwork inside <svg> and </svg>.')
  return html + '</svg>'
}

function render(request: string, graphic: boolean, data: Record<string, unknown>): GeneratedFile {
  const title = label(data.title, 'poster title', 90)
  const line = (id: string, limit: number) => {
    const value = data[id]
    requireFormat(
      typeof value === 'string' && value.length <= limit,
      'Keep ' + id + ' below ' + limit + ' characters.',
    )
    return /^(?:n\/a|unknown|null|none)$/i.test(value.trim()) ? '' : value.trim().replace(/\s+/g, ' ')
  }
  const description = line('description', 180),
    when = line('when', 95),
    where = line('where', 110),
    detail = line('detail', 140)
  const visible = [title, description, when, where, detail].join(' ')
  checkEventCopy(request, visible)
  const paper = color(data.paper, '#fffcf0')
  const dark = contrast('#101010', paper) > contrast('#ffffff', paper) ? '#101010' : '#ffffff'
  const ink = color(data.ink, dark)
  const type = contrast(ink, paper) >= 4.5 ? ink : dark
  const accent = color(data.accent, type)
  const font = data.typeface === 'serif' ? 'Georgia,serif' : '"Helvetica Neue",Arial,sans-serif'
  const size = Math.max(
    6,
    Math.min(graphic ? 18 : 25, Math.round((title.length > 12 ? 225 : 132) / Math.max(4, title.length))),
  )
  const small = visible.length > 200
  const image = graphic ? artwork(data.artwork) : ''
  const sections = [when, where, detail]
    .filter(Boolean)
    .map((s) => '<p>' + escape(s) + '</p>')
    .join('\n      ')
  const body = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escape(title)}</title>
  <style>
    * { box-sizing:border-box }
    body { display:grid; place-items:center; min-height:100vh; min-height:100dvh; margin:0; color:${type}; background:${paper}; font-family:${font} }
    main { width:min(100vw,68dvh); height:min(100dvh,150vw); container-type:size }
    article { height:100%; padding:6cqw; display:grid; grid-template-rows:${graphic ? 'auto minmax(0,1fr) auto' : 'minmax(0,1fr) auto'}; gap:4cqw; text-align:${data.alignment === 'center' ? 'center' : 'left'}; overflow-wrap:anywhere }
    header { align-self:${graphic ? 'start' : 'center'} }
    h1,p,figure { margin:0 }
    h1 { font-size:${size}cqw; font-weight:800; line-height:.94; letter-spacing:-.06em; text-wrap:balance }
    header p { margin-top:3cqw; font:500 ${small ? 4.2 : 5.2}cqw/1.15 "Helvetica Neue",Arial,sans-serif; letter-spacing:-.03em; text-wrap:balance }
    figure { min-width:0; min-height:0 }
    svg { display:block; width:100%; height:100% }
    footer { border-top:.8cqw solid ${contrast(accent, paper) >= 2 ? accent : type}; padding-top:3cqw; display:grid; gap:1.3cqw; letter-spacing:-.037em; font:600 ${small ? 3.9 : 4.8}cqw/1.08 "Helvetica Neue",Arial,sans-serif }
    footer p:first-child { color:${contrast(accent, paper) >= 4.5 ? accent : type}; font-size:${when.length > 28 || small ? 5.2 : 6.3}cqw; font-weight:800 }
    @media print { @page { margin:0 } body { print-color-adjust:exact } }
  </style>
</head>
<body>
  <main><article>
    <header>
      <h1>${escape(title)}</h1>
      ${description ? '<p>' + escape(description) + '</p>' : ''}
    </header>
    ${graphic ? '<figure>' + image + '</figure>' : ''}
    <footer>
      ${sections}
    </footer>
  </article></main>
</body>
</html>`
  return { title, body }
}
