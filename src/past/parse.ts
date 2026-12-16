import {
  maxConversations,
  maxPastBytes,
  type PastConversation,
  type PastLine,
  type ImportReview,
} from '../../shared/past.ts'

type Shape = Record<string, unknown>
function object(value: unknown): Shape {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Shape) : {}
}
const list = (value: unknown) => (Array.isArray(value) ? value : [])
const string = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
function date(value: unknown) {
  const n = typeof value === 'number' ? value * (value < 1e11 ? 1000 : 1) : Date.parse(string(value))
  return Number.isFinite(n) && n > 0 && n < 8640000000000000 ? Math.floor(n) : 0
}
function line(role: unknown, text: unknown): PastLine[] {
  const body = string(text).replaceAll('\0', '')
  if (!body) return []
  if (role === 'user' || role === 'human') return [{ role: 'user', text: body }]
  if (role === 'assistant') return [{ role, text: body }]
  return []
}

function claude(c: Shape): PastConversation {
  const messages = list(c.chat_messages).flatMap((item) => {
    const msg = object(item)
    const blocks = list(msg.content).flatMap((piece) => {
      const block = object(piece)
      return block.type === 'text' ? [string(block.text)] : []
    })
    return line(msg.sender, list(msg.content).length ? blocks.filter(Boolean).join('\n') : msg.text)
  })
  return { title: string(c.name), at: date(c.updated_at || c.created_at), origin: 'Claude', messages }
}

function chatgpt(c: Shape): PastConversation {
  const mapping = object(c.mapping)
  const nodes: Shape[] = []
  const seen = new Set<string>()
  let key = string(c.current_node)
  while (key && Object.hasOwn(mapping, key) && !seen.has(key)) {
    seen.add(key)
    const node = object(mapping[key])
    nodes.push(node)
    key = string(node.parent)
  }
  const messages = nodes.reverse().flatMap((node) => {
    const msg = object(node.message)
    const content = object(msg.content)
    const meta = object(msg.metadata)
    if (meta.is_visually_hidden_from_conversation || (msg.recipient && msg.recipient !== 'all')) return []
    if (content.content_type !== 'text' && content.content_type !== 'multimodal_text') return []
    const text = list(content.parts).map(string).filter(Boolean).join('\n')
    return line(object(msg.author).role, text)
  })
  return { title: string(c.title), at: date(c.update_time || c.create_time), origin: 'ChatGPT', messages }
}

function opendawnLocal(data: Shape) {
  const threads = new Map<string, PastConversation>()
  for (const value of list(data.channels)) {
    const c = object(value)
    if (c.kind !== 'main' && c.kind !== 'channel') continue
    threads.set(string(c.id), {
      origin: 'OpenDawn',
      at: date(c.createdAt),
      title: string(c.title),
      messages: [],
    })
  }
  for (const value of list(data.messages)) {
    const m = object(value),
      thread = threads.get(string(m.channel))
    if (
      !thread ||
      m.command ||
      m.internal ||
      m.suggestion ||
      m.introduction ||
      m.onboarding ||
      m.memoryControl ||
      m.status !== 'done'
    )
      continue
    thread.messages.push(...line(m.role, m.text))
    thread.at = Math.max(thread.at, date(m.createdAt))
  }
  return [...threads.values()]
}

/** Parse only visible conversation text. The original file stays inside a
 * browser worker and no non-text artifacts, system entries or tools are copied. */
export function parsePast(value: unknown): ImportReview {
  const obj = object(value)
  const raw = Array.isArray(value) ? value : Array.isArray(obj.conversations) ? list(obj.conversations) : [obj]
  const result: ImportReview = { conversations: [], skipped: 0 }
  const bytes = new TextEncoder()
  function consider(c: PastConversation) {
    c.title = (c.title || c.messages[0]?.text || 'Untitled conversation').replace(/\s+/g, ' ').slice(0, 180)
    if (
      !c.messages.length ||
      c.messages.length > 10000 ||
      result.conversations.length >= maxConversations ||
      c.messages.some((m) => m.text.length > 300000) ||
      bytes.encode(JSON.stringify(c)).byteLength > maxPastBytes
    ) {
      result.skipped++
    } else result.conversations.push(c)
  }
  for (const entry of raw) {
    const c = object(entry)
    if (Array.isArray(c.chat_messages)) consider(claude(c))
    else if (c.mapping) consider(chatgpt(c))
    else if (Array.isArray(c.messages) && Array.isArray(c.channels)) opendawnLocal(c).forEach(consider)
    else result.skipped++
  }
  if (!result.conversations.length)
    throw Error(
      'No supported chats found. Choose conversation JSON with text messages. Each chat must fit in 2 MB.',
    )
  return result
}
