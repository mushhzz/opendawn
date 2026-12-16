import { Children, memo, useCallback, type ReactNode } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Copy } from '@phosphor-icons/react'
import type { Citation } from '../shared/app.ts'
import { useApp } from './workspace.tsx'
import { copyText } from './ui.tsx'

interface Props {
  text: string
  interactive: boolean
  notice: (value: string) => void
  sources?: Citation[]
  webSources?: { title: string; url: string }[]
  showSource: (id: string) => void
}
const plugins = [remarkGfm]
const Renderer = memo(function MarkdownText({
  text,
  interactive,
  notice,
  sources,
  webSources,
  showSource,
}: Props) {
  // Only annotate plain prose. Never replace text inside code or a link.
  function cited(children: ReactNode) {
    if ((!sources?.length && !webSources?.length) || !interactive) return children
    return Children.map(children, (child) => {
      if (typeof child !== 'string' || !child.includes('[')) return child
      return child.split(/(\[[1-9]\d{0,2}\])/g).map((part, i) => {
        if (!(i % 2)) return part
        const id = part.slice(1, -1),
          source = sources?.[Number(id) - 1 - (webSources?.length || 0)],
          web = webSources?.[Number(id) - 1]
        if (web)
          return (
            <a
              key={i}
              className="inline-source"
              href={web.url}
              rel="noopener noreferrer"
              target="_blank"
              title={web.title}
              aria-label={'Source ' + id + ', ' + web.title}
            >
              {id}
            </a>
          )
        return source ? (
          <button
            type="button"
            key={i}
            className="inline-source"
            title={source.title}
            aria-label={'Source ' + id + ', ' + source.title}
            onClick={() => showSource(source.id)}
          >
            {id}
          </button>
        ) : (
          part
        )
      })
    })
  }
  return (
    <div className="rich">
      <Markdown
        remarkPlugins={plugins}
        components={{
          a: ({ children, href }) =>
            href && /^https?:\/\//i.test(href) ? (
              <a href={href} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
          img: ({ alt }) => <span>{alt}</span>,
          p: ({ children }) => <p>{cited(children)}</p>,
          li: ({ children, className }) => <li className={className}>{cited(children)}</li>,
          td: ({ children, style }) => <td style={style}>{cited(children)}</td>,
          table: ({ children }) => (
            <div className="table-scroll">
              <table>{children}</table>
            </div>
          ),
          pre: ({ children }) => (
            <div className="code-block">
              {interactive && (
                <div className="code-tools">
                  <button
                    className="text-btn"
                    onClick={(e) =>
                      copyText(e.currentTarget.parentElement?.nextElementSibling?.textContent || '', notice)
                    }
                  >
                    <Copy size={14} />
                    Copy
                  </button>
                </div>
              )}
              <pre>{children}</pre>
            </div>
          ),
        }}
      >
        {text}
      </Markdown>
    </div>
  )
})
export default function RichText({
  text,
  interactive = true,
  sources,
  webSources,
}: {
  text: string
  interactive?: boolean
  sources?: Citation[]
  webSources?: { title: string; url: string }[]
}) {
  const { notice, open } = useApp()
  const showSource = useCallback((id: string) => open({ name: 'source', id }), [open])
  return <Renderer {...{ text, interactive, sources, webSources, showSource, notice }} />
}
