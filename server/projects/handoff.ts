import { createHash } from 'node:crypto'
import type { Channel, Compose } from '../../shared/app.ts'
import type { ProjectContext, ProjectHandoffContext, ProjectHandoffLink } from '../../shared/projects.ts'
import type { Store } from '../store.ts'
import { check } from './files.ts'
import type { Projects } from './index.ts'

type Handoff =
  { status: 'missing' | 'ambiguous' | 'empty'; target: string } | { status: 'ready'; link: ProjectHandoffLink }

const key = (name: string) => name.trim().normalize('NFC').toLowerCase().replace(/\s+/g, ' ')
const quotes = /^(?:"([^"\n]+)"|“([^”\n]+)”|'([^'\n]+)'|‘([^’\n]+)’|\[([^\]\n]+)\])(?=$|[\s,:–—-])/
const delimiter =
  /(?:[ \t]*[:,–—][ \t]*|[ \t]+-[ \t]+|[ \t]*\n|[ \t]+(?:to|that|saying|with the message)\b:?[ \t]*)/i
const session =
  /^(?:(?:the|my|our)\s+)?(?:(?:(?:claude\s+)?code|coding|codex|cowork|project)\s+)?session\b(?:\s+(?:named|called|for)\b)?/i
const suffix =
  /^(?:(?:the|my|our)\s+)?(.{1,164}?)\s+((?:(?:claude\s+)?code|coding|codex|cowork|project)\s+)?session(?=$|[\s,:–—.!?])/i

/** Parse only a direct request. Keep casing, punctuation and line breaks in
 * the proposed message. In particular, never guess a session by substring. */
export function parseHandoff(raw: string, channels: Channel[]): Handoff | undefined {
  const command = raw
    .trim()
    .replace(/^(?:(?:hey )?opendawn[, ]+|please |(?:will|can|would|could) you |i(?:'d|’d) like you to )+/i, '')
    .match(/^(tell|ask|send\s+(?:(?:an?|the)\s+)?(?:update|message)\s+to)\s+([\s\S]+)$/i)
  if (!command) return
  const send = /^send/i.test(command[1])
  const rest = command[2].trim()
  const prefix = session.exec(rest)
  let end = prefix ? null : suffix.exec(rest)
  // Do not mistake a reference inside the message itself for the recipient,
  // e.g. "Send an update to Garden: the session has moved to Thursday."
  if (end && delimiter.test(end[1]) && quotes.exec(end[1])?.[0] !== end[1]) end = null
  if (!prefix && !end && !send) return
  const input = end ? end[1].trim() : rest.slice(prefix?.[0].length ?? 0).trimStart()
  const quote = quotes.exec(input)
  const explicit = !!(prefix || end?.[2] || quote?.[0].startsWith('['))
  let target = input,
    message = ''
  if (quote || end) {
    if (quote && (!end || quote[0] === input)) target = quote.slice(1).find(Boolean)!
    const after = end ? rest.slice(end[0].length) : input.slice(quote![0].length)
    const split = delimiter.exec(after)
    message = (split?.index === 0 ? after.slice(split[0].length) : after).trim()
  } else {
    const split = delimiter.exec(input.slice(0, 192))
    if (split) {
      target = input.slice(0, split.index).trim()
      message = input.slice(split.index + split[0].length).trim()
    } else target = input.replace(/[.!?]+$/, '')
  }
  if (prefix && /^(?:to|that|saying)\b/i.test(input)) target = ''
  const matches = channels.filter((c) => c.kind === 'session' && key(c.title) === key(target))
  if (!matches.length && !explicit) return
  const active = matches.filter((c) => !c.archived)
  if (!active.length) return { status: 'missing', target: target.slice(0, 160) }
  if (active.length !== 1) return { status: 'ambiguous', target }
  if (!message || /^[.!?]+$/.test(message)) return { status: 'empty', target }
  const { id, title } = active[0]
  return { status: 'ready', link: { type: 'handoff', id, title, text: message } }
}

const unavailable = 'This coding session is no longer available. Choose an active session.'
const changed = 'The session, model or selected files changed. Review the message again before sending.'

/** Hash the same snapshot used by the worker. Only relative paths and
 * display labels leave the server. No prior turns or file contents. */
function reviewed(s: Store, projects: Projects, id: string) {
  const channel = s.get('channels', id)
  check(channel?.kind === 'session' && !channel.archived, unavailable, 409)
  const project = projects.get(id)
  check(project, 'Connect a project to this coding session first.', 409)
  const snapshot = projects.context(id)
  const { provider, model } = s.settings.model
  const guard = createHash('sha256')
    .update(
      JSON.stringify([
        id,
        channel.title,
        channel.instructions,
        provider,
        model,
        snapshot.projectId,
        snapshot.files.map(({ path, sha256 }) => [path, sha256]),
      ]),
    )
    .digest('hex')
  const preview: ProjectHandoffContext = {
    channel: id,
    title: channel.title,
    project: project.name,
    selected: snapshot.files.map((file) => file.path),
    model: { provider, model },
    guard,
  }
  return { snapshot, preview }
}

export function handoffContext(s: Store, projects: Projects, id: string): ProjectHandoffContext {
  return reviewed(s, projects, id).preview
}

export function assertQueuedHandoff(s: Store, projects: Projects, channel: string, guard: string): ProjectContext {
  const { preview, snapshot } = reviewed(s, projects, channel)
  check(preview.guard === guard, changed, 409)
  return snapshot
}

export function assertHandoff(s: Store, projects: Projects, c: Compose): void {
  const draft = c.handoff
  check(draft && c.idempotencyKey === draft.message, 'Review this handoff before sending it.', 409)
  check(
    c.text.trim() &&
      c.text.length <= 20_000 &&
      Object.entries(c).every(
        ([name, value]) => value === undefined || ['text', 'channel', 'idempotencyKey', 'handoff'].includes(name),
      ),
    'A coding session handoff can include only your reviewed message.',
  )
  const source = s.get('messages', draft.message)
  const origin = source && s.get('channels', source.channel)
  const link = source?.link
  check(
    source?.role === 'assistant' &&
      source.command &&
      source.status === 'done' &&
      !source.task &&
      !source.internal &&
      origin &&
      !origin.archived &&
      (origin.kind === 'main' || origin.kind === 'channel') &&
      link?.type === 'handoff' &&
      link.id === c.channel &&
      !link.sent,
    'This handoff is unavailable or was already delivered.',
    409,
  )
  check(
    s.get('channels', c.channel)?.title === link.title,
    'This session was renamed. Start a new handoff using its current name.',
    409,
  )
  assertQueuedHandoff(s, projects, c.channel, draft.guard)
}
