import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Message } from '../../shared/app.ts'
import {
  chatMemoryActive,
  workAttentionLevels,
  workKinds,
  workLinkLimit,
  type WorkFact,
  type WorkMemory,
  type WorkMemoryState,
} from '../../shared/memory.ts'
import { AppError, type Store } from '../store.ts'
import { activeChannel, directMessage } from './scope.ts'
import { workAccess } from './work-access.ts'

const field = (size: number) =>
  z
    .string()
    .trim()
    .max(size)
    .regex(/^[^\p{Cc}\p{Cf}]*$/u, 'Use a single line of plain text.')
const name = field(100)
  .min(2)
  .regex(/[\p{L}\p{N}]/u, 'Include a name or subject.')
export const workFact = z.strictObject({
  kind: z.enum(workKinds),
  name,
  detail: field(500),
  aliases: z.array(name).max(8),
  links: z.array(z.uuid()).max(workLinkLimit),
  attention: z.enum(workAttentionLevels),
})
const version = z.string().length(64)
const id = z.uuid()
export const workChange = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('trust'),
    version,
    target: z.string().regex(/^[0-9a-f]{64}$/),
    value: z.boolean(),
  }),
  z.strictObject({
    action: z.literal('access'),
    version,
    option: z.enum(['recall', 'suggest', 'briefs']),
    value: z.boolean(),
  }),
  z.strictObject({ action: z.literal('add'), version, channel: z.string().min(1).max(110), fact: workFact }),
  z.strictObject({ action: z.literal('edit'), version, id, fact: workFact }),
  z.strictObject({ action: z.literal('enable'), version, id, enabled: z.boolean() }),
  z.strictObject({ action: z.literal('approve'), version, id, fact: workFact.optional() }),
  z.strictObject({ action: z.literal('dismiss'), version, id }),
  z.strictObject({ action: z.literal('forget'), version, id }),
])

export function listWorkMemory(s: Store, channel?: string): WorkMemory[] {
  const rows = s.db
    .prepare(
      `
    SELECT w.*, m.value AS message, a.value AS instruction FROM work_memory w
    LEFT JOIN items m ON m.kind='messages' AND m.id=w.source
    LEFT JOIN items a ON a.kind='messages' AND a.id=w.attention_source
    WHERE (? IS NULL OR w.channel=?) ORDER BY w.approved, w.updated_at DESC, w.rowid DESC
  `,
    )
    .all(channel ?? null, channel ?? null)
  const items = new Map<string, WorkMemory>()
  const channels = new Map<string, boolean>()
  for (const row of rows) {
    const channel = String(row.channel)
    if (!channels.has(channel)) channels.set(channel, activeChannel(s, channel))
    if (!channels.get(channel)) continue
    const message = row.message ? (JSON.parse(String(row.message)) as Message) : undefined
    if (row.source && (!message || !message.memoryControl || !directMessage(message, channel))) continue
    const instruction = row.instruction ? (JSON.parse(String(row.instruction)) as Message) : undefined
    if (row.attention_source && (!instruction?.memoryControl || !directMessage(instruction, channel))) continue
    const fact = JSON.parse(String(row.fact)) as Omit<WorkFact, 'links'>
    items.set(String(row.id), {
      ...fact,
      links: [],
      id: String(row.id),
      channel,
      approved: !!row.approved,
      enabled: !!row.enabled,
      origin: row.origin as WorkMemory['origin'],
      ...(message && { source: { id: message.id, quote: message.text, at: message.createdAt } }),
      ...(instruction && {
        attentionSource: { id: instruction.id, quote: instruction.text, at: instruction.createdAt },
      }),
      updatedAt: Number(row.updated_at),
    })
  }
  if (items.size) {
    const links = s.db
      .prepare(
        `
      SELECT owner,target FROM work_links l JOIN work_memory w ON l.owner=w.id
      WHERE (? IS NULL OR w.channel=?) ORDER BY l.rowid
    `,
      )
      .all(channel ?? null, channel ?? null)
    for (const { owner, target } of links) {
      const a = items.get(String(owner)),
        b = items.get(String(target))
      if (!a || !b?.approved || a.channel !== b.channel) continue
      a.links.push(b.id)
      // Proposed relationships become visible at the other end only after review.
      if (a.approved) b.links.push(a.id)
    }
  }
  return [...items.values()]
}

export function workMemoryState(s: Store): WorkMemoryState {
  const {
    prefs,
    local,
    options: { token, ...options },
  } = workAccess(s)
  const items = listWorkMemory(s)
  // A review covers exactly the facts and links on screen. An unrelated chat
  // or a reaction should not invalidate an edit.
  const version = createHash('sha256')
    .update(JSON.stringify([prefs.model.provider, prefs.model.model, local, token, items]))
    .digest('hex')
  return { options, items, version, ...(local && { local }) }
}

export function availableFacts(s: Store, channel: string) {
  const { available, options, prefs } = workAccess(s)
  if (!available) return []
  const generated = options.suggest && chatMemoryActive(prefs)
  return listWorkMemory(s, channel).filter(
    (i) => i.approved && i.enabled && (i.origin !== 'suggestion' || generated),
  )
}

function normalizedName(value: string) {
  return value.normalize('NFKC').trim().toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ')
}
export const sameName = (a: string, b: string) => normalizedName(a) === normalizedName(b)

function stale(): never {
  throw new AppError('Work memory changed. Reopen the entry and check it again.', 409)
}

