/** Ephemeral selection editing. No application path, document handle or
 * window identifier ever crosses the native bridge. */
export const selectionLimit = 3200
export const replacementLimit = 4800
export const textOperations = ['rewrite', 'proofread', 'summarize'] as const
export type TextOperation = (typeof textOperations)[number]

/** Keep the native review and the local editor in agreement. Preserve
 * ordinary Unicode, including emoji. Reject embedded objects, unpaired
 * surrogates, controls other than newlines/tabs and direction overrides. */
export function reviewable(text: unknown, limit: number): text is string {
  return (
    typeof text === 'string' &&
    text.length <= limit &&
    Boolean(text.trim()) &&
    !/[\p{Bidi_Control}\p{Cs}\ufffc\u2028\u2029]/u.test(text) &&
    !/\p{Cc}/u.test(text.replace(/[\n\r\t]/g, ''))
  )
}

export type EditRequest = { operation: TextOperation; model: string; text: string }
export type EditResult = { text: string }
export interface TextSelection {
  status: 'selected'
  token: string
  text: string
  canReplace: boolean
  expires: number
}
export type EditBridgeMessage =
  | { action: 'capture'; app: 'textedit' }
  | { action: 'apply'; app: 'textedit'; token: string; text: string }
  | { action: 'cancel'; app: 'textedit' }
