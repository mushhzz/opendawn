import { createElement, memo, type ReactNode } from 'react'
import { mailTags, type MailNode, type MailView } from '../../shared/mail-view.ts'
import './mail.css'

// Create only reader elements and explicit props. Text stays a React text
// node, even when the sender encoded a tag or a second HTML document in it.
function render(node: MailNode, key: number): ReactNode {
  if (typeof node === 'string') return node
  const { tag, children, style, dir } = node
  if (!mailTags.has(tag)) return null
  const props = { key, style, dir }
  if (tag === 'img') {
    if (!node.image || !/^data:image\/(?:png|jpeg|webp);base64,/i.test(node.image))
      return (
        <span key={key} className="mail-alt">
          {node.alt}
        </span>
      )
    return <img key={key} src={node.image} alt={node.alt || ''} width={node.width} loading="lazy" />
  }
  if (tag === 'br' || tag === 'hr' || tag === 'wbr') return createElement(tag, props)
  const content = children.map(render)
  if (tag === 'a' && node.href?.startsWith('https://'))
    return (
      <a key={key} href={node.href} dir={dir} target="_blank" rel="noopener noreferrer" title={node.href}>
        {content}
      </a>
    )
  if (tag === 'ol') return createElement(tag, { ...props, start: node.start }, content)
  if (tag === 'td' || tag === 'th')
    return createElement(tag, { ...props, colSpan: node.colSpan, rowSpan: node.rowSpan }, content)
  if (tag === 'table')
    return (
      <div className="mail-table" key={key}>
        <table dir={dir} style={style} role={node.presentation ? 'presentation' : undefined}>
          {content}
        </table>
      </div>
    )
  return createElement(tag, props, content)
}

export const MailBody = memo(function MailBody({ view }: { view: MailView }) {
  return (
    <div className="dp-mail-body" dir="auto">
      {view.content.map(render)}
    </div>
  )
})
