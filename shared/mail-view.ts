import type { SourceItem } from './connectors.ts'

/**
 * Only returned for an explicit desktop source read. The reader gets a
 * limited document tree, never raw HTML or arbitrary element attributes.
 */
export type SourceDetail = SourceItem & { mailView?: MailView }

export const mailTags = new Set(
  'a b blockquote br caption code div em h1 h2 h3 h4 h5 h6 hr i img li mark ol p pre q s small span strong sub sup table tbody td tfoot th thead tr u ul wbr'.split(
    ' ',
  ),
)

export type MailNode =
  | string
  | {
      tag: string
      children: MailNode[]
      dir?: 'ltr' | 'rtl' | 'auto'
      style?: Record<string, string>
      href?: string
      alt?: string
      image?: string
      width?: number
      start?: number
      colSpan?: number
      rowSpan?: number
      presentation?: boolean
    }

export interface MailView {
  content: MailNode[]
  blockedImages: boolean
}
