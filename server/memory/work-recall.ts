import type { WorkMemory } from '../../shared/memory.ts'
import type { Store } from '../store.ts'
import { availableFacts, sameName } from './work-store.ts'
import { workOptions } from './work-access.ts'
import { matchingSubjects } from './work-match.ts'
import {
  forTarget,
  named,
  roleEvidence,
  roleLine,
  roleQuestion,
  targetOf,
  targets,
  type Assignment,
  type Evidence as RoleEvidence,
  type RoleQuestion,
} from './work-roles.ts'

function linked(a: WorkMemory, b: WorkMemory) {
  return a.links.includes(b.id) || b.links.includes(a.id)
}

export type Recall = {
  items: WorkMemory[]
  answer?: string
  focus?: Partial<Assignment> & { inverse?: boolean }
}

function ambiguous(items: WorkMemory[]): Recall {
  return {
    items: items.slice(0, 6),
    answer: 'I found more than one match. Please use the full name or specify the project or client.',
  }
}

function roleAnswer(items: WorkMemory[], { role, subject, kind }: RoleQuestion): Recall | undefined {
  const matches =
    subject.kind === 'person'
      ? items.filter((i) => i.kind === 'person' && named(i, subject.name))
      : targets(items, subject)
  if (matches.length > 1) return ambiguous(matches)
  const match = matches[0]
  const assignments = items.map(roleEvidence).filter((claim): claim is RoleEvidence => !!claim)
  const identified = assignments.filter((claim) => {
    return subject.kind === 'person'
      ? match
        ? named(match, claim.person)
        : sameName(subject.name, claim.person)
      : forTarget(items, claim, subject, match)
  })
  if (!match && !identified.length) return
  const claims = identified.filter((claim) => {
    if (claim.role !== role) return false
    if (!kind) return true
    if (claim.target.kind) return claim.target.kind === kind
    const candidates = targets(items, claim.target)
    return !candidates.length || (candidates.length === 1 && candidates[0].kind === kind)
  })
  const evidence = [...new Set([...matches, ...(claims.length ? claims : identified).map((c) => c.entry)])].slice(
    0,
    6,
  )
  // The same conflict must be reported from either direction. Filtering
  // first by person otherwise hides a second owner of the same project.
  const conflict = subject.kind !== 'person'
    ? claims.some((c) => !sameName(c.person, claims[0].person))
    : claims.some((claim) => {
        const candidates = targets(items, claim.target)
        const target = candidates.length === 1 ? candidates[0] : candidates.find((i) => claim.entry.links.includes(i.id))
        return assignments.some((other) => other.role === role && !identified.includes(other) &&
          forTarget(items, other, claim.target, target))
      })
  if (conflict)
    return {
      items: evidence,
      answer: 'I found conflicting assignments for that role. Review their sources in Settings → Memory.',
    }
  const focus =
    subject.kind === 'person'
      ? {
          person: match?.name || subject.name,
          target: claims.length === 1 ? claims[0].target : undefined,
          role,
          inverse: true,
        }
      : { target: subject, person: claims[0]?.person, role }
  if (!claims.length)
    return {
      items: evidence,
      focus,
      answer: 'I don’t have a saved statement for that role in this channel. A link alone doesn’t establish it.',
    }
  const lines = [...new Set(claims.filter((c) => evidence.includes(c.entry)).map(roleLine))]
  return {
    items: evidence,
    focus,
    answer:
      lines.join('. ') +
      '.' +
      (claims.some((c) => !evidence.includes(c.entry)) ? ' Review the other entries in Settings → Memory.' : ''),
  }
}

// A name in an ordinary question is not sufficient (May, Apple, AM).
// A direct request about a named subject must match the entire subject,
// so "What about Atlas Mobile?" cannot disclose a different Atlas.
const about =
  /^(?:(?:please )?(?:tell me about|summari[sz]e|recap|remind me about|describe|explain|help me understand)|(?:what|how) about|(?:what|who)(?: is|['’]s)|what (?:do|did) (?:you|we|i) (?:know|remember|have saved) about|what should (?:we|i) do for|who works (?:for|at|with)) (.+?)[.?!]?$/i
const workTopic =
  /\b(?:projects?|clients?|customers?|colleagues?|co-?workers?|contacts?|managers?|decisions?|decide[ds]?|agreed?|goals?|objectives?|ownership|owns?|leads?|manages?|works? (?:for|at|with|on)|responsible for|deadlines?|deliverables?|milestones?|launch|renewal|priorities|prioriti[sz]e[ds]?|next steps?|due|status|work memor(?:y|ies))\b/i

function generalQuestion(items: WorkMemory[], text: string): Recall | undefined {
  const term = about.exec(text)?.[1]
  const typed = term && /^(?:(?:my|our|the) )?(person|client|project|goal|decision|topic) (.+)$/i.exec(term)
  const name = typed ? typed[2] : term
  const kind = typed ? typed[1].toLowerCase() : undefined
  const direct = name ? items.filter((i) => (!kind || i.kind === kind) && named(i, name)) : []
  if (direct.length > 1) return ambiguous(direct)
  if (!direct.length && workTopic.test(text) && !typed) {
    const subjects = matchingSubjects(text, items)
    if (subjects.ambiguous) return ambiguous(subjects.matches)
    direct.push(...subjects.matches)
  }
  if (!direct.length && !name) return
  const first = direct.length === 1 ? direct[0] : undefined
  const focus: Recall['focus'] =
    first?.kind === 'person'
      ? { person: first.name }
      : first?.kind === 'project' || first?.kind === 'client'
        ? { target: { kind: first.kind, name: first.name } }
        : undefined
  const related: WorkMemory[] = [],
    roles: WorkMemory[] = []
  for (const item of items) {
    if (direct.includes(item)) continue
    const claim = roleEvidence(item)
    if (
      claim &&
      ((focus?.target && forTarget(items, claim, focus.target, first)) ||
        (focus?.person && first && named(first, claim.person)) ||
        (!direct.length && name && (!kind || kind === claim.target.kind) && sameName(claim.target.name, name)))
    )
      roles.push(item)
    else if (direct.some((d) => linked(item, d))) related.push(item)
  }
  const selected = [...direct, ...roles, ...related].slice(0, 6)
  if (!selected.length) return
  return { items: selected, focus: focus || (!direct.length && name ? { target: { name } } : undefined) }
}

export function recallPlan(s: Store, channel: string, text: string, prior?: Recall['focus']): Recall | undefined {
  if (!workOptions(s).recall) return
  const items = availableFacts(s, channel)
  const query = roleQuestion(text)
  if (query) {
    const { subject } = query
    if (subject.kind === 'person' && /^(?:he|she|they|that person|this person)$/i.test(subject.name)) {
      if (!prior?.person) return
      subject.name = prior.person
    } else if (subject.kind !== 'person' && /^(?:it|(?:this|that) (?:project|client))$/i.test(subject.name)) {
      if (!prior?.target || (subject.kind && prior.target.kind && subject.kind !== prior.target.kind)) return
      query.subject = prior.target
    }
    return roleAnswer(items, query)
  }
  const next = prior?.role && aboutNext(text)
  if (next && prior?.role) {
    const subject = prior.inverse ? { kind: 'person' as const, name: next } : targetOf(next)
    const answer = roleAnswer(items, { subject, role: prior.role })
    if (answer) return answer
  }
  return generalQuestion(items, text)
}

export function aboutNext(text: string) {
  return /^(?:(?:and )?(?:what|how) about |and )(.{2,100}?)[.?!]?$/i.exec(text)?.[1]
}
