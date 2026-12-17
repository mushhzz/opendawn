import type { FindingKind } from '../../shared/app.ts'
import type { SourceItem } from '../../shared/connectors.ts'

// Independent of kind and priority, who owes the next step? These are local
// inference labels only. A label cannot create or close a task on its own.
export const dispositions = [
  'owner',
  'owner_promise',
  'delegated',
  'prepare',
  'closed',
  'other_party',
  'informational',
  'bulk',
  'ignore',
] as const

export function authoredText(text: string) {
  // Provider snippets often flatten a quoted conversation onto a single line.
  return text
    .split(
      /(?:^|\s)(?:on [^\n]{1,180} wrote:|-{2,}\s*(?:original|forwarded) message\s*-{2,}|begin forwarded message:|>\s)/i,
      1,
    )[0]
    .trim()
}

const noAction =
  /\b(?:no (?:further )?(?:action|response|reply|decision|input|follow[- ]?up) (?:is )?(?:needed|required|necessary)|no (?:longer )?need to (?:reply|respond|decide|act)|nothing (?:left|more) to \w+)\b/i
const courtesy =
  /\b(?:for your records|(?:do not|don['’]t) reply|please note|if you (?:have (?:any )?questions|need (?:any )?help))\b/i
const promise =
  /\b(?:i|we)(?:['’]ll| will| (?:promise|intend|plan|commit) to|(?:['’]m| am|['’]re| are) going to) (?!not\b|never\b)\p{L}/iu
const handoff = /\b(?:i|we)(?:['’]ve| have)? (?:asked|assigned|delegated) (?!you\b)/i
const direct =
  /\b(?:(?:can|could|would|will|did|do|have|are) you|please|kindly|you (?:need to|must|owe|have to)|(?:needs?|awaits?|awaiting|waiting (?:on|for)|requires?) (?:you|your)|your [\p{L} '-]{1,36} (?:needed|required|due)|let me know)\b/iu
const imperative = /^(?:approve|choose|confirm|decide|review|send|share|sign|submit|update)\s+\S/i
const implied =
  /\b(?:(?:i|we) (?:still )?need (?:a|an|the|your)|(?:approval|decision|signature|response) (?:needed|required)|(?:once|until|after) you)\b/i
const dependency =
  /\b(?:(?:can(?:not|['’]t)|unable to|blocked|on hold|held up|stalled)\b[^.!?]{0,90}\b(?:until|without|pending|by|on) (?:we (?:have|get|receive) )?|waiting (?:on|for) |awaiting )(?:you|your)\b/i
const timePressure = /\b(?:today|tonight|asap|immediately|urgent(?:ly)?|overdue|right away)\b/i

const clauses = (text: string) => text.split(/(?<=[.!?;])\s+|,\s*but\s+/i)
function addressed(text: string) {
  return clauses(text).some((sentence) => {
    if (noAction.test(sentence) || courtesy.test(sentence) || handoff.test(sentence)) return false
    return (
      direct.test(sentence) || imperative.test(sentence) || dependency.test(sentence) || sentence.includes('?')
    )
  })
}

/** A date can describe an earlier event. Keep it attached to a request,
 * promise or deadline clause before letting it influence alerts. */
export function deadlineEvidence(text: string, phrase: string) {
  return clauses(text).some(
    (part) =>
      part.includes(phrase) &&
      (addressed(part) ||
        promise.test(part) ||
        handoff.test(part) ||
        /\b(?:due|deadline|by|before)\b/i.test(part)),
  )
}

function pressured(text: string) {
  return clauses(text).some(
    (part) =>
      timePressure.test(part) &&
      (addressed(part) || promise.test(part)) &&
      !/\b(?:no rush|not urgent|no urgency)\b/i.test(part),
  )
}

function campaign(item: SourceItem, text: string) {
  if (item.promotion) return true
  // A mailing list and a commercial pitch are separate evidence. Neither an
  // automated sender nor discussing a campaign makes a customer's ask bulk.
  const mailingList =
    /(?:^|[.!?|·•]\s*)(?:unsubscribe\b|manage (?:your )?(?:email )?(?:subscriptions|preferences)|view (?:this email )?in (?:a |your )?browser)/i.test(
      text,
    )
  const publication = /\b(?:newsletter|digest|round[- ]?up|bulletin)\b/i.test(item.title + ' ' + (item.from || ''))
  const offer =
    /(?:\b(?:sale|special offer|promo code|free trial|limited[- ]time|discount)\b|\d+\s*% (?:off|on|discount)|save \d+\s*%)/i.test(
      item.title + ' ' + text,
    )
  const pitch = /\b(?:shop|subscribe|upgrade|buy|claim|register|sign up|act) (?:now|today|your|for|and)\b/i.test(
    text,
  )
  if (
    dependency.test(text) ||
    /\b(?:(?:can|could|will|would) you|please) (?:please )?(?:approve|review|confirm|send|sign|check)\b/i.test(
      text,
    )
  )
    return false
  return (
    (mailingList && (publication || offer || pitch || timePressure.test(text))) ||
    (offer && (pitch || timePressure.test(text))) ||
    (publication && pitch)
  )
}

/** Deliberately narrow, usable on a saved citation as well as fresh mail. */
export function routineMail(item: SourceItem) {
  if (item.kind !== 'mail' || item.sentByMe) return false
  const text = authoredText(item.snippet)
  if (campaign(item, text)) return true
  if (addressed(text) || promise.test(text)) return false
  return (
    noAction.test(text) ||
    courtesy.test(text) ||
    /\b(?:for (?:your )?information only|fyi|order confirmation|payment (?:was )?received)\b/i.test(text) ||
    /\b(?:newsletter|digest|receipt|confirmation)\b/i.test(item.title) ||
    resolutionEvidence(text)
  )
}

/** A strong contradiction warrants one fresh judgment. This never supplies
 * evidence for an action itself. A bulk or other-party label is final. */
export function possibleOmission(item: SourceItem) {
  if (item.kind !== 'mail') return false
  const text = authoredText(item.snippet)
  return item.sentByMe ? promise.test(text) || handoff.test(text) : dependency.test(text) && addressed(text)
}

export function resolutionEvidence(text: string, proof = text) {
  const resolved =
    noAction.test(proof) ||
    /\b(?:resolved|settled|cancelled|canceled|completed|sorted|done|(?:is|was|now|all) complete|(?:has|have) confirmed|already (?:sent|submitted|paid))\b/i.test(
      proof,
    )
  // Check the surrounding text too. A perfectly literal "complete" in "not
  // complete" or a finished substep before a new ask is insufficient.
  return (
    resolved &&
    !addressed(text) &&
    !promise.test(text) &&
    !/(?:\?|\b(?:not|never|still|pending|waiting|outstanding|if|unless|until|might|maybe|almost|partially|once|will|should|could|confirmed receipt)\b|n['’]t\b)/i.test(
      text,
    )
  )
}

type Kind = FindingKind | 'closed'
export function judgeMail(row: SourceItem, kind: Kind, proof: string, label: string | undefined, now: boolean) {
  const text = row.snippet
  if (!text.includes(proof) && /^(?:re|fw|fwd)\s*:/i.test(row.title)) return
  if (kind === 'closed') {
    if ((label && label !== 'closed') || !resolutionEvidence(text, proof) || campaign(row, text)) return
    return { kind, important: false }
  }
  if (row.sentByMe) {
    // Small models sometimes invert a sent request and a promise. An explicit
    // actor plus matching first-person or recipient evidence can disambiguate.
    if ((label === 'owner_promise' || (!label && kind === 'commitment')) && promise.test(proof))
      return { kind: 'commitment' as const, important: now && pressured(proof) }
    if ((label === 'delegated' || (!label && kind === 'waiting')) && (addressed(proof) || handoff.test(proof)))
      return { kind: 'waiting' as const, important: false }
    return
  }
  if (kind === 'waiting' && label === 'owner' && dependency.test(proof)) kind = 'blocked'
  if (kind !== 'request' && kind !== 'decision' && kind !== 'blocked') return
  if (label && label !== 'owner') return
  if (routineMail(row)) return
  // A quote can omit the author or the actual question. Require it to show
  // an obligation AND agree with who is being asked in the surrounding text.
  const context = text.includes(proof) ? text : row.title
  const personal = addressed(context)
  if (!personal && !(label === 'owner' && implied.test(context) && !handoff.test(context))) return
  if (!addressed(proof) && !implied.test(proof)) return
  const blocked = dependency.test(context)
  return {
    kind: kind === 'blocked' && !blocked ? ('request' as const) : kind,
    important: blocked || (now && pressured(proof)),
  }
}
