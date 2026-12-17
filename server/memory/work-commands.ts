import type { Message } from '../../shared/app.ts'
import {
  chatMemoryActive,
  workLinkLimit,
  type WorkAttention,
  type WorkFact,
  type WorkKind,
  type WorkMemory,
} from '../../shared/memory.ts'
import type { Store } from '../store.ts'
import { activeChannel, directMessage } from './scope.ts'
import { matchingSubjects } from './work-match.ts'
import { availableFacts, listWorkMemory, sameName, saveWorkFact, workFact } from './work-store.ts'
import { workAccess } from './work-access.ts'
import { priorFocus, rememberStatement } from './work-followup.ts'
import {
  assignments,
  cleanName,
  forTarget,
  named,
  roleInstruction,
  roleLine,
  roleTopic,
  targetOf,
  targets,
  uncertain,
  type Evidence,
  type RoleChange,
} from './work-roles.ts'

const focus =
  /^(?:please )?(keep an eye on|prioriti[sz]e|stop flagging|stop alerting me about|stop notifying me about|quiet|mute|unmute|resume flagging|stop prioriti[sz]ing)\s+(.+?)[.!]?$/i
const forget =
  /^(?:please )?forget (?:about )?(work memory|client|project|goal|decision|person|topic)\s+(.+?)[.!]?$/i
const overview = /^(?:please )?(?:show|list) (?:me )?(?:my )?work memor(?:y|ies)[.?!]?$/i
const subject =
  /^(?:(?:my|our|the|this|that) )?(client|person|project|goal|decision|topic)(?:\s*:\s*|\s+)([\s\S]+)$/i
const immediate = /^(?:this|that) (client|person|project|goal|decision|topic)$/i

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
  const contact = /^(?:our|my) (?:new )?(?:manager|colleague|contact) is (.+)$/i.exec(body)
  if (contact) return { kind: 'person' as const, name: contact[1], detail: body }
  const person =
    /^(.{2,80}?) (?:(?:works (?:for|at|with)|reports to) [\s\S]+|is (?:my|our) (?:new )?(?:manager|colleague|contact)(?: (?:at|for|on) [\s\S]+)?)$/i.exec(
      body,
    )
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
  return !!(
    attentionRequest(text) ||
    forget.test(text) ||
    overview.test(text) ||
    roleInstruction(text) ||
    remember(text)
  )
}

function fact(kind: WorkKind, name: string, attention: WorkAttention, detail = ''): WorkFact {
  return { kind, name, attention, detail, aliases: [], links: [] }
}

function saveStatement(s: Store, input: Message, fact: WorkFact) {
  saveWorkFact(s, { channel: input.channel, fact, source: input.id, origin: 'instruction', approved: true })
  rememberStatement(s, input)
}

const unclear =
  'I need one clear subject. Try “Keep an eye on client Northstar” or choose an entry in Settings → Memory.'
const unchanged = 'I left that entry unchanged. Review it in Settings → Memory.'
const paused =
  'Work memory is off. Check Use saved memories and Reference earlier conversations in Settings → Memory.'
const checkRole =
  'I couldn’t match one clear relationship. I left work memory unchanged. Review the names and links in Settings → Memory.'

/** Retire just the asserted role. An alias, priority or independent link
 * belongs to its original person. Never transfer it to a successor. */
function remainder(previous: Evidence, active: WorkMemory[]): WorkFact | null | undefined {
  const { entry, target, person } = previous
  const { kind, name, attention, aliases, origin } = entry
  const former = targets(active, target)
  const people = active.filter((i) => i.kind === 'person' && named(i, person))
  if (former.length > 1 || people.length > 1) return
  const detach = kind === 'person' ? former : kind === 'topic' ? [...former, ...people] : people
  const links = entry.links.filter((id) => !detach.some((i) => i.id === id))
  const standalone = !links.length && !aliases.length && attention === 'normal' && !entry.attentionSource
  if (kind === 'topic' && !standalone) return
  if (origin === 'instruction' && standalone && (kind === 'person' || kind === 'topic')) return null
  return { kind, name, attention, aliases, links, detail: '' }
}

