/** A short-lived handle identifies the exact record shown in the Inbox view.
 * No signatures, Google IDs, undo receipts or account tokens are accepted as decisions. */
export type InboxGroup = 'attention' | 'updates' | 'other'
export interface InboxRow {
  key: string
  sourceId: string
  source: string
  from: string
  date: string
  title: string
  snippet: string
  group: InboxGroup
  reason: string
  done: boolean
  gmail?: 'archive' | 'restore'
}
export interface InboxView {
  rows: InboxRow[]
  partial: boolean
  errors: string[]
}
export interface InboxReview {
  id: string
  title: string
  preview: string
  operation: 'archive' | 'restore'
}
