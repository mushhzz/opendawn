import type { Compose, Message } from '../../shared/app.ts'
import { chatMemoryActive, type ChatMemory, type MemoryDecision } from '../../shared/memory.ts'
import { AppError, type Job, type Store } from '../store.ts'

type Preset = {
  topic: 'length' | 'layout' | 'spelling' | 'units' | 'clock'
  value: string
  match: RegExp
}

// Only these fixed strings can be reused. No personal facts or generated
// free text are interpolated into a prompt.
const presets: Record<string, Preset> = {
  short: {
    topic: 'length',
    value: 'Keep answers concise.',
    match: /^(?:short|concise|brief) (?:answers|replies|responses|explanations)$/,
  },
  detail: {
    topic: 'length',
    value: 'Give detailed answers.',
    match: /^(?:detailed|in-depth) (?:answers|replies|responses|explanations)$/,
  },
  bullets: {
    topic: 'layout',
    value: 'Use bullet points for lists.',
    match: /^(?:(?:answers|replies|responses) in )?(?:bullet points|bulleted lists)$/,
  },
  paragraphs: {
    topic: 'layout',
    value: 'Use short paragraphs.',
    match: /^(?:short paragraphs|(?:answers|replies|responses) in short paragraphs)$/,
  },
  au: {
    topic: 'spelling',
    value: 'Use Australian English.',
    match: /^australian (?:english|spelling|english spelling)$/,
  },
  gb: {
    topic: 'spelling',
    value: 'Use British English.',
    match: /^(?:british|uk) (?:english|spelling|english spelling)$/,
  },
  us: {
    topic: 'spelling',
    value: 'Use American English.',
    match: /^(?:american|us) (?:english|spelling|english spelling)$/,
  },
  metric: { topic: 'units', value: 'Use metric units.', match: /^(?:metric units|the metric system)$/ },
  imperial: { topic: 'units', value: 'Use imperial units.', match: /^imperial units$/ },
  hours24: { topic: 'clock', value: 'Use 24-hour time.', match: /^(?:the )?24[- ]hour (?:time|clock)$/ },
  hours12: { topic: 'clock', value: 'Use 12-hour time.', match: /^(?:the )?12[- ]hour (?:time|clock)$/ },
}

function matchPreference(text: string) {
  if (text.length > 80 || /[^\x20-\x7e]/.test(text)) return
  const words = /^i (?:like|prefer|use) (.+?)[.!]?$/.exec(text.toLowerCase())?.[1]
  if (words) return Object.keys(presets).find((key) => presets[key].match.test(words))
}

function relevant(preset: Preset, text: string) {
  if (preset.topic === 'units')
    return /\b(?:units?|distance|speed|height|length|weight|volume|temperature|weather|recipes?|miles?|meters?|metres?|kilometers?|kilometres?|inches|feet|pounds?|kilograms?|how (?:far|tall|wide|heavy|hot|cold|fast))\b/i.test(
      text,
    )
  if (preset.topic === 'clock')
    return /\b(?:time|times|clock|hours?|itinerary|timetable|schedules?|\d{1,2}\s*(?:am|pm)|\d{1,2}:\d{2})\b/i.test(
      text,
    )
  return true
}

function activeChannel(s: Store, id: string) {
  const channel = s.get('channels', id)
  if (!channel || channel.archived || (channel.kind !== 'channel' && channel.kind !== 'main')) return false
  if (!channel.parent) return true
  const parent = s.get('channels', channel.parent)
  return parent?.kind === 'group' && !parent.archived && !parent.parent
}

/** Only the first-party /messages text path opts in to this check.
 * Reject any future source, task, tool or attachment fields by default. */
export function plainChat(s: Store, c: Compose) {
  return (
    Object.entries(c).every(
      ([key, value]) =>
        value === undefined ||
        key === 'text' ||
        key === 'channel' ||
        key === 'idempotencyKey' ||
        (key === 'intent' && value === 'chat') ||
        (key === 'attachments' && Array.isArray(value) && !value.length),
    ) && activeChannel(s, c.channel)
  )
}

type Entry = ChatMemory & { topic: Preset['topic']; preset: string }

function entries(s: Store, channel?: string) {
  const rows = s.db
    .prepare(
      `
    SELECT c.preset,c.topic,c.channel,c.approved,m.value
    FROM chat_memory c JOIN items m ON m.kind='messages' AND m.id=c.source
    WHERE (? IS NULL OR c.channel=?) ORDER BY c.approved, m.rowid DESC
  `,
    )
    .all(channel ?? null, channel ?? null)
  const result: Entry[] = []
  for (const row of rows) {
    const source = JSON.parse(String(row.value)) as Message
    const preset = matchPreference(source.text)
    if (
      !preset ||
      preset !== row.preset ||
      presets[preset].topic !== row.topic ||
      source.channel !== row.channel ||
      !activeChannel(s, source.channel) ||
      source.role !== 'user' ||
      !source.memoryControl ||
      source.status !== 'done' ||
      source.internal ||
      source.task ||
      source.voice ||
      source.quote ||
      source.edited ||
      source.attachments?.length ||
      source.goal ||
      source.command ||
      source.routine
    )
      continue
    result.push({
      source: source.id,
      at: source.createdAt,
      channel: source.channel,
      quote: source.text,
      topic: presets[preset].topic,
      preference: presets[preset].value,
      preset,
      approved: !!row.approved,
    })
  }
  return result
}

