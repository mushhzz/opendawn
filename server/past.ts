import { createHash } from 'node:crypto'
import { z } from 'zod'
import {
  maxConversations,
  maxPastBytes,
  origins,
  type PastConversation,
  type PastListing,
  type PastMatch,
} from '../shared/past.ts'
import { AppError, short, type Job, type Store } from './store.ts'

export const importSchema = z
  .array(
    z.object({
      origin: z.enum(origins),
      title: z.string().trim().min(1).max(180),
      at: z.number().int().nonnegative().max(8640000000000000),
      messages: z
        .array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().trim().min(1).max(300000) }))
        .min(1)
        .max(10000),
    }),
  )
  .min(1)
  .max(100)

export function importPast(s: Store, input: unknown) {
  const conversations = importSchema.parse(input)
  return s.atomic(() => {
    const write = s.db.prepare(
      'INSERT OR IGNORE INTO past_chats(id,origin,title,at,count,data) VALUES(?,?,?,?,?,?)',
    )
    const index = s.db.prepare('INSERT INTO past_search(rowid,title,content) VALUES(?,?,?)')
    let added = 0
    for (const chat of conversations) {
      const data = JSON.stringify(chat.messages)
      if (Buffer.byteLength(data) > maxPastBytes) throw new AppError('One conversation exceeds the 2 MB limit.')
      const id = createHash('sha256')
        .update(chat.origin + '\n' + data)
        .digest('hex')
      const result = write.run(id, chat.origin, chat.title, chat.at, chat.messages.length, data)
      if (!result.changes) continue
      index.run(result.lastInsertRowid, chat.title, chat.messages.map((m) => m.text).join('\n\n'))
      added++
    }
    const count = Number(s.db.prepare('SELECT COUNT(*) AS total FROM past_chats').get()?.total)
    if (count > maxConversations) throw new AppError('You can keep up to 5,000 past conversations here.')
    if (added) s.touch()
    return { added, duplicates: conversations.length - added, count }
  })
}
export function pastCount(s: Store) {
  return Number(s.db.prepare('SELECT count(*) AS n FROM past_chats').get()?.n || 0)
}
const fields = 'c.id, c.title, c.origin, c.at, c.count'
export function searchPast(s: Store, text: string, limit = 50, offset = 0): PastListing[] {
  const words = text.match(/[\p{L}\p{N}]+/gu)?.slice(0, 12)
  if (!words?.length) {
    if (text.trim()) return []
    return s.db
      .prepare(
        `SELECT ${fields},substr(json_extract(c.data,'$[0].text'),1,130) AS excerpt
      FROM past_chats c ORDER BY c.at DESC,c.rowid DESC LIMIT ? OFFSET ?`,
      )
      .all(limit, offset) as unknown as PastListing[]
  }
  const expression = words.map((word) => '"' + word.slice(0, 70) + '"*').join(' AND ')
  const rows = s.db
    .prepare(
      `SELECT ${fields},snippet(past_search,1,'','','…',32) AS excerpt FROM past_search
    JOIN past_chats c ON c.rowid=past_search.rowid WHERE past_search MATCH ?
    ORDER BY bm25(past_search,3,1), c.at DESC LIMIT ? OFFSET ?`,
    )
    .all(expression, limit, offset)
  return rows.map((row) => ({ ...row, excerpt: short(String(row.excerpt), 680) })) as unknown as PastListing[]
}

export function getPast(s: Store, id: string): PastConversation {
  const row = s.db.prepare('SELECT title, origin, at, data FROM past_chats WHERE id=?').get(id)
  if (!row) throw new AppError('This past chat is no longer available.', 404)
  return {
    title: String(row.title),
    origin: row.origin as PastConversation['origin'],
    at: Number(row.at),
    messages: JSON.parse(String(row.data)),
  }
}

export function removePast(s: Store, id: string) {
  s.atomic(() => {
    const row = s.db.prepare('SELECT n AS rowid FROM past_chats WHERE id=?').get(id)
    if (!row) throw new AppError('This chat has already been removed.', 404)
    if (
      s
        .liveJobs()
        .some((j) => j.compose.past === id || s.get('messages', j.output)?.past?.some((r) => r.id === id))
    )
      throw new AppError('Stop the reply using this chat before removing it.', 409)
    s.db.prepare('DELETE FROM past_search WHERE rowid=?').run(row.rowid)
    s.db.prepare('DELETE FROM past_chats WHERE id=?').run(id)
    for (const m of s.all('messages'))
      if (m.past?.some((r) => r.id === id)) s.patch('messages', m.id, { past: m.past.filter((r) => r.id !== id) })
    if (!pastCount(s)) s.meta('preferences', { ...s.settings, referencePast: false })
    s.touch()
  })
}

const skipWords = new Set(
  'about above across again assistant before chat chats claude context conversation conversations could details discuss discussed earlier export find from have history import imported know last local look memory please previously remember said search share show something summarize tell that this think those used what were when where which with would your'.split(
    ' ',
  ),
)
export function matchPast(s: Store, j: Job): PastMatch[] {
  const c = j.compose
  if (j.routine || j.scheduled || s.need('channels', c.channel).kind === 'session') return []
  if (c.past) {
    const { title, origin, messages } = getPast(s, c.past)
    const text = messages
      .slice(-80)
      .map((m) => (m.role === 'user' ? 'User' : 'Assistant') + ': ' + m.text)
      .join('\n\n')
    return [
      {
        id: c.past,
        title,
        origin,
        excerpt:
          (text.length > 15000 || messages.length > 80 ? '[Only the end of this chat is available.]\n' : '') +
          text.slice(-15000),
      },
    ]
  }
  if (
    !s.settings.referencePast ||
    !s.settings.history ||
    !['ollama', 'openai'].includes(j.model.provider) ||
    j.mode !== 'answer' ||
    j.task ||
    c.attachments?.length ||
    c.sourceId ||
    c.quote ||
    j.reference ||
    !pastCount(s)
  )
    return []
  if (/\b(?:never|without|do not|don['’]t|avoid|ignore)\b/i.test(c.text)) return []
  const words = [
    ...new Set((c.text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || []).filter((t) => !skipWords.has(t))),
  ].slice(0, 4)
  if (!words.length || (words.length === 1 && words[0].length < 6)) return []
  const matches = searchPast(s, words.join(' '), 2)
  return matches.map(({ id, title, origin, excerpt }) => ({ id, title, origin, excerpt }))
}
