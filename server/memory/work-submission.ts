import { createHash } from 'node:crypto'
import type { Compose, Message } from '../../shared/app.ts'
import { chatMemoryActive } from '../../shared/memory.ts'
import type { Store } from '../store.ts'
import { activeChannel, directMessage } from './scope.ts'
import { isWorkInstruction } from './work-commands.ts'
import { relevantFacts } from './work-match.ts'
import { workAccess, workOptions } from './work-access.ts'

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
  if (
    !workOptions(s).suggest ||
    !chatMemoryActive(s.settings) ||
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
    question.test(text) &&
    !unrelated.test(text) &&
    !/^what do you (?:remember|know) about me\b/i.test(text)
  )
}

/** A protected source or answer stays private even after the entry is
 * forgotten. A quote must not reintroduce it into ordinary chat context. */
export function privateWorkTurn(message?: Message) {
  if (!message?.memoryControl) return false
  if (message.role === 'assistant') return message.link?.type === 'memory'
  return isWorkInstruction(message.text) || workStatement(message.text) || workQuestion(message.text)
}

/** Opaque submission-time fingerprint. The Store drops these transient
 * references when the queued job ends. Never put the facts themselves on a job. */
export function workSubmission(s: Store, c: Compose) {
  const { available, options, prefs } = workAccess(s)
  if (!available) return
  if (options.suggest && chatMemoryActive(prefs) && workStatement(c.text)) return 'work:suggest:' + options.token
  if (!options.recall || !workQuestion(c.text)) return
  const items = relevantFacts(s, c.channel, c.text)
  if (items.length)
    return (
      'work:recall:' +
      createHash('sha256')
        .update(JSON.stringify([options.token, items]))
        .digest('hex')
    )
}
