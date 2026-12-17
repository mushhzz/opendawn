import type { ModelRequest } from '../shared/providers.ts'
import { malformedChoice } from './providers/wire.ts'
import type { Store } from './store.ts'
import type { Stream } from './worker.ts'

const refusal = (text: string) => /^(?:none|no change|\{\s*\})[.!]?$/i.test(text.trim())

/** Choose the arguments for one already-scoped local operation. Only a
 * missing or unreadable packet can switch formats, at most once. A refusal,
 * loss of access, or a completed proposal (including a wrong ID) is final.
 * Never make a second attempt to execute an operation. */
export async function chooseArguments(
  s: Store,
  stream: Stream,
  signal: AbortSignal,
  request: ModelRequest,
  instructions: string,
  current: () => boolean,
  structuredFirst = false,
) {
  const tool = request.tools?.[0]
  if (!tool || request.tools?.length !== 1 || tool.call !== undefined) return
  const { definition } = tool
  for (const json of [structuredFirst, !structuredFirst]) {
    signal.throwIfAborted()
    if (!current()) return
    // Don't publish partially received native arguments, even if an adapter
    // assigns a call before discovering a second packet or a truncated stream.
    const attempt: ModelRequest = json
      ? {
          ...request,
          tools: undefined,
          responseFormat: 'json',
          jsonSchema: { ...definition.parameters, required: [] },
          system:
            instructions +
            ' Return only the JSON arguments matching this schema, or {} for no change. ' +
            JSON.stringify(definition.parameters),
        }
      : { ...request, tools: [{ definition }] }
    let output = ''
    const started = Date.now()
    try {
      for await (const chunk of stream(attempt)) {
        signal.throwIfAborted()
        output += chunk
        if (output.length > 4096) return
      }
      signal.throwIfAborted()
      if (!current() || refusal(output)) return
      if (json) {
        try {
          tool.call = JSON.parse(output)
        } catch {
          continue
        }
      } else {
        const call = attempt.tools![0].call
        if (call === undefined) continue
        tool.call = call
      }
      return
    } catch (error) {
      signal.throwIfAborted()
      if (!malformedChoice(error)) {
        if (json !== structuredFirst) return
        throw error
      }
    } finally {
      s.countUsage(
        request.config,
        attempt.system.length + attempt.messages.reduce((n, m) => n + m.content.length, 0),
        output.length + JSON.stringify(attempt.tools?.[0].call ?? {}).length,
        Date.now() - started,
      )
    }
  }
}
