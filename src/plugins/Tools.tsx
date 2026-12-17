import { CaretDown, PlugsConnected } from '@phosphor-icons/react'
import type { Message } from '../../shared/app.ts'
import { linkedToolResults, type ToolLinks } from '../../shared/tools.ts'
import { useApp } from '../workspace.tsx'
import './Tools.css'

/** Render only plain text from an approved receipt. No new provider request. */
export function ToolResults({ message }: { message: Message & ToolLinks }) {
  const { data } = useApp()
  return linkedToolResults(message, data.approvals).map(({ id, number, tool, output, connectorId }) => {
    const service = data.connectors.find((c) => c.id === connectorId)?.name
    const label = (service ? service + ' · ' : '') + tool
    return (
      <details key={id} className="brief-more tool-receipt">
        <summary>
          <PlugsConnected size={15} />
          <span title={label}>
            [M{number}] {label}
          </span>
          <CaretDown size={13} />
        </summary>
        <pre className="selectable" dir="auto" tabIndex={0} aria-label={'Approved result for ' + label}>
          {output}
        </pre>
      </details>
    )
  })
}
