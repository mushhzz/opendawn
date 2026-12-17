import type { Approval, Message } from './app.ts'

/** Ordered links to receipts, never another copy of an MCP payload.
 * Native sources keep their existing [1] numbering. MCP results use [M1]. */
export interface ToolLinks {
  toolResults?: string[]
}

export function linkedToolResults(message: Pick<Message, 'channel'> & ToolLinks, approvals: Approval[]) {
  return (message.toolResults || []).flatMap((id, i) => {
    const a = approvals.find((a) => a.id === id && a.channel === message.channel)
    if (a?.state !== 'approved' || a.action.type !== 'call_tool' || !a.result) return []
    return [
      {
        id,
        number: i + 1,
        tool: a.action.tool,
        connectorId: a.action.connectorId,
        output: a.result.output || a.result.message,
      },
    ]
  })
}
