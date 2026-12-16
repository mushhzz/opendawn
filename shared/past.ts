export const origins = ['Claude', 'ChatGPT', 'OpenDawn'] as const
export interface PastLine {
  role: 'user' | 'assistant'
  text: string
}
export interface PastConversation {
  title: string
  at: number
  origin: (typeof origins)[number]
  messages: PastLine[]
}
export interface PastListing extends Omit<PastConversation, 'messages'> {
  id: string
  count: number
  excerpt: string
}
export type PastRef = Pick<PastListing, 'id' | 'title' | 'origin'>
export interface PastMatch extends PastRef {
  excerpt: string
}
export const maxPastBytes = 2 * 1024 * 1024
export const maxImportBytes = 96 * 1024 * 1024
export const maxConversations = 5000

export interface ImportReview {
  conversations: PastConversation[]
  skipped: number
}
