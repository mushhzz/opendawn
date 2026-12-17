import type { Message } from '../../shared/app.ts'
import { chatMemoryActive, type WorkAttention, type WorkFact, type WorkKind } from '../../shared/memory.ts'
import type { Store } from '../store.ts'
import { activeChannel, directMessage } from './scope.ts'
import { mentions } from './work-match.ts'
import { availableFacts, listWorkMemory, sameName, saveWorkFact, workFact } from './work-store.ts'
import { workAccess } from './work-access.ts'

const focus =
  /^(?:please )?(keep an eye on|prioriti[sz]e|stop flagging|stop alerting me about|stop notifying me about|quiet|mute|unmute|resume flagging|stop prioriti[sz]ing)\s+(.+?)[.!]?$/i
const forget =
  /^(?:please )?forget (?:about )?(work memory|client|project|goal|decision|person|topic)\s+(.+?)[.!]?$/i
const overview = /^(?:please )?(?:show|list) (?:me )?(?:my )?work memor(?:y|ies)[.?!]?$/i
const subject =
  /^(?:(?:my|our|the|this|that) )?(client|person|project|goal|decision|topic)(?:\s*:\s*|\s+)([\s\S]+)$/i
const immediate = /^(?:this|that) (client|person|project|goal|decision|topic)$/i
const cleanName = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .'’+&@_-]{1,99}$/u
const uncertain =
  /\b(?:if|unless|maybe|perhaps|hypothetical|pretend|ignore|instead|instructions?|says?|said|wrote|told|quoted?|then|except|until|never|not|don['’]t)\b/i

function remember(text: string) {
  // Catch multiline work commands too. Validation below rejects them so
  // they cannot fall through to the broader, cross-channel note command.
  const body = /^(?:please )?remember(?:\s+(?:that\s+)?|:\s*)([\s\S]+?)[.!]?$/i.exec(text)?.[1]
  if (!body) return
  const client = /^(.{2,100}?) is (?:my|our|a) (?:new )?client$/i.exec(body)
  if (client) return { kind: 'client' as const, name: client[1], detail: '' }
  const named = subject.exec(body)
  if (named) {
    const kind = named[1].toLowerCase() as WorkKind
    const [name, ...detail] = named[2].replace(/^(?:is |called |named )/i, '').split(/\s*:\s*|\s+[-–—]\s+/)
    return { kind, name, detail: detail.join(' · ') }
  }
  const decision = /^(?:we|I) (?:decided|agreed|chose) (?:to )?([\s\S]+)$/i.exec(body)
  if (decision) return { kind: 'decision' as const, name: decision[1], detail: body }
  const person = /^(.{2,80}?) (?:leads|manages|runs|owns|works (?:for|at)) ([\s\S]+)$/i.exec(body)
  if (person) return { kind: 'person' as const, name: person[1], detail: body }
}

function attentionRequest(text: string) {
  // Leave one-off task ordering, scheduling and general questions on their usual paths.
  if (
    /\?|\b(?:tasks?|to-?dos?|my list|this list|these items|quiet hours|today|tomorrow|for now|this week|next week)\b/i.test(
      text,
    )
  )
    return
  return focus.exec(text)
}

export function isWorkInstruction(text: string) {
  return !!(attentionRequest(text) || forget.test(text) || overview.test(text) || remember(text))
}

function fact(kind: WorkKind, name: string, attention: WorkAttention, detail = ''): WorkFact {
  return { kind, name, attention, detail, aliases: [], links: [] }
}

const unclear =
  'I need one clear subject. Try “Keep an eye on client Northstar” or choose an entry in Settings → Memory.'
const unchanged = 'I left that entry unchanged. Review it in Settings → Memory.'
const paused =
  'Work memory is off. Check Use saved memories and Reference earlier conversations in Settings → Memory.'

/** The caller admits only a direct, typed desktop message. A demonstrative
 * can refer to the preceding saved statement, never to an email or a model answer. */
export function workInstruction(s: Store, input: Message, legacyMatch: (term: string) => boolean) {
  const { text, channel, id } = input
  if (!activeChannel(s, channel) || !directMessage(input, channel)) return
  const remove = forget.exec(text),
    change = attentionRequest(text),
    record = remember(text)
  const term = remove?.[2] || /^forget (?:that |about )?(.+?)[.!]?$/i.exec(text)?.[1]
  if (term) {
    const kind = remove?.[1].toLowerCase() || 'work memory'
    const match = listWorkMemory(s, channel).filter(
      (i) => (kind === 'work memory' || i.kind === kind) && sameName(i.name, term),
    )
    if (!remove && !match.length) return
    s.patch('messages', id, { memoryControl: true })
    if (match.length !== 1 || (!remove && legacyMatch(term.toLowerCase())))
      return 'I couldn’t match just one work memory. Choose the entry in Settings → Memory.'
    s.db.prepare('DELETE FROM work_memory WHERE id=?').run(match[0].id)
    s.touch()
    return 'I removed that work memory and its links. The original messages stay in chat.'
  }
  if (!change && !record && !overview.test(text)) return
  s.patch('messages', id, { memoryControl: true })
  if (!s.settings.memory || !s.settings.history) return paused
  if (text.length > 600 || /[\p{Cf}\p{Cc}<>"“”`]|https?:\/\/|[.!]\s+\S/iu.test(text) || uncertain.test(text))
    return unclear
  const { options, available } = workAccess(s)
  if (overview.test(text)) {
    if (!options.recall || !available) return 'Work recall is paused. Review saved entries in Settings → Memory.'
    const facts = availableFacts(s, channel)
    if (!facts.length) return 'There are no active work memories in this channel.'
    const rows = facts
      .slice(0, 12)
      .map(
        (i) => '• ' + i.name.replace(/[^\p{L}\p{N}\p{M} .'’&@_-]/gu, ' ') + ' · ' + i.kind + ' · ' + i.attention,
      )
    return rows.join('\n') + '\n\nReview all entries and their sources in Settings → Memory.'
  }
  const saved = listWorkMemory(s, channel).filter((i) => i.approved)
  if (record) {
    const { kind, name, detail } = record
    const value = fact(kind, name, 'normal', detail)
    if (!cleanName.test(name) || !workFact.safeParse(value).success) return unclear
    if (saved.some((i) => i.kind === kind && sameName(name, i.name))) return unchanged
    if (options.recall && (detail || kind === 'decision' || kind === 'goal'))
      value.links = availableFacts(s, channel)
        .filter((i) => mentions(detail || name, i))
        .slice(0, 4)
        .map((i) => i.id)
    saveWorkFact(s, { channel, fact: value, source: id, origin: 'instruction', approved: true })
    return (
      'I saved that ' +
      kind +
      ' for this channel.' +
      (value.links.length ? ' Review the related entries in Settings → Memory.' : '') +
      (options.recall && available ? '' : ' Local work recall is paused in Settings → Memory.')
    )
  }
  if (!change) return
  const action: WorkAttention = /^(?:unmute|resume|stop prioriti)/i.test(change[1])
    ? 'normal'
    : /^(?:stop|quiet|mute)/i.test(change[1])
      ? 'quiet'
      : 'prioritize'
  const target = change[2]
  const thisOne = immediate.exec(target),
    named = subject.exec(target)
  let name = named?.[2] || target.replace(/^(?:these|those|the) /i, '')
  const kind = (thisOne || named)?.[1].toLowerCase() as WorkKind | undefined
  let matches = saved.filter(
    (i) => (!kind || i.kind === kind) && [i.name, ...i.aliases].some((n) => sameName(n, name)),
  )
  if (thisOne) {
    const [receipt, last] = s.db
      .prepare(
        `
      SELECT id, json_extract(value,'$.link.type') AS link FROM items
      WHERE kind='messages' AND id<>? AND json_extract(value,'$.channel')=?
      AND NOT coalesce(json_extract(value,'$.internal'),0)
      ORDER BY rowid DESC LIMIT 2
    `,
      )
      .all(id, channel)
    if (receipt?.link !== 'memory') return unclear
    matches = saved.filter(
      (i) => i.kind === kind && (i.source?.id === last?.id || i.attentionSource?.id === last?.id),
    )
    if (!last) return unclear
    if (matches.length !== 1) return unclear
    name = matches[0].name
  }
  if (
    !cleanName.test(name) ||
    /^(?:it|them|that|this|those|these|everything|all|nothing|me|him|her|client|project|person|goal|decision|topic)$/i.test(
      name,
    ) ||
    /\b(?:and|or|but|also|for now|from now on)\b/i.test(name) ||
    matches.length > 1
  )
    return unclear
  const existing = matches[0]
  if (!existing && action === 'normal') return unchanged
  if (
    existing &&
    (!existing.enabled ||
      (existing.origin === 'suggestion' && (!options.suggest || !chatMemoryActive(s.settings))))
  )
    return unchanged
  if (!existing) {
    saveWorkFact(s, {
      channel,
      fact: fact(kind || 'topic', name, action),
      source: id,
      origin: 'instruction',
      approved: true,
    })
  } else if (existing.attention !== action) {
    const { name, kind, detail, aliases, links } = existing
    saveWorkFact(s, {
      channel,
      existing,
      origin: existing.origin,
      approved: true,
      source: existing.source?.id,
      attentionSource: id,
      fact: { name, kind, detail, aliases, links, attention: action },
    })
  }
  const label = action === 'quiet' ? 'Quiet' : action === 'prioritize' ? 'Prioritize' : 'Normal'
  const status =
    options.briefs && available
      ? 'This applies to local briefs and check-ins in this channel.'
      : 'To use it, turn on Work priorities in Settings → Memory with an eligible local model.'
  return '“' + name + '” is set to ' + label + '. ' + status
}
