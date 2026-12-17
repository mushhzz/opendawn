import type { Compose } from '../../shared/app.ts'
import { privateWorkflowText, workflowKey, workflowLimits, type WorkflowLink } from '../../shared/workflows.ts'
import { plainChat } from '../memory/index.ts'
import { AppError, type Store } from '../store.ts'

/** An explicit local command can only open a review. It never fills values
 * from chat history or guesses between partial matches. */
export function workflowShortcut(s: Store, c: Compose): { text: string; link: WorkflowLink } | undefined {
  if (!plainChat(s, c)) return
  const raw = c.text.trim().replace(/^(?:(?:hey )?opendawn[, ]+|please |(?:will|can|would|could) you )+/i, '')
  const text = raw.replace(/[.!?]+$/, '').trim()
  if (!text || /[\r\n]/.test(text)) return
  if (
    /^(?:\/teach(?: workflow)?|(?:teach|save|create|record) (?:you )?(?:a |this |my |a new )?workflow|save this as a workflow)$/i.test(
      text,
    )
  )
    return {
      text: 'Choose the requests or goal steps to reuse. You can review and edit everything before saving.',
      link: { type: 'workflows', teach: true },
    }
  if (/^(?:\/workflows?|(?:show|list|open|manage|run) (?:me )?(?:my |the |a |saved )?workflows?)$/i.test(text))
    return { text: 'Choose a workflow in this chat or teach a new one.', link: { type: 'workflows' } }
  const match =
    raw.match(/^\/workflow\s+(.+)$/i) ||
    text.match(/^run (?:my |the )?workflow(?: called| named)?\s+(.+)$/i) ||
    text.match(/^run (?:my |the )?(.+) workflow$/i)
  if (!match) return
  if (match[1].length > workflowLimits.name + 2 || privateWorkflowText(match[1]))
    throw new AppError('Use only the workflow name. Leave out private details.')
  const key = workflowKey(match[1])
  const lookup = s.db.prepare('SELECT id FROM workflows WHERE channel=? AND name_key=?')
  const row = lookup.get(c.channel, key) || lookup.get(c.channel, key.replace(/^["“']|["”']$/g, ''))
  return row
    ? {
        text: 'Review the inputs and steps before starting this workflow.',
        link: { type: 'workflows', id: String(row.id) },
      }
    : {
        text: 'I couldn’t find a workflow with that name in this chat. Choose a saved workflow or teach a new one.',
        link: { type: 'workflows' },
      }
}