function assign(s: Store, input: Message, change: RoleChange, saved: WorkMemory[], recall: boolean) {
  const { channel } = input
  const { person, role, target, previous, replace, remove } = change
  if (replace && !recall)
    return 'Work recall is paused. Review the entry in Settings → Memory before changing a relationship.'
  const active = recall ? availableFacts(s, channel) : []
  const subject = targets(active, target)
  const people = active.filter((item) => item.kind === 'person' && named(item, person))
  if (subject.length > 1 || people.length > 1) return checkRole
  if (previous && active.filter((item) => item.kind === 'person' && named(item, previous)).length > 1)
    return checkRole
  const current = assignments(active).filter((value) => value.role === role)
  const claims = current.filter((claim) => forTarget(active, claim, target, subject[0]))
  if (claims.length > 1) return checkRole
  const samePerson = (claim: Evidence) =>
    sameName(claim.person, person) || (people[0] && named(people[0], claim.person))
  let prior = claims[0]
  if (previous && !prior) {
    // "Mira owns Beacon, not Atlas" corrects the other side of the role.
    const former = targetOf(previous)
    const records = targets(active, former)
    const moves = current.filter((i) => samePerson(i) && forTarget(active, i, former, records[0]))
    if (records.length > 1 || moves.length !== 1) return checkRole
    prior = moves[0]
  } else {
    if (
      previous &&
      !sameName(previous, prior.person) &&
      !active.some((i) => i.kind === 'person' && named(i, prior.person) && named(i, previous))
    )
      return checkRole
    if (remove && (!prior || !samePerson(prior))) return checkRole
    if (prior && samePerson(prior) && !remove) return unchanged
  }
  if (prior && !replace)
    return 'I have a different person saved for that role. To replace it, start with “Correction” and name the new person and project.'
  if (!prior && (remove || !/^(?:please )?remember\b/i.test(input.text))) return checkRole
  const keep = prior && remainder(prior, active)
  if (prior && keep === undefined) return checkRole

  // Use a separate, source-backed topic when the person already has a
  // record. Every assignment can then be revoked without losing the others.
  const detail = roleLine(change)
  const existing = people.filter((i) => i.id !== prior?.entry.id || keep)
  const value = existing.length
    ? fact('topic', roleTopic(change), 'normal', detail)
    : fact('person', person, 'normal', detail)
  if (
    !remove &&
    (!workFact.safeParse(value).success ||
      saved.some((i) => i.id !== prior?.entry.id && i.kind === value.kind && named(i, value.name)))
  )
    return checkRole
  if (prior) {
    const entry = prior.entry
    if (keep)
      saveWorkFact(s, {
        channel,
        source: entry.source?.id,
        origin: entry.origin,
        existing: entry,
        approved: true,
        fact: keep,
      })
    else {
      s.db.prepare('DELETE FROM work_memory WHERE id=?').run(entry.id)
      s.touch()
    }
  }
  if (remove) return 'I removed that relationship from this channel. The original messages stay in chat.'
  value.links = [...subject, ...existing]
    .filter((i) => i.links.length < workLinkLimit || (prior && i.links.includes(prior.entry.id)))
    .map((i) => i.id)
  saveStatement(s, input, value)
  if (prior) return 'I updated that relationship for this channel. Review the new source in Settings → Memory.'
  return (
    'I saved that ' +
    (value.kind === 'person' ? 'person' : 'relationship') +
    ' for this channel.' +
    (recall ? '' : ' Local work recall is paused in Settings → Memory.')
  )
}

/** A conversational correction is actionable only as a direct reply to
 * one verified role answer about that exact subject. Never mine a chat. */
function correctionReply(s: Store, input: Message) {
  const reply = /^(?:actually,? |no, )(.+)$/i.exec(input.text)
  if (!reply) return
  const assignment = roleInstruction('Correction: ' + reply[1])
  const change = assignment?.change
  if (!change) return
  const { requestKey, available, options } = workAccess(s)
  if (!available || !options.recall) return
  const focus = priorFocus(s, input.channel, input.id, requestKey)?.focus
  if (
    focus?.role === change.role &&
    focus.person &&
    focus.target &&
    sameName(focus.target.name, change.target.name) &&
    (!focus.target.kind || !change.target.kind || focus.target.kind === change.target.kind)
  )
    return assignment
}

/** The caller admits only a direct, typed desktop message. A demonstrative
 * can refer to the preceding saved statement, never to an email or a model answer. */
export function workInstruction(s: Store, input: Message, legacyMatch: (term: string) => boolean) {
  const { text, channel, id } = input
  if (!activeChannel(s, channel) || !directMessage(input, channel)) return
  const remove = forget.exec(text),
    change = attentionRequest(text),
    assignment = roleInstruction(text) || correctionReply(s, input),
    record = remember(text)
  const term = remove?.[2] || /^forget (?:that |about )?(.+?)[.!]?$/i.exec(text)?.[1]
  if (term) {
    const kind = remove?.[1].toLowerCase() || 'work memory'
    const match = listWorkMemory(s, channel).filter(
      (i) => (kind === 'work memory' || i.kind === kind) && named(i, term),
    )
    if (!remove && !match.length) return
    s.patch('messages', id, { memoryControl: true })
    if (match.length !== 1 || (!remove && legacyMatch(term.toLowerCase())))
      return 'I couldn’t match just one work memory. Choose the entry in Settings → Memory.'
    s.db.prepare('DELETE FROM work_memory WHERE id=?').run(match[0].id)
    s.touch()
    return 'I removed that work memory and its links. The original messages stay in chat.'
  }
  if (!change && !record && !assignment && !overview.test(text)) return
  s.patch('messages', id, { memoryControl: true })
  if (!s.settings.memory || !s.settings.history) return paused
  const { options, available } = workAccess(s)
  if (assignment) {
    if (!assignment.change)
      return 'I need one clear subject and role. Try “Remember that Mira Reed owns project Atlas.”'
    return assign(
      s,
      input,
      assignment.change,
      listWorkMemory(s, channel).filter((i) => i.approved),
      available && options.recall,
    )
  }
  if (text.length > 600 || /[\p{Cf}\p{Cc}<>"“”`]|https?:\/\/|[.!]\s+\S/iu.test(text) || uncertain.test(text))
    return unclear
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
    if (options.recall && (detail || kind === 'decision' || kind === 'goal')) {
      const { matches, ambiguous } = matchingSubjects(detail || name, availableFacts(s, channel))
      if (!ambiguous)
        value.links = matches
          .filter((i) => i.links.length < workLinkLimit)
          .slice(0, 4)
          .map((i) => i.id)
    }
    saveStatement(s, input, value)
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
    specific = subject.exec(target)
  let name = specific?.[2] || target.replace(/^(?:these|those|the) /i, '')
  const kind = (thisOne || specific)?.[1].toLowerCase() as WorkKind | undefined
  let matches = saved.filter((i) => (!kind || i.kind === kind) && named(i, name))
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
