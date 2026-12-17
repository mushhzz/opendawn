import type { Connector, McpTool } from '../shared/connectors.ts'
import { hostedMcp } from '../shared/mcp-catalog.ts'

// A quoted example, an inline code block or a URL is not a destination.
export function requestText(text: string) {
  return text.replace(/“[^”]*”|"[^"]*"|`[^`]*`|https?:\/\/\S+|^>.*$/gim, ' ').trim()
}
function mentions(text: string, name: string) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp('(?:^|[^\\p{L}\\p{N}_])' + escaped + '(?![\\p{L}\\p{N}_])', 'iu').test(text)
}

function hostsMentioned(text: string) {
  return hostedMcp.filter((p) => mentions(text, p.name))
}

/** A server can have a user-defined name. An exact account label has
 * priority over a general provider reference which can match many accounts. */
function namedServers(text: string, list: Connector[]) {
  const servers = list.filter((c) => c.kind === 'mcp')
  const providers = hostsMentioned(text)
  const named = servers.filter((c) => mentions(text, c.name))
  const specific = named.filter((c) => !providers.some((p) => p.name.toLowerCase() === c.name.toLowerCase()))
  if (specific.length)
    return specific.filter((c) => !specific.some((v) => v.name.length > c.name.length && mentions(v.name, c.name)))
  return servers.filter(
    (c) => named.includes(c) || providers.some((p) => c.oauth && c.origin === new URL(p.url).origin),
  )
}

export type PluginScope = { kind: 'slack' | 'mcp'; ids: string[]; missing?: string }

export const noProposal =
  /\b(?:don['’]?t|do not|never|avoid|without using|hypothetical(?:ly)?|pretend|examples?|mock|suppose|what if|how (?:do|would|can|should) i|explain|describe|tutorial|guide|instead of)\b/i

/** Bind a typed turn to user-specified destinations before normal email,
 * task and document routing. The model cannot choose another account. */
export function pluginScope(input: string, list: Connector[]): PluginScope | undefined {
  if (input.length > 6000) return
  const text = requestText(input)
  if (
    !text ||
    noProposal.test(text) ||
    /^(?:please )?(?:remember|forget|remind me|tell me about|teach me)\b/i.test(text) ||
    /\b(?:every (?:\d+|day|week|month|hour)|weekly|daily|monthly|hourly|routine|background work)\b/i.test(text)
  )
    return
  if (
    /\bslack\b/i.test(text) &&
    /\b(?:send|post|draft|write|compose|tell|notify|announce|share|say|message\s+#)\b/i.test(text) &&
    !/\b(?:e-?mail|inbox|find|search|latest|summari[sz]e|read|what did|who|when did)\b/i.test(text)
  ) {
    const targets = new Set(
      [...text.matchAll(/(?:^|\s)#([\p{L}\p{N}_.-]+)/gu)].map((m) => '#' + m[1].replace(/\.$/, '').toLowerCase()),
    )
    const matches = list.filter(
      (c) =>
        c.kind === 'slack' &&
        c.work?.slackPosting &&
        targets.has(c.work.slackPosting.channel.toLowerCase()) &&
        c.actions.includes('send_slack_message'),
    )
    const exact = matches.filter((c) => mentions(text, c.name))
    const supported = targets.size === 1 && !/\b(?:dm|direct message|privately)\b/i.test(text)
    return { kind: 'slack', ids: supported ? (exact.length ? exact : matches).map((c) => c.id) : [] }
  }
  const named = namedServers(text, list)
  // A destination named by the user must not fall through to a local
  // task, an email draft or another service when it has no account yet.
  if (!named.length) {
    const targets = hostsMentioned(text).filter((p) =>
      new RegExp('\\b(?:from|in|on|into|to|via|using|my|our)\\s+(?:my |our )?' + p.name + '\\b', 'i').test(text),
    )
    if (targets.length !== 1) return
    const p = targets[0]
    // Keep the existing direct Notion reader and one-off Stripe report.
    if (p.id === 'notion' && !/\bmcp\b/i.test(text)) return
    if (p.id === 'stripe' && /\binvoices?\b/i.test(text) && !/\bmcp\b/i.test(text)) return
    return { kind: 'mcp', ids: [], missing: p.id }
  }
  if (/\bnotion\b/i.test(text) && list.some((c) => c.kind === 'notion') && !/\bmcp\b/i.test(text)) return
  return { kind: 'mcp', ids: named.map((c) => c.id) }
}

export function scopedServers(input: string, list: Connector[]) {
  const text = requestText(input)
  const named = namedServers(text, list)
  if (named.length || hostsMentioned(text).length) return named
  return list.filter((c) => c.kind === 'mcp' && c.actions.includes('call_tool'))
}

// Rank complete definitions within a bounded prompt. An exact tool name
// takes precedence even when the provider returns it on the last page.
export function relevantTools(text: string, tools: McpTool[]) {
  const plain = requestText(text)
  const identifiers = new Set(plain.toLowerCase().match(/[a-z0-9_]+(?:[.-][a-z0-9_]+)*/g))
  const namesTool = /\btool\b/i.test(plain)
  const explicit = tools.filter(
    (t) => identifiers.has(t.name.toLowerCase()) && (/[_.-]/.test(t.name) || namesTool),
  )
  if (explicit.length) tools = explicit
  const terms = (value: string) =>
    new Set((value.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []).map((w) => w.replace(/s$/, '')))
  const query = terms(plain)
  const hits = (value: string) => [...terms(value)].filter((w) => query.has(w)).length
  const ranked = tools
    .map((t) => ({ t, score: 4 * hits(t.name) + hits(t.description) }))
    .sort((a, b) => b.score - a.score)
  const result: McpTool[] = []
  let budget = 12_000
  for (const { t } of ranked) {
    const tool = { ...t, description: t.description.slice(0, 300) }
    const size = JSON.stringify(tool).length
    if (size > budget) continue
    result.push(tool)
    budget -= size
    if (result.length === 10) break
  }
  return result
}
