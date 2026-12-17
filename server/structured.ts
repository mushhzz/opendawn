import { pricingPlan } from './structured/pricing.ts'
import { posterPlan } from './structured/posters.ts'
import { zoned } from './time.ts'
import type { ModelRequest } from '../shared/providers.ts'
import { sheet, sheetGuide } from './structured/sheets.ts'
import {
  slideCount,
  slidePlan,
  insertion,
  checkSlideFacts,
  fromClosedBrief,
  noteReference,
  figureReference,
  briefReference,
  isStandaloneLocalDeck,
} from './structured/slides.ts'
import { FormatError, readObject, supportsFileRepair, type GeneratedFile } from './structured/validate.ts'
import { InvalidModelJson, ModelError } from './providers/wire.ts'
import type { SourceItem } from '../shared/connectors.ts'
import { AppError, type Job, short } from './store.ts'
import { actionType } from './intent.ts'

const pagePlan = (job: Job) => posterPlan(job) ?? pricingPlan(job)
const string = { type: 'string' }
const array = (items: object, minimum = 0, maximum = 64) => ({
  type: 'array',
  items,
  minItems: minimum,
  maxItems: maximum,
})
const object = (properties: Record<string, object>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
})
const actionSchemas = {
  email: object({ subject: string, body: string }),
  file: object({ filename: string, content: string }),
  event: object({ title: string, location: string, description: string, minutes: { type: 'integer' } }),
  reminder: object({ title: string, notes: string }),
  tool: undefined,
}
export { slideCount }
export function structuredFormat(job: Job, change: boolean, previous?: string) {
  const kind = job.compose.kind
  if (job.mode === 'action') return actionSchemas[actionType(job.compose)!]
  if (change) return object({ summary: string, files: array(object({ path: string, content: string }), 0, 8) })
  if (job.mode !== 'artifact') return
  const plan = pagePlan(job)
  if (plan) return object(Object.fromEntries(plan.fields.map((name) => [name, string])))
  // Single-level rows and uniquely keyed slides avoid nested JSON truncation
  // and duplicate property loss in smaller local instruction models.
  if (kind === 'data' || kind === 'sheet')
    return object({ title: string, columns: array(string, 1, 48), rows: array(string, 0, 1999) })
  if (kind === 'slides') {
    const { fields } = slidePlan(job.compose.text, previous)
    return object(Object.fromEntries(fields.map((name) => [name, string])))
  }
}

export function structuredGuide(job: Job, previous?: string) {
  const guide =
    pagePlan(job)?.guide ??
    (job.compose.kind === 'slides'
      ? slidePlan(job.compose.text, previous, isStandaloneLocalDeck(job, previous)).guide
      : sheetGuide(job, previous))
  return (
    guide +
    (job.compose.kind === 'slides' && job.reference && !previous
      ? ' Convert the supplied file version into slides. It supersedes earlier drafts. Put every specifically requested fact in the visible slides, copying exact figures, units and dates from the file. Do not invent details.'
      : '') +
    ' Stay on the current topic. Use memories, previous messages and provided sources only when directly relevant. Do not reuse unrelated project names or data.'
  )
}

export function structuredFile(job: Job, raw: string, previous?: string): GeneratedFile {
  const data = readObject(raw)
  const plan = pagePlan(job)
  if (plan) return plan.read(data)
  if (job.compose.kind === 'slides') {
    const file = slidePlan(job.compose.text, previous).read(data)
    if (!previous && !job.compose.attachments?.length)
      checkSlideFacts(job.compose.text, file.body, isStandaloneLocalDeck(job, previous))
    return file
  }
  return sheet(data, job, previous)
}

type Generate = (request: ModelRequest) => AsyncIterable<string>

