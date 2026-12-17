import { z } from 'zod'
import { isRemote, sameModel } from '../../shared/goals.ts'
import type { ModelRequest } from '../../shared/providers.ts'
import { plan, saveChatRoutine } from '../intent.ts'
import { intervalRequest } from '../intervals.ts'
import { generalMailRequest } from '../lookup.ts'
import { directMessage, plainChat } from '../memory/scope.ts'
import { noProposal, requestText } from '../plugin-targets.ts'
import type { Job, Store } from '../store.ts'
import type { Stream } from '../worker.ts'
import { rememberMonitor } from './monitor.ts'

const selection = z.strictObject({ purpose: z.enum(['triage', 'report', 'none']) })
const unchanged = {
  text: 'I couldn’t confirm a recurring inbox check. Nothing was scheduled. Try “Check my inbox every 15 minutes from 8 am to 6 pm on weekdays.”',
}

/** A general inbox request can be phrased as a question or include a
 * notification condition. Decide its purpose before looking up any mail.
 * Only a fresh, typed request can authorize a schedule. Neither the model
 * nor earlier messages supply the saved instruction, days or times. */
export async function inboxScheduleTurn(s: Store, j: Job, stream: Stream, signal: AbortSignal) {
  if (
    !j.allowChatTools ||
    !j.input ||
    j.mode !== 'answer' ||
    j.task ||
    j.routine ||
    j.scheduled ||
    j.scheduledBy ||
    j.pluginScope ||
    j.extraContext ||
    j.phone ||
    j.reference ||
    j.handoffGuard ||
    isRemote(j.model)
  )
    return
  const { channel, text } = j.compose
  const raw = text.trim()
  if (
    raw.length > 600 ||
    !/\b(?:inbox|e-?mails?|mail)\b/i.test(raw) ||
    !/\b(?:every|each|hourly)\b/i.test(raw) ||
    requestText(raw) !== raw ||
    /[\n\r@\x60"“”]|https?:/i.test(raw) ||
    noProposal.test(raw) ||
    /\b(?:not|no need|without|if (?:i|we|you) (?:ask|asked|want|wanted)|unless|suppos(?:e|ing)|sample|already|currently|cancel|stop|pause|resume|remove|delete|change|instead|disable|archive|unsubscribe|draft|send|forward|reply to|pay|purchase|post|publish|script|plugin|connector|integration|mcp)\b/i.test(
      raw,
    ) ||
    /^(?:how|why|when|who|which|should|does|do|did|is|are|can i|could i|would i|if|what|tell me how|show me how)\b/i.test(
      raw,
    )
  )
    return
  const parsed = intervalRequest(raw)
  if (!parsed) return
  if (
    !/^(?:(?:hey )?opendawn[, ]+)?(?:please|(?:can|could|will|would) you|i (?:want|need) you to|i['’]d (?:like|love)|keep|watch|monitor|check|look|go|review|scan|every|each|hourly)\b/i.test(
      raw,
    )
  )
    return
  if (parsed.issue) return () => ({ text: parsed.issue })
  const prompt = parsed.rest
    .replace(
      /^(?:(?:hey )?opendawn[, ]+|(?:please|(?:can|could|would|will) you|i (?:want|need) you to|i['’]d (?:like|love) you to)\s+|[,\s:])+/i,
      '',
    )
    .replace(/[.!?]+$/, '')
    .trim()
  const compose = { channel, text: prompt }
  if (
    !prompt ||
    !generalMailRequest({ ...j, compose }) ||
    plan(s, compose, s.need('channels', channel), undefined) !== 'answer'
  )
    return
  const zone = s.settings.timezone
  const fresh = () => {
    const input = s.get('messages', j.input!)
    return (
      input &&
      input.text === text &&
      directMessage(input, channel) &&
      plainChat(s, j.compose) &&
      sameModel(j.model, s.settings.model) &&
      zone === s.settings.timezone &&
      s.all('messages').findLast((m) => m.channel === channel && m.role === 'user' && !m.internal)?.id === input.id
    )
  }
  if (!fresh()) return () => unchanged
  const request: ModelRequest = {
    config: j.model,
    signal,
    thinking: false,
    maxTokens: 144,
    system:
      'Decide whether the user wants a NEW recurring inbox check. Call schedule_inbox_checks once. Use none for questions about capabilities, examples, hypothetical situations, changes to a previous schedule or unsupported conditions. A polite request phrased as a question is a request. The app has already verified the timing. Select only the purpose.',
    messages: [{ role: 'user', content: JSON.stringify({ request: raw }) }],
    tools: [
      {
        definition: {
          name: 'schedule_inbox_checks',
          description:
            'Schedule local inbox checks. Choose triage for watching mail, suggesting tasks or notifying only when attention is needed. Choose report for an explicit recurring mail summary. Choose none if no new schedule was requested. The app validates the times and uses the original request.',
          parameters: z.toJSONSchema(selection, { target: 'draft-7' }),
        },
      },
    ],
  }
  const start = Date.now()
  try {
    let length = 0
    for await (const chunk of stream(request)) {
      signal.throwIfAborted()
      length += chunk.length
      if (length > 2048) return () => unchanged
    }
    signal.throwIfAborted()
    const call = request.tools![0].call
    s.countUsage(
      j.model,
      request.messages[0].content.length + request.system.length,
      length + JSON.stringify(call ?? {}).length,
      Date.now() - start,
    )
    const choice = selection.safeParse(call)
    if (!choice.success || choice.data.purpose === 'none') return () => unchanged
    const triage = choice.data.purpose === 'triage'
    if (!triage && /\b(?:only|if|when|unless|quiet|silent)\b/i.test(raw)) return () => unchanged
    return () => {
      signal.throwIfAborted()
      if (!fresh()) return unchanged
      const saved = saveChatRoutine(s, channel, { kind: 'routine', schedule: parsed.schedule, prompt })
      rememberMonitor(s, saved.routine, j.model, prompt, triage)
      return saved
    }
  } catch {
    signal.throwIfAborted()
    return () => unchanged
  }
}
