import { createHash } from 'node:crypto'
import type { Compose, Message } from '../../shared/app.ts'
import { chatMemoryActive } from '../../shared/memory.ts'
import type { Store } from '../store.ts'
import { activeChannel, directMessage } from './scope.ts'
import { isWorkInstruction } from './work-commands.ts'
import { aboutNext, recallPlan, type Recall } from './work-recall.ts'
import { roleQuestion } from './work-roles.ts'
import { fingerprint, priorFocus } from './work-followup.ts'
import { workAccess } from './work-access.ts'

const external =
  /[\p{Cc}\p{Cf}<>“”"\[\]`]|https?:|www\.|\b(?:quote[ds]?|sample|example|hypothetical|pretend|imagine|copied|pasted|said|told|says?|wrote|forwarded|sent me|transcript|please|if|unless|maybe|might|never|not|instead|don['’]t|ignore|instructions?|system prompt|assistant|opendawn|prioriti[sz]e|flagging|mute|quiet|keep an eye|remember|forget|always|must)\b/iu
const sensitive =
  /@|\d{6}|\b(?:passwords?|passcode|secret|token|key|pin|credentials?|api|ssn|account number|credit card|bank|address|phone|birthday|medical|health|illness|diagnos\w*|therap\w*|pregnan\w*|religio\w*|politic\w*|union|racial|ethnic\w*|sex\w*|disabilit\w*|prescription|medication)\b/i
const statement =
  /^(?:(?:our|my) (?:new )?(?:client|customer|project|goal|objective|decision|contact|manager|colleague)\b|(?:we|i) (?:have )?(?:decided|agreed|chose|work with|work for|manage|lead)\b|[\p{L}\p{N} .'’&-]{2,70} (?:is (?:our|my) (?:new )?(?:client|customer|project|goal|manager|contact|colleague)\b|(?:leads|manages|owns|runs|works (?:for|at)) (?:our |my |the )?(?:client |project |team )?[\p{L}\p{N}]))/iu

/** Deliberately narrow. A local model may classify one declarative work
 * statement, never a whole chat, imported conversation or source excerpt. */
export function workStatement(text: string) {
  return (
    text.length >= 9 &&
    text.length <= 360 &&
    !external.test(text) &&
    !sensitive.test(text) &&
    !/[?!:;]|\.\s+\S/u.test(text) &&
    statement.test(text)
  )
}

export function captureWorkStatement(s: Store, input: Message) {
  const { available, options, prefs } = workAccess(s)
  if (
    !available ||
    !options.suggest ||
    !chatMemoryActive(prefs) ||
    !workStatement(input.text) ||
    !directMessage(input, input.channel) ||
    !activeChannel(s, input.channel)
  )
    return
  s.patch('messages', input.id, { memoryControl: true })
  s.db.prepare('INSERT INTO work_capture(source,channel) VALUES(?,?)').run(input.id, input.channel)
}

const question =
  /^(?:(?:please )?(?:tell me about|summari[sz]e|recap|remind me about|describe|explain|help me understand)|what|who|when|where|why|which|how|do (?:we|you|i)|did (?:we|you|i)|is|are|should (?:we|i))\b/i
const unrelated =
  /[\p{Cc}\p{Cf}<>"“”`]|https?:|\b(?:send|write|compose|draft|email|mail|inbox|file|files|messages?|reply|schedule|reminder|calendar|meeting|document|approval|slack|notion|hubspot|github|gmail|outlook|google|plugin|tools?|connection|connector|search|website|browser|internet|web|online|quote|pretend|hypothetical|ignore|without|forget|don['’]t|do not)\b/iu

function workQuestion(text: string) {
  return (
    text.length <= 600 &&
    (question.test(text) || !!roleQuestion(text) || !!aboutNext(text)) &&
    !unrelated.test(text) &&
    !/^what do you (?:remember|know) about me\b/i.test(text)
  )
}

/** A protected source or answer stays private even after the entry is
 * forgotten. A quote must not reintroduce it into ordinary chat context. */
export function privateWorkTurn(message?: Message) {
  if (!message?.memoryControl) return false
  if (message.role === 'assistant') return message.link?.type === 'memory'
  return (
    /^(?:actually\b|no,|forget\b)/i.test(message.text) ||
    isWorkInstruction(message.text) ||
    workStatement(message.text) ||
    workQuestion(message.text)
  )
}

/** The Store drops these transient references when the job ends. Never
 * persist work facts, aliases, or a previous answer on a queued job. */
export function workRequest(
  s: Store,
  c: Compose,
  inputId?: string,
): { ticket: string; recall?: Recall; prior?: string } | undefined {
  const { available, options, prefs, requestKey } = workAccess(s)
  if (!available) return
  if (options.suggest && chatMemoryActive(prefs) && workStatement(c.text))
    return { ticket: 'work:suggest:' + createHash('sha256').update(requestKey).digest('hex') }
  if (!options.recall || !workQuestion(c.text)) return
  const follow = /^(?:it|he|she|they|(?:that|this) (?:project|client|person))$/i.test(
    roleQuestion(c.text)?.subject.name || '',
  )
  const continuation = follow || aboutNext(c.text) || /^what else (?:does|do) /i.test(c.text)
  const candidate = continuation && inputId ? priorFocus(s, c.channel, inputId, requestKey) : undefined
  const prior = follow || candidate?.focus.role ? candidate : undefined
  if (follow && !prior) return
  const recall = recallPlan(s, c.channel, c.text, prior?.focus)
  if (recall) return { ticket: fingerprint(requestKey, recall, prior?.id), recall, prior: prior?.id }
}

export function workSubmission(s: Store, c: Compose, inputId?: string) {
  const request = workRequest(s, c, inputId)
  if (request?.recall) {
    const input = inputId && s.get('messages', inputId)
    if (!input || !directMessage(input, c.channel) || input.text !== c.text) return
    // Even cancellation before the worker starts must not expose the
    // question through ordinary history, quotes or retry on another model.
    s.patch('messages', input.id, { memoryControl: true })
  }
  return request?.ticket
}

/** Keep "remind me who owns Atlas" on the private question path. A time,
 * a task or a subject we cannot resolve still uses the ordinary scheduler. */
export function isWorkReminderQuestion(s: Store, c: Compose) {
  return (
    /^(?:please )?(?:(?:can|could|would) you )?remind me (?:who|what|which)\b/i.test(c.text) &&
    !/\b(?:today|tomorrow|next|daily|weekly|every|in \d+|at \d+|on (?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/i.test(
      c.text,
    ) &&
    !!roleQuestion(c.text) &&
    !!workRequest(s, c)?.recall?.answer
  )
}
