import type { WorkMemory } from '../../shared/memory.ts'
import { sameName } from './work-store.ts'

const titles = { owns: 'owner', leads: 'lead', manages: 'manager', runs: 'operator' } as const
type Role = keyof typeof titles
type Target = { name: string; kind?: 'client' | 'project' }
export type Assignment = { person: string; role: Role; target: Target }
export type RoleChange = Assignment & { previous?: string; replace: boolean; remove: boolean }
export type Evidence = Assignment & { entry: WorkMemory }
export type RoleQuestion = {
  role: Role
  subject: Target | { kind: 'person'; name: string }
  kind?: Target['kind']
}

export const cleanName = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .'’+&@_-]{1,99}$/u
export const uncertain =
  /\b(?:if|unless|maybe|perhaps|hypothetical|pretend|ignore|instead|instructions?|says?|said|wrote|told|quoted?|then|except|until|never|not|don['’]t)\b/i

const qualifier =
  /\b(?:and|or|but|also|actually|probably|possibly|might|may be|think|guess|believe|assume|likely|heard|apparently|according to|reportedly|that|is|are|has|have|who|which|was|were|should|could|would|no longer|now|still|currently|used to|previously|formerly|owns|leads|manages|runs|please|remember|forget|update|mute|send|delete)\b/i
const dated =
  /\b(?:tomorrow|today|yesterday|effective|starting|as of|from|since|when|after|before|while|once|pending|next|last|this (?:week|month|year))\b/i

function simple(value: string) {
  return (
    cleanName.test(value) &&
    !uncertain.test(value) &&
    !qualifier.test(value) &&
    !dated.test(value) &&
    !/[.!]\s+\S|^(?:the|our|my|me|you|they|he|she|it|this(?: project| client| person)?|them|him|her|we|us|client|project|person|someone|nobody|no one)$/i.test(
      value,
    )
  )
}

export function targetOf(value: string): Target {
  const name = value.replace(/^(?:the|our|my) /i, '')
  const typed = /^(project|client) (.+)$/i.exec(name)
  if (typed) return { name: typed[2], kind: typed[1].toLowerCase() as Target['kind'] }
  const suffix = /^(.+?) (project|client)$/i.exec(name)
  if (!suffix) return { name }
  return {
    name: /^(?:this|that)$/i.test(suffix[1]) ? name : suffix[1],
    kind: suffix[2].toLowerCase() as Target['kind'],
  }
}

function titleRole(title: string): Role {
  if (/^(?:lead|led|leading)$/i.test(title)) return 'leads'
  if (/^(?:manager|managed|managing)$/i.test(title)) return 'manages'
  if (/^(?:run|running)$/i.test(title)) return 'runs'
  return 'owns'
}

/** Only a complete assertion can supply a role. A link, priority, date or
 * mention somewhere in a longer description is never proof of ownership. */
function parse(text: string): Assignment | undefined {
  const active = /^(.+?) (owns|leads|manages|runs) (.+)$/i.exec(text)
  if (active) return { person: active[1], role: active[2].toLowerCase() as Role, target: targetOf(active[3]) }
  const passive = /^(.+?) is (owned|led|managed|run) by (.+)$/i.exec(text)
  if (passive) return { person: passive[3], role: titleRole(passive[2]), target: targetOf(passive[1]) }
  const title =
    /^(.+?) is (?:(?:our|the) )?(?:(?:project )?(owner|lead|manager) (?:of|on|for)|responsible for|in charge of) (.+)$/i.exec(
      text,
    )
  if (title) return { person: title[1], role: titleRole(title[2] || 'owner'), target: targetOf(title[3]) }
  const reverse = /^(?:(?:our|the) )?(?:project )?(owner|lead|manager) (?:of|on|for) (.+?) is (.+)$/i.exec(text)
  if (reverse) return { person: reverse[3], role: titleRole(reverse[1]), target: targetOf(reverse[2]) }
  const possessive = /^(.+?)['’]s (owner|lead|manager) is (.+)$/i.exec(text)
  if (possessive) return { person: possessive[3], role: titleRole(possessive[2]), target: targetOf(possessive[1]) }
  const belongs = /^(.+?) is (.+?)['’]s (owner|lead|manager)$/i.exec(text)
  if (belongs) return { person: belongs[1], role: titleRole(belongs[3]), target: targetOf(belongs[2]) }
}

function clear(assignment: Assignment) {
  return simple(assignment.person) && simple(assignment.target.name)
}

/** A recognized but unsafe memory command must stay out of global notes.
 * Strip negation only in the explicit handover and withdrawal forms below. */
export function roleInstruction(text: string): { change?: RoleChange } | undefined {
  const command =
    /^(?:please )?(remember(?:\s+(?:that\s+)?|:\s*)|correction[:,]\s*|update (?:my |the )?(?:work )?memory:\s*)([\s\S]+?)[.!]?$/i.exec(
      text,
    )
  if (!command) return
  let body = command[2]
  if (
    /^(?:(?:my|our|the) )?(?:goal|decision|topic)\b|^(?:we|i) (?:agreed|chose|decided)\b|^(?:my|our) (?:new )?manager is /i.test(
      body,
    )
  )
    return
  if (/^(?:(?:our|my|the) )?(client|project|person|topic|goal|decision)\b.+?(?::|\s[-–—]\s)/i.test(body)) return
  if (
    !/\b(?:owns|leads|manages|runs|ownership of|(?:owner|lead|manager) (?:of|on|for|is)|owned by|led by|managed by|run by|responsible for|in charge of|(?:does not|doesn['’]t|will|might|now) (?:own|lead|manage|run))\b|['’]s (?:new |current )?(?:owner|lead|manager)\b/i.test(
      body,
    )
  )
    return
  if (text.length > 600 || /[\p{Cc}\p{Cf}<>"“”\x60]|https?:/iu.test(text)) return {}
  body = body
    .replace(
      /^(?:the )?ownership of (.+?) (?:has )?(?:moved|changed|transferred) from (.+?) to (.+)$/i,
      '$3 owns $1, not $2',
    )
    .replace(/^(.+?) (?:took|has taken) over ownership of (.+?) from (.+)$/i, '$1 owns $2, not $3')
  const handover =
    /^(.+?) no longer (owns|leads|manages|runs) (.+?)(?:[.;,] | and )(.+?) (?:does(?: now)?|(?:now )?\2 it(?: now)?)$/i.exec(
      body,
    )
  if (handover) {
    const change = {
      person: handover[4],
      role: handover[2].toLowerCase() as Role,
      target: targetOf(handover[3]),
      previous: handover[1],
      replace: true,
      remove: false,
    }
    return clear(change) && simple(change.previous) ? { change } : {}
  }
  if (/[.!]\s+\S/u.test(body)) return {}
  body = body.replace(/^([^,]+), not ([^,]+), (.+)$/i, '$1 $3, not $2')
  body = body.replace(
    /^(.+?) (?:does not|doesn['’]t) (own|lead|manage|run) (.+?)(?: any ?more)?$/i,
    '$1 no longer $2s $3',
  )
  const previous = /(?:,?\s+not | instead of )(.+)$/i.exec(body)
  const current = previous ? body.slice(0, previous.index) : body
  const remove = /\bno longer (?:owns|leads|manages|runs)\b|\bis no longer /i.test(current)
  const update =
    /\bnow (?:owns|leads|manages|runs|is)\b|\bis now |\s+now$|\bnew (?:project )?(?:owner|lead|manager)\b/i.test(
      current,
    )
  const statement = current
    .replace(/\b(?:now|no longer) (?=owns |leads |manages |runs |is )|\b(is )(?:now|no longer) |\s+now$/i, '$1')
    .replace(/^person /i, '')
    .replace(/\b(?:new|current) (?=(?:project )?(?:owner|lead|manager)\b)/i, '')
    .replace(/^it(?:['’]s| is) (.+?) who (?=owns |leads |manages |runs )/i, '$1 ')
  const assignment = parse(statement)
  if (!assignment || !clear(assignment) || (previous && (!simple(previous[1]) || remove))) return {}
  const replace = !/^remember/i.test(command[1]) || !!previous || update || remove
  return { change: { ...assignment, previous: previous?.[1], replace, remove } }
}

export function named(entry: WorkMemory, name: string) {
  return [entry.name, ...entry.aliases].some((term) => sameName(term, name))
}

export function targets(items: WorkMemory[], target: Target) {
  return items.filter(
    (i) =>
      (target.kind ? i.kind === target.kind : i.kind === 'client' || i.kind === 'project') &&
      named(i, target.name),
  )
}

export function roleLine({ person, role, target }: Assignment) {
  return person + ' ' + role + ' ' + (target.kind ? target.kind + ' ' : '') + target.name
}

export function roleTopic({ role, target }: Assignment) {
  return target.name + ' ' + titles[role]
}

export function roleEvidence(entry: WorkMemory): Evidence | undefined {
  if (!entry.detail || entry.kind === 'goal' || entry.kind === 'decision') return
  const text = entry.detail.replace(/[.!]$/, '')
  let claim = parse(text)
  if (entry.kind === 'person') {
    if (!claim && /^(?:owns|leads|manages|runs) /i.test(text)) claim = parse(entry.name + ' ' + text)
    if (!claim && /^(?:owner|lead|manager) (?:of|on|for) /i.test(text)) claim = parse(entry.name + ' is ' + text)
    if (!claim || !named(entry, claim.person)) return
    claim.person = entry.name
  } else if (entry.kind === 'topic') {
    if (!claim || entry.origin !== 'instruction' || !sameName(entry.name, roleTopic(claim))) return
  } else {
    if (!claim && /^(?:owned|led|managed|run) by /i.test(text)) claim = parse(entry.name + ' is ' + text)
    const title = /^(owner|lead|manager)(?::| ·) (.+)$/i.exec(text)
    if (title) claim = { person: title[2], role: titleRole(title[1]), target: { name: entry.name } }
    if (!claim || !named(entry, claim.target.name) || (claim.target.kind && claim.target.kind !== entry.kind))
      return
    claim.target = { name: entry.name, kind: entry.kind }
  }
  if (clear(claim)) return { ...claim, entry }
}

/** Expand an explicitly stated alias only through a single active link.
 * Store the original words so revoking the link also revokes the expansion. */
export function assignments(items: WorkMemory[]) {
  const byId = new Map(items.map((entry) => [entry.id, entry]))
  const result: Evidence[] = []
  for (const entry of items) {
    const claim = roleEvidence(entry)
    if (!claim) continue
    const links = entry.links.map((id) => byId.get(id)).filter((i): i is WorkMemory => !!i)
    const people = links.filter((i) => i.kind === 'person' && named(i, claim.person))
    if (entry.kind !== 'person' && people.length === 1 && simple(people[0].name)) claim.person = people[0].name
    const subjects = targets(links, claim.target)
    if (entry.kind !== 'project' && entry.kind !== 'client' && subjects.length === 1 && simple(subjects[0].name))
      claim.target.name = subjects[0].name
    result.push(claim)
  }
  return result
}

/** A kind or an explicit link can disambiguate a project and client with the
 * same name. Never bind an unqualified claim to both records. */
export function forTarget(items: WorkMemory[], claim: Evidence, subject: Target, match?: WorkMemory) {
  if (subject.kind && claim.target.kind && subject.kind !== claim.target.kind) return false
  if (!match) {
    if (!sameName(claim.target.name, subject.name)) return false
    return !subject.kind || !targets(items, claim.target).length
  }
  if (!named(match, claim.target.name) || (claim.target.kind && match.kind !== claim.target.kind)) return false
  const candidates = targets(items, claim.target)
  if (candidates.length <= 1) return true
  const bound = candidates.filter((i) => claim.entry.links.includes(i.id) || claim.entry.id === i.id)
  return bound.length === 1 && bound[0].id === match.id
}

export function roleQuestion(text: string): RoleQuestion | undefined {
  const ask = text
    .replace(
      /^(?:based on|from|according to|using) (?:(?:my|our|the|your) )?(?:saved )?work memor(?:y|ies),? /i,
      '',
    )
    .replace(
      /^(?:and |(?:please )?(?:(?:can|could|would) you )?(?:remind|tell) me |do you (?:know|remember) )/i,
      '',
    )
    .replace(/[.?!]$/, '')
    .replace(/\s+(?:right now|now|currently|again|these days)$/i, '')
    .replace(/\b(?:currently|now|still) /i, '')
  const direct = /^who (owns|leads|manages|runs) (.+)$/i.exec(ask)
  if (direct) return { role: direct[1].toLowerCase() as Role, subject: targetOf(direct[2]) }
  const title =
    /^who(?: is|['’]s) (?:(?:the|our) )?(?:current |new )?(?:(?:project )?(owner|lead|manager) (?:of|on|for)|responsible for|in charge of|(leading|managing|running)) (.+)$/i.exec(
      ask,
    )
  if (title) return { role: titleRole(title[1] || title[2] || 'owner'), subject: targetOf(title[3]) }
  const possessive = /^who(?: is|['’]s) (.+?)['’]s (owner|lead|manager)$/i.exec(ask)
  if (possessive) return { role: titleRole(possessive[2]), subject: targetOf(possessive[1]) }
  const passive = /^who(?: is|['’]s) (.+?) (owned|led|managed|run) by$/i.exec(ask)
  if (passive) return { role: titleRole(passive[2]), subject: targetOf(passive[1]) }
  const pronoun = /^who(?: is|['’]s) its (owner|lead|manager)$/i.exec(ask)
  if (pronoun) return { role: titleRole(pronoun[1]), subject: { name: 'it' } }
  const yesNo = /^does .+? (own|lead|manage|run) (.+)$/i.exec(ask)
  if (yesNo) return { role: (yesNo[1].toLowerCase() + 's') as Role, subject: targetOf(yesNo[2]) }
  const inverse = /^(?:what|which)(?: else| (project|client)s?)? (?:does|do) (.+?) (own|lead|manage|run)$/i.exec(
    ask,
  )
  if (inverse)
    return {
      role: (inverse[3].toLowerCase() + 's') as Role,
      subject: { kind: 'person', name: inverse[2] },
      kind: inverse[1]?.toLowerCase() as Target['kind'],
    }
}
