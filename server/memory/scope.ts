import type { Compose, Message } from '../../shared/app.ts'
import type { Job, Store } from '../store.ts'

export function activeChannel(s: Store, id: string) {
  const channel = s.get('channels', id)
  if (!channel || channel.archived || (channel.kind !== 'channel' && channel.kind !== 'main')) return false
  if (!channel.parent) return true
  const parent = s.get('channels', channel.parent)
  return parent?.kind === 'group' && !parent.archived && !parent.parent
}

/** Only the first-party /messages text path opts in to this check.
 * Reject any future source, task, tool or attachment fields by default. */
export function plainChat(s: Store, c: Compose) {
  return (
    Object.entries(c).every(
      ([key, value]) =>
        value === undefined ||
        key === 'text' ||
        key === 'channel' ||
        key === 'idempotencyKey' ||
        (key === 'intent' && value === 'chat') ||
        (key === 'attachments' && Array.isArray(value) && !value.length),
    ) && activeChannel(s, c.channel)
  )
}

export function directMessage(message: Message, channel: string) {
  return (
    message.channel === channel &&
    message.role === 'user' &&
    message.status === 'done' &&
    !message.internal &&
    !message.task &&
    !message.voice &&
    !message.quote &&
    !message.edited &&
    !message.attachments?.length &&
    !message.goal &&
    !message.command &&
    !message.routine &&
    !message.past &&
    !message.sources &&
    !message.webSources &&
    !message.browser &&
    !message.artifact &&
    !message.link &&
    !message.suggestion &&
    !message.approval
  )
}

export function localAnswer(s: Store, j: Job, provider: 'ollama' | 'openai' = 'ollama') {
  if (
    !j.chatMemory?.length ||
    j.mode !== 'answer' ||
    j.phone ||
    j.pluginScope ||
    j.watchRequest ||
    j.goalRecords ||
    j.goalThread ||
    j.task ||
    j.scheduled ||
    j.scheduledBy ||
    j.routine ||
    j.threadOnly ||
    j.research ||
    j.reference ||
    j.extraContext ||
    j.handoffGuard ||
    j.approvedUrl ||
    !j.input ||
    !plainChat(s, j.compose)
  )
    return
  const model = s.settings.model
  if (model.provider !== provider || j.model.provider !== provider || j.model.model !== model.model) return
  const input = s.get('messages', j.input)
  if (input && directMessage(input, j.compose.channel) && input.text === j.compose.text) return input
}