/** Retry a malformed local file once. Never replay network failures or subscriptions. */
export async function generateStructured(
  job: Job,
  stream: Generate,
  request: ModelRequest,
  previous?: string,
  source?: string,
) {
  const usage: { input: number; output: number; duration: number }[] = []
  const local = supportsFileRepair(request.config)
  // The local Qwen 3.5 runtime sometimes escapes subsequent keys inside a
  // note string with the extended schema. Keep JSON mode and validate all
  // required slide and note fields here, including on a bounded retry.
  const fields = Object.keys(request.jsonSchema?.properties ?? {})
  const noteDeck = job.compose.kind === 'slides' && fields.some((field) => /^note\d+$/.test(field))
  let base =
    noteDeck && request.config.provider === 'ollama' && /^qwen3\.5(?:[:\-]|$)/i.test(request.config.model)
      ? { ...request, jsonSchema: undefined }
      : request
  const focus =
    noteDeck && fields.length === 1 && previous && local
      ? noteReference(previous, fields[0], job.compose.text)
      : source && job.reference && !previous && job.compose.kind === 'slides'
        ? figureReference(source, job.compose.text)
        : undefined
  const reference =
    focus?.prompt ??
    (local && isStandaloneLocalDeck(job, previous) ? briefReference(job.compose.text, noteDeck) : undefined)
  if (reference) {
    base = {
      ...base,
      messages: base.messages.map((m, i) =>
        i === base.messages.length - 1 && m.role === 'user' ? { ...m, content: m.content + reference } : m,
      ),
    }
  }
  let current = base
  for (let attempt = 0; ; attempt++) {
    current.signal?.throwIfAborted()
    let raw = ''
    const started = Date.now()
    const input = current.system.length + current.messages.reduce((n, m) => n + m.content.length, 0)
    try {
      for await (const chunk of stream(current)) {
        current.signal?.throwIfAborted()
        raw += chunk
        if (raw.length > 900000) throw new AppError('The response was too long. Try a smaller request.')
      }
      current.signal?.throwIfAborted()
      const file = structuredFile(job, raw, previous)
      focus?.check(file)
      return { ...file, usage }
    } catch (error) {
      current.signal?.throwIfAborted()
      if (attempt === 1 && error instanceof FormatError && local && isStandaloneLocalDeck(job, previous)) {
        // Preserve JSON, provider and cancellation failures. Only a valid
        // draft can fall back to complete, checked source statements.
        const draft = readObject(raw)
        if (typeof draft.title === 'string' && Object.keys(draft).some((key) => /^slide\d+$/.test(key))) {
          const file = fromClosedBrief(job.compose.text)
          if (file) return { ...file, usage }
        }
      }
      const malformed =
        error instanceof FormatError ||
        error instanceof InvalidModelJson ||
        (request.config.provider === 'ollama' &&
          error instanceof ModelError &&
          /valid JSON|empty response/.test(error.message))
      if (!malformed || attempt > 0 || !local) throw error
      const correction =
        (job.compose.kind === 'slides' && insertion(job.compose.text, previous)
          ? 'Generate only the new slide again. '
          : noteDeck && fields.every((f) => /^note\d+$/.test(f))
            ? 'Generate only the requested notes again. '
            : 'Generate the entire file again. ') +
        (error instanceof FormatError ? error.message : 'Use only valid JSON.') +
        ' Use exactly these fields: ' +
        fields.join(', ') +
        '. No surrounding comments or code fences.'
      current = {
        ...base,
        thinking: false,
        messages: base.messages.map((m, i) =>
          i === base.messages.length - 1 ? { ...m, content: m.content + '\n' + correction } : m,
        ),
      }
    } finally {
      usage.push({ input, output: raw.length, duration: Date.now() - started })
    }
  }
}

/** Dates are formatted by the app. A generative model does not convert timestamps. */
export function agenda(items: SourceItem[], zone: string, now = Date.now()) {
  const plain = (text: string, n: number) => short(text, n).replace(/[\\\[\]_*`<>|~]/g, '\\$&')
  const rows = items.map((item, i) => ({ item, i })).filter(({ item }) => item.kind === 'event')
  const fmt = (value: string) =>
    new Date(value)
      .toLocaleTimeString('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' })
      .replace(/ /g, '\u00a0')
  const lines: string[] = []
  let prior = ''
  const dateOpts = { weekday: 'long', month: 'short', day: 'numeric' } as const
  for (const { item, i } of rows.sort(
    (a, b) => Date.parse(a.item.start || a.item.date) - Date.parse(b.item.start || b.item.date),
  )) {
    const start = item.start || item.date
    const allDay = item.allDay || !start.includes('T')
    const date = new Date(start).toLocaleDateString('en-US', { ...dateOpts, timeZone: allDay ? 'UTC' : zone })
    if (date !== prior) {
      lines.push((prior ? '\n' : '') + '**' + date + '**\n')
      prior = date
    }
    const when = allDay ? 'All day' : fmt(start) + (item.end ? ' – ' + fmt(item.end) : '')
    const past =
      item.end &&
      (allDay ? item.end.slice(0, 10) <= zoned(now, zone).toPlainDate().toString() : Date.parse(item.end) < now)
        ? ' · ended'
        : ''
    const place = item.location ? ' · ' + plain(item.location, 75) : ''
    lines.push(`- **${when}** · ${plain(item.title, 95)}${place}${past} [${i + 1}]`)
  }
  return lines.join('\n')
}