export function listChatMemory(s: Store, channel?: string): ChatMemory[] {
  const all = entries(s, channel)
  return all.map(({ topic, preset: _preset, ...entry }) => {
    const old =
      !entry.approved && all.find((row) => row.approved && row.channel === entry.channel && row.topic === topic)
    return old ? { ...entry, replaces: { source: old.source, preference: old.preference } } : entry
  })
}

/** Consume an exact preference statement locally. Keeping both sides out of
 * ordinary history prevents an unreviewed suggestion leaking through recall. */
export function suggestChatMemory(s: Store, input: Message) {
  if (!chatMemoryActive(s.settings)) return
  const preset = matchPreference(input.text)
  if (!preset) return
  const { topic } = presets[preset]
  const { channel } = input
  const same = entries(s, channel).find((entry) => entry.preset === preset)
  s.patch('messages', input.id, { memoryControl: true })
  if (same?.approved) {
    s.db.prepare('DELETE FROM chat_memory WHERE channel=? AND topic=? AND approved=0').run(channel, topic)
    return 'You’ve already approved that preference for this channel. You can remove it in Settings → Memory.'
  }
  if (!same)
    s.db
      .prepare(
        `
    INSERT INTO chat_memory(source,channel,topic,preset) VALUES(?,?,?,?)
    ON CONFLICT(channel,topic,approved) DO UPDATE SET source=excluded.source, preset=excluded.preset
  `,
      )
      .run(input.id, channel, topic, preset)
  return 'I’ve suggested a preference for this channel. Review it in Settings → Memory before I use it.'
}

export function decideChatMemory(s: Store, input: MemoryDecision) {
  return s.atomic(() => {
    const current = listChatMemory(s).find((entry) => entry.source === input.source)
    if (!current || current.approved !== (input.action === 'forget'))
      throw new AppError('This preference changed. Reopen Memory to review it.', 409)
    if (input.action === 'approve') {
      if (!chatMemoryActive(s.settings) || current.replaces?.source !== input.replaces)
        throw new AppError('Your preferences changed. Review this suggestion again.', 409)
      if (input.replaces) s.db.prepare('DELETE FROM chat_memory WHERE source=?').run(input.replaces)
      s.db.prepare('UPDATE chat_memory SET approved=1 WHERE source=?').run(input.source)
    } else {
      s.db.prepare('DELETE FROM chat_memory WHERE source=?').run(input.source)
    }
    s.touch()
  })
}

export function chatMemorySources(s: Store, c: Compose) {
  if (!chatMemoryActive(s.settings) || !plainChat(s, c)) return
  const sources = entries(s, c.channel)
    .filter((entry) => entry.approved && relevant(presets[entry.preset], c.text))
    .map((entry) => entry.source)
  return sources.length ? sources : undefined
}

export function chatMemoryPrompt(s: Store, j: Job) {
  if (
    !j.chatMemory?.length ||
    j.mode !== 'answer' ||
    j.phone ||
    j.goalThread ||
    j.task ||
    j.scheduled ||
    j.scheduledBy ||
    j.routine ||
    j.threadOnly ||
    j.research ||
    j.reference ||
    j.extraContext ||
    j.handoffGuard ||
    j.approvedUrl ||
    !j.input ||
    !plainChat(s, j.compose)
  )
    return ''
  const prefs = s.settings
  if (!chatMemoryActive(prefs) || j.model.provider !== 'ollama' || j.model.model !== prefs.model.model) return ''
  const input = s.get('messages', j.input)
  if (
    !input ||
    input.role !== 'user' ||
    input.text !== j.compose.text ||
    input.channel !== j.compose.channel ||
    input.internal ||
    input.memoryControl ||
    input.task ||
    input.edited ||
    input.voice ||
    input.quote ||
    input.attachments?.length
  )
    return ''
  const approved = entries(s, j.compose.channel)
    .filter(
      (entry) =>
        entry.approved && j.chatMemory!.includes(entry.source) && relevant(presets[entry.preset], j.compose.text),
    )
    .map((entry) => entry.preference)
  return approved.length
    ? 'Reviewed preferences for this channel, unless the current request says otherwise:\n' + approved.join('\n')
    : ''
}
