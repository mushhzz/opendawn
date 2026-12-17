import { z } from 'zod'
import { artifactKinds } from '../shared/app.ts'
import { acceptsEffort, reasoningEfforts } from '../shared/providers.ts'
import { validModelName } from './providers/wire.ts'
export const id = z.string().trim().min(1).max(110)
export const title = z.string().trim().min(1).max(160)
export const prompt = z.string().trim().min(1).max(20000)
const instructions = z.string().trim().max(5000)
const hhmm = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
export const zone = z
  .string()
  .max(100)
  .refine((zone) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: zone })
      return true
    } catch {
      return false
    }
  }, 'Choose a valid time zone.')
export const modelConfig = z
  .object({
    provider: z.enum(['ollama', 'openai', 'codex', 'claude']),
    model: z.string().max(200),
    reasoningEffort: z.enum(reasoningEfforts).optional(),
    ollamaThinking: z.union([z.boolean(), z.string().regex(/^[a-z][a-z0-9_+-]{0,31}$/i)]).optional(),
  })
  .refine((m) => !m.model || validModelName(m.model, m.provider), 'Choose a valid model name.')
  .refine(
    (m) => !m.reasoningEffort || acceptsEffort(m.provider, m.reasoningEffort),
    'Choose a supported reasoning effort.',
  )
  .refine(
    (m) => m.ollamaThinking === undefined || m.provider === 'ollama',
    'Only Ollama models support this thinking option.',
  )

export const settings = z
  .object({
    name: title.max(60),
    theme: z.enum(['system', 'light', 'dark']),
    timezone: zone,
    width: z.enum(['narrow', 'medium', 'wide']),
    motion: z.enum(['system', 'reduced']),
    model: modelConfig,
    parallelLocal: z.boolean(),
    effort: z.enum(['auto', 'quick', 'thorough']),
    background: z.boolean(),
    quietStart: hhmm,
    quietEnd: hhmm,
    prepare: z.boolean(),
    quietFollowUp: z.boolean(),
    sentMailBriefs: z.boolean(),
    notifications: z.boolean(),
    sounds: z.boolean(),
    history: z.boolean(),
    referencePast: z.boolean(),
    memory: z.boolean(),
    generateMemory: z.boolean(),
    voice: z.string().max(200),
    instructions,
  })
  .partial()
export const channel = z.object({
  title,
  kind: z.enum(['group', 'channel', 'session']),
  parent: id.nullable().optional(),
  icon: z
    .enum(['hash', 'work', 'home', 'mail', 'travel', 'code', 'projects', 'ideas', 'book', 'music', 'star', 'leaf'])
    .optional(),
  color: z
    .enum(['orange', 'pink', 'green', 'blue', 'purple', 'yellow', 'gray', 'teal', 'rose', 'peach'])
    .optional(),
  instructions: instructions.optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
})
export const message = z
  .object({
    channel: id,
    past: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    text: z.string().trim().max(20000).default(''),
    typed: z.literal(true).optional(),
    quote: id.optional(),
    attachments: z.array(id).max(8).optional(),
    task: id.optional(),
    artifact: id.optional(),
    kind: z.enum(artifactKinds).optional(),
    skill: id.optional(),
    browser: z.boolean().optional(),
    browserSession: id.optional(),
    research: z.uuid().optional(),
    researchModel: settings.shape.model,
    goalModel: settings.shape.model,
    researchOutput: z.enum(['document', 'slides', 'chat']).optional(),
    handoff: z
      .object({ message: z.uuid(), guard: z.string().min(24).max(256) })
      .strict()
      .optional(),
    sourceId: z.string().max(16384).optional(),
    idempotencyKey: z.string().uuid().optional(),
    intent: z.enum(['chat', 'task', 'goal', 'brief', 'email', 'event', 'file', 'browser']).optional(),
  })
  .refine((c) => c.text || c.attachments?.length, 'Type a message or attach a file.')
export const task = z.object({
  channel: id,
  prompt,
  title: title.optional(),
  later: z.boolean().optional(),
  priority: z.boolean().optional(),
  attachments: z.array(id).max(8).optional(),
  sourceId: z.string().max(16384).optional(),
})
export const updateTask = z
  .object({
    title,
    priority: z.boolean(),
    status: z.enum(['later', 'done', 'archived', 'review', 'suggested']),
    channel: id,
  })
  .partial()
const scheduleDays = z
  .array(z.number().int().min(0).max(6))
  .min(1)
  .max(7)
  .transform((d) => [...new Set(d)])
export const schedule = z.discriminatedUnion('type', [
  z.object({ type: z.literal('once'), at: z.number().int().positive().max(8640000000000000) }),
  z.object({
    type: z.literal('weekly'),
    days: scheduleDays,
    time: hhmm,
  }),
  z.object({
    type: z.literal('monthly'),
    day: z.union([z.number().int().min(1).max(31), z.literal('last')]),
    time: hhmm,
  }),
  z.object({ type: z.literal('fortnightly'), date: z.iso.date(), time: hhmm }),
  z
    .strictObject({
      type: z.literal('interval'),
      minutes: z.number().int().min(1).max(10080),
      days: scheduleDays.optional(),
      window: z
        .strictObject({ start: hhmm, end: hhmm })
        .refine((v) => v.start !== v.end)
        .optional(),
    })
    .refine((v) => !(v.window || v.days) || v.minutes <= 1440),
  z.object({
    type: z.literal('checkin'),
    times: z
      .array(hhmm)
      .min(1)
      .max(12)
      .transform((t) => [...new Set(t)].sort()),
  }),
])
export const routine = z.object({ channel: id, title, prompt, kind: z.enum(['routine', 'reminder']), schedule })
export const routineEdit = routine
  .omit({ kind: true })
  .extend({ enabled: z.boolean(), restore: z.boolean() })
  .partial()
export const note = z.object({
  title,
  kind: z.enum(['rule', 'skill', 'memory']),
  enforce: z.boolean().optional(),
  body: z.string().trim().min(1).max(6000),
  enabled: z.boolean().default(true),
})
export const google = z.object({
  services: z
    .array(z.enum(['calendar', 'drive', 'gmail']))
    .min(1)
    .max(3),
  sendMail: z.boolean().optional(),
  createEvents: z.boolean().optional(),
  modifyInbox: z.boolean().optional(),
})
export const mcp = z
  .object({
    name: title,
    url: z.string().max(2048),
    token: z.string().max(8192).optional(),
    trustedOrigin: z.string().max(2048).optional(),
  })
  .strict()
export const source = z.object({
  query: z.string().trim().max(180).default(''),
  connectorId: id.optional(),
  kind: z.enum(['file', 'event', 'mail', 'reminder', 'tool', 'issue', 'chat', 'page', 'record']).optional(),
})
export const fileEdit = z.object({
  version: z.number().int().positive(),
  body: z.string().trim().min(1).max(900000),
})
export const revision = z.number().int().nonnegative()