export function saveWorkFact(
  s: Store,
  input: {
    channel: string
    fact: WorkFact
    origin: WorkMemory['origin']
    source?: string
    approved: boolean
    existing?: WorkMemory
    attentionSource?: string
  },
) {
  const { channel, source, origin, approved, existing } = input
  if (!activeChannel(s, channel) || !s.settings.memory) stale()
  if (origin !== 'settings') {
    const message = source && s.get('messages', source)
    if (!message || !message.memoryControl || !directMessage(message, channel)) stale()
  }
  const { links, ...fact } = workFact.parse(input.fact)
  const attentionSource =
    input.attentionSource ?? (existing?.attention === fact.attention ? existing.attentionSource?.id : undefined)
  if (attentionSource) {
    const message = s.get('messages', attentionSource)
    if (!message?.memoryControl || !directMessage(message, channel)) stale()
  }
  const id = existing?.id || randomUUID()
  const items = listWorkMemory(s, channel)
  if (links.some((link) => link === id || !items.some((i) => i.id === link && i.approved))) stale()
  if (new Set(links).size !== links.length) throw new AppError('Choose each link once.')
  if (
    approved &&
    items.some((i) => links.includes(i.id) && !i.links.includes(id) && i.links.length >= workLinkLimit)
  )
    throw new AppError('An entry already has twelve links. Remove a link before adding another.')
  const names = [fact.name, ...fact.aliases]
  if (names.some((n, i) => names.slice(0, i).some((other) => sameName(n, other))))
    throw new AppError('Choose different names for the subject and its other names.')
  if (
    items.some(
      (i) => i.id !== id && i.kind === fact.kind && i.approved === approved && sameName(i.name, fact.name),
    )
  )
    throw new AppError(
      'This name is already used for that kind of memory in this channel. Edit the existing entry.',
      409,
    )
  const updatedAt = Math.max(Date.now(), (existing?.updatedAt || 0) + 1)
  s.db
    .prepare(
      `
    INSERT INTO work_memory(id,channel,source,attention_source,origin,approved,enabled,updated_at,fact) VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET source=excluded.source,origin=excluded.origin,
      attention_source=excluded.attention_source,approved=excluded.approved,updated_at=excluded.updated_at,fact=excluded.fact
  `,
    )
    .run(
      id,
      channel,
      source ?? null,
      attentionSource ?? null,
      origin,
      Number(approved),
      Number(existing?.enabled ?? true),
      updatedAt,
      JSON.stringify(fact),
    )
  // Leave pending suggestions pointing to this entry until they are reviewed.
  s.db
    .prepare(
      `
    DELETE FROM work_links WHERE owner=? OR
      (target=? AND owner IN (SELECT id FROM work_memory WHERE approved=1))
  `,
    )
    .run(id, id)
  const insert = s.db.prepare('INSERT INTO work_links VALUES(?,?)')
  for (const target of links) insert.run(id, target)
  s.touch()
  return id
}

export function changeWorkMemory(s: Store, raw: unknown) {
  const change = workChange.parse(raw)
  // Drop a stale endpoint grant before a rejected optimistic edit can roll it back.
  const state = workMemoryState(s)
  if (change.version !== state.version) stale()
  return s.atomic(() => {
    const prefs = s.settings
    const local = state.local
    if (change.action === 'trust') {
      if (
        !local ||
        local.fingerprint !== change.target ||
        local.trusted === change.value ||
        !prefs.history ||
        !prefs.memory
      )
        stale()
      if (change.value)
        s.meta('workMemoryLocal', { target: local.fingerprint, token: randomUUID(), recall: false, briefs: false })
      else {
        s.db.exec("DELETE FROM app_meta WHERE key='workMemoryLocal'")
        s.touch()
      }
    } else if (change.action === 'access') {
      const { option, value } = change
      if (value && (!workAccess(s).available || (option === 'suggest' && !chatMemoryActive(prefs))))
        throw new AppError('Check chat history, memory generation and the selected local model first.', 409)
      if (prefs.model.provider === 'openai') {
        if (!local?.trusted || option === 'suggest') stale()
        const { recall, briefs } = state.options
        s.meta('workMemoryLocal', {
          target: local.fingerprint,
          recall,
          briefs,
          [option]: value,
          token: randomUUID(),
        })
      } else {
        if (!value && option === 'suggest')
          s.db.exec('DELETE FROM work_capture; DELETE FROM work_memory WHERE approved=0;')
        s.meta('workMemoryOptions', { ...state.options, [option]: value, token: randomUUID() })
      }
    } else if (change.action === 'add') {
      saveWorkFact(s, { ...change, origin: 'settings', approved: true })
    } else {
      const item = state.items.find((i) => i.id === change.id)
      if (!item || item.approved !== (change.action !== 'dismiss' && change.action !== 'approve')) stale()
      if (change.action === 'forget' || change.action === 'dismiss') {
        s.db.prepare('DELETE FROM work_memory WHERE id=?').run(item.id)
        s.touch()
      } else if (change.action === 'enable') {
        if (change.enabled && !s.settings.memory) stale()
        s.db
          .prepare('UPDATE work_memory SET enabled=?, updated_at=? WHERE id=?')
          .run(Number(change.enabled), Math.max(Date.now(), item.updatedAt + 1), item.id)
        s.touch()
      } else {
        if (change.action === 'approve' && (!state.options.suggest || !chatMemoryActive(s.settings))) stale()
        const { kind, name, detail, aliases, links, attention } = item
        saveWorkFact(s, {
          channel: item.channel,
          origin: item.origin,
          source: item.source?.id,
          existing: item,
          approved: true,
          fact: change.fact || { kind, name, detail, aliases, links, attention },
        })
      }
    }
    return workMemoryState(s)
  })
}
