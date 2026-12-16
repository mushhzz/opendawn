import { Parser } from 'htmlparser2'
import { parse } from 'acorn'
import type { ModelRequest } from '../../shared/providers.ts'
import { normalizeFile } from '../../shared/formats.ts'
import { AppError, type Job } from '../store.ts'
import { ModelError } from '../providers/wire.ts'
import { FormatError, requireFormat } from './validate.ts'

export function checkEventCopy(request: string, visible: string) {
  const when =
    /\b\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m\.?\s*)?(?:–|—|-|\bto\b)\s*\d{1,2}(?::\d{2})?\s*[ap]\.?m\b|\b\d{1,2}(?::\d{2})?\s*[ap]\.?m\b|\b(?:\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2})\b|\b(?:19|20)\d{2}\b/gi
  const cleanup = (s: string) =>
    s
      .toLowerCase()
      .replace(/:00/g, '')
      .replace(/\bto\b|[—–]/g, '-')
      .replace(/[\s.,]/g, '')
      .replace(/([ap]m)-(?=.*\1)/, '-')
  const find = (s: string) => s.match(when) ?? []
  const shown = new Set(find(visible).map(cleanup))
  const missing = find(request).filter((t) => !shown.has(cleanup(t)))
  requireFormat(
    !missing.length,
    'Include the exact date and time in the visible copy, including both ends of every range. Missing ' +
      missing.slice(0, 5).join(', ') +
      '.',
  )
  requireFormat(
    (visible.match(/\b(?:19|20)\d{2}\b/g) || []).every((year) => request.includes(year)),
    'Do not invent a year for the event.',
  )
}

function startUnchecked(text: string) {
  return (
    /\b(?:check\s?box|toggle)\b/i.test(text) &&
    /\b(?:optional|unchecked|off by default|deselected)\b/i.test(text) &&
    !/\b(?:initially|default(?:s to)?|starts?(?: out)?|initial|pre[- ]?)\s*(?:on|checked|selected|yes|enabled|true|included)\b|\b(?:selected|checked|included|on|enabled) by default\b/i.test(
      text,
    )
  )
}

export function pageInstructions(text: string) {
  const lines = [
    'Generate one compact complete HTML5 file with viewport meta, title, inline CSS and all JavaScript just before </body>. No comments, imports, network, navigation, links, forms or external resources. Close </html>.',
    'Build a polished single-purpose layout with a strong type hierarchy, good contrast, expressive color, simple responsive spacing, border-box and a fluid width. Every control must have a visible label, work by keyboard, and fit a 320px viewport. Keep all user-supplied facts and values.',
    'For interactive tools define one update() function reading current inputs, recalculating and displaying all results. Register input and change listeners once. Validate each number against min and max and use the initial value for invalid input. Reset restores exactly the initial values then calls update(). Set correct visible initial values in HTML and call update() at the end of the script.',
  ]
  if (startUnchecked(text))
    lines.push(
      'Start optional checkboxes UNCHECKED with no checked attribute. Include the extra cost only when selected. Reset also clears it.',
    )
  return lines.join(' ')
}

/** Verify the shape of generated output without running a DOM, loading URLs
 * or executing any model code. The preview's isolation remains independent. */
export function checkWebFile(j: Job, raw: string) {
  const c = j.compose
  const body = normalizeFile(raw, c.kind!)
  requireFormat(
    /^(?:<!doctype\s+html[^>]*>\s*)?<html\b/i.test(body) && /<\/html>\s*$/i.test(body),
    'Return a complete HTML5 document from <!DOCTYPE html> to </html>. Shorten the code so the file is complete.',
  )
  let htmlBody = false,
    ended = false,
    head = false,
    visible = '',
    css = '',
    script = '',
    module = false
  let mode = 'content'
  const scripts: string[] = []
  const checks: boolean[] = []
  let external = false
  const parser = new Parser({
    onopentag(name, attrs) {
      if (name === 'body') htmlBody = true
      if (name === 'head') head = true
      if (name === 'script') {
        mode = 'script'
        script = ''
        module = attrs.type === 'module'
        if (attrs.type && !module && !/(java|ecma)script/i.test(attrs.type)) mode = 'data'
        if (attrs.src) external = true
      }
      if (name === 'style') mode = 'style'
      if (
        (name === 'link' && attrs.rel === 'stylesheet' && attrs.href) ||
        (name === 'img' && attrs.src && !attrs.src.startsWith('data:'))
      )
        external = true
      if (name === 'input' && attrs.type?.toLowerCase() === 'checkbox')
        checks.push(Object.hasOwn(attrs, 'checked'))
      if (attrs.style) css += ' ' + attrs.style
    },
    onclosetag(name, implicit) {
      if (name === 'body' && !implicit) ended = true
      if (name === 'head') head = false
      if (name === 'script' && mode === 'script' && script.trim()) {
        try {
          parse(script, { ecmaVersion: 'latest', sourceType: module ? 'module' : 'script' })
        } catch {
          throw new FormatError(
            'Use valid JavaScript syntax. Check closing quotes and brackets and return the complete script.',
          )
        }
        scripts.push(script)
      }
      if (name === 'script' || name === 'style') mode = 'content'
    },
    ontext(text) {
      if (mode === 'style') css += text
      if (mode === 'script') script += text
      if (mode === 'content' && !head && htmlBody) visible += text + ' '
    },
  })
  parser.end(body)
  requireFormat(htmlBody && ended, 'Return a full HTML document with an explicit <body> and </body>.')
  requireFormat(
    !external && !/@import\s+(?:url|\x22|\x27)/i.test(css),
    'Use only embedded assets and inline code. No imported styles, external photos, scripts or libraries can load.',
  )
  if (c.kind === 'page') {
    if (
      !c.artifact &&
      !/\b(?:static|mock[- ]?up|no scripts?|no (?:java)?script|without (?:java)?script)\b/i.test(c.text)
    ) {
      if (/\b(?:calculator|stopwatch|interactive (?:quiz|timer|game|tool))\b/i.test(c.text))
        requireFormat(scripts.length, 'Include a working inline script for the interaction and all controls.')
      if (startUnchecked(c.text) && checks.length === 1)
        requireFormat(!checks[0], 'Remove the checked attribute. The optional checkbox must start unchecked.')
    }
  } else {
    requireFormat(!scripts.length, 'Use plain HTML and CSS only. Static previews never run scripts.')
    if (c.kind === 'motion')
      requireFormat(/@(?:-webkit-)?keyframes\b/i.test(css), 'Include a visible CSS animation with @keyframes.')
    else if (
      !c.artifact &&
      /\b(?:poster|flyer|invitation)\b/i.test(c.text) &&
      /\b(?:include only|verbatim|exact(?:ly)?|no (?:extra|other) copy)\b/i.test(c.text)
    )
      checkEventCopy(c.text, visible)
  }
  return body
}

// A small local model can get stuck duplicating several hundred characters
// (often one SVG group). Stop that generation before it exhausts the context.
export function looping(text: string) {
  if (text.length < 800) return false
  const buffer = text.slice(-8192)
  const end = buffer.length
  const pattern = buffer.slice(-90)
  let prior = buffer.lastIndexOf(pattern, end - 90 - 200)
  for (let count = 0; prior >= 0 && count < 10; count++) {
    const size = end - 90 - prior
    if (size * 4 > end) break
    const last = buffer.slice(-size)
    if (buffer.endsWith(last.repeat(4)) && /\S/.test(last)) return true
    prior = buffer.lastIndexOf(pattern, prior - 1)
  }
  return false
}

export async function generateWebFile(
  j: Job,
  stream: (request: ModelRequest) => AsyncIterable<string>,
  base: ModelRequest,
  progress: (length: number, retry: boolean) => void,
) {
  const usage: { input: number; output: number; duration: number }[] = []
  let params = base
  for (let attempt = 0; ; attempt++) {
    params.signal?.throwIfAborted()
    let raw = '',
      last = 0,
      checked = 0
    const started = Date.now()
    const input = params.system.length + params.messages.reduce((n, m) => n + m.content.length, 0)
    try {
      for await (const chunk of stream(params)) {
        params.signal?.throwIfAborted()
        raw += chunk
        if (raw.length > 900000) throw new AppError('The response was too long. Try a smaller request.')
        if (raw.length - checked >= 180 && params.config.provider === 'ollama') {
          checked = raw.length
          if (looping(raw))
            throw new FormatError('Keep it compact. Avoid repeating identical graphics or blocks of code.')
        }
        if (Date.now() - last > 900) {
          last = Date.now()
          progress(raw.length, attempt > 0)
        }
      }
      params.signal?.throwIfAborted()
      return { body: checkWebFile(j, raw), usage, title: undefined }
    } catch (error) {
      params.signal?.throwIfAborted()
      const limit = error instanceof ModelError && /output limit/.test(error.message)
      if (attempt || base.config.provider !== 'ollama' || (!(error instanceof FormatError) && !limit)) throw error
      const correction =
        error instanceof FormatError
          ? error.message
          : 'Your last file exceeded the output limit. Write a shorter, complete file.'
      params = {
        ...base,
        thinking: false,
        messages: base.messages.map((m, i) =>
          i === base.messages.length - 1
            ? { ...m, content: m.content + '\n\nRegenerate the whole file. ' + correction }
            : m,
        ),
      }
    } finally {
      usage.push({ input, output: raw.length, duration: Date.now() - started })
    }
  }
}
