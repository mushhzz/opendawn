import type { Connector, SearchResult, SourceItem, WorkInput } from '../../shared/connectors.ts'
import { basicItem, check, clip, readJson, record, request, singleLine, snippet, stringValue } from './common.ts'
import { type Search } from './time.ts'
import {
  cleanText,
  collect,
  empty,
  label,
  pageCursor,
  timestamp,
  tokenFor,
  type WorkAuthorization,
  type WorkGrant,
  type WorkPage,
  type WorkSecret,
  type WorkSelection,
} from './work-common.ts'

type Notion = WorkSecret<'notion'>
export const notionVersion = '2026-12-01'
const pagePattern = /^(?:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}|[a-f0-9]{32})$/i
const plainTypes = new Set([
  'paragraph',
  'heading_1',
  'heading_2',
  'heading_3',
  'bulleted_list_item',
  'numbered_list_item',
  'to_do',
  'quote',
  'callout',
  'toggle',
  'code',
])
const normalize = (id: unknown) => stringValue(id).replaceAll('-', '').toLowerCase()
function pageFrom(target: string) {
  const input = singleLine(target, 2048, 'Notion page URL or ID')
  if (pagePattern.test(input)) return normalize(input)
  const invalid = 'Paste a Notion page link or its 32-character page ID.'
  const url = URL.parse(input)
  check(
    url &&
      url.protocol === 'https:' &&
      !url.port &&
      !url.username &&
      !url.password &&
      /^(?:[a-z0-9-]+\.)?notion\.(?:so|site)$/i.test(url.hostname),
    invalid,
  )
  const path = url.pathname.replace(/\/$/, '').split('/').at(-1)!
  const id = pagePattern.test(path) ? path : path.match(/-([a-f0-9]{32})$/i)?.[1]
  check(id, invalid)
  return normalize(id)
}

async function notion(secret: Notion, resource: 'page' | 'blocks', signal?: AbortSignal) {
  const path = resource === 'page' ? 'pages/' + secret.page : 'blocks/' + secret.page + '/children?page_size=100'
  const response = await request(
    'https://api.notion.com/v1/' + path,
    {
      headers: { Authorization: 'Bearer ' + secret.token, 'Notion-Version': notionVersion },
      signal,
    },
    'Notion',
  )
  return readJson(response, 2 * 1024 * 1024)
}

function text(values: unknown) {
  return Array.isArray(values) ? values.map((v) => (record(v) ? stringValue(v.plain_text) : '')).join('') : ''
}

function pageTitle(data: Record<string, unknown>) {
  const properties = record(data.properties) ? Object.values(data.properties) : []
  const title = properties.find((p) => record(p) && p.type === 'title')
  if (record(title) && Array.isArray(title.title)) return label(text(title.title)) || 'Untitled page'
}

/** Notion grants access in its own picker. Pin one visible page locally, without fetching its blocks. */
export async function notionChoices(
  session: WorkAuthorization,
  signal: AbortSignal,
  cursor = '',
): Promise<WorkPage> {
  const data = await readJson(
    await request(
      'https://api.notion.com/v1/search',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + session.token,
          'Notion-Version': notionVersion,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          filter: { property: 'object', value: 'page' },
          page_size: 50,
          ...(cursor && { start_cursor: cursor }),
        }),
        signal,
      },
      'Notion',
    ),
    5 * 1024 * 1024,
  )
  check(
    data.object === 'list' && Array.isArray(data.results) && data.results.length <= 50,
    'Notion returned an invalid list of pages.',
    'provider',
  )
  const choices = data.results.flatMap((row) => {
    if (
      !record(row) ||
      row.object !== 'page' ||
      row.archived ||
      row.in_trash ||
      !pagePattern.test(stringValue(row.id))
    )
      return []
    const title = pageTitle(row)
    return title ? [{ id: normalize(row.id), label: title }] : []
  })
  const next = data.has_more ? pageCursor(data.next_cursor) : ''
  return { choices, next: next ? (s) => notionChoices(session, s, next) : undefined }
}

async function metadata(secret: Notion, signal?: AbortSignal) {
  const data = await notion(secret, 'page', signal)
  check(
    data.object === 'page' && normalize(data.id) === secret.page && !data.archived && !data.in_trash,
    'This Notion page is no longer available. Check the page ID and connection.',
    'missing',
  )
  const title = pageTitle(data)
  check(title, 'Notion did not return the page title. Check content permissions.', 'denied')
  return { title, date: timestamp(data.last_edited_time, 'Notion') }
}

export async function notionGrant(
  input: WorkInput,
  signal: AbortSignal,
  selection?: WorkSelection,
): Promise<WorkGrant<'notion'>> {
  const page = pageFrom(input.target)
  const token =
    selection?.token ?? tokenFor(input.token, /^(?:ntn_|secret_)[A-Za-z0-9_-]{12,}$/, 'Notion integration token')
  const secret: Notion = { kind: 'notion', token, page }
  const { title } = await metadata(secret, signal)
  return { name: 'Notion · ' + clip(title, 95), target: page, secret }
}

/** Only read plain text in the selected page. Never follow child pages, file links, embeds or database rows. */
async function readPage(connector: Connector, secret: Notion, signal?: AbortSignal) {
  const { title, date } = await metadata(secret, signal)
  const data = await notion(secret, 'blocks', signal)
  check(
    data.object === 'list' && Array.isArray(data.results) && data.results.length <= 100,
    'Notion returned an invalid block list.',
    'provider',
  )
  let truncated = data.has_more === true
  const lines: string[] = []
  for (const block of data.results) {
    if (!record(block) || block.in_trash || block.archived) continue
    check(
      record(block.parent) && block.parent.type === 'page_id' && normalize(block.parent.page_id) === secret.page,
      'Notion returned content outside this page.',
      'denied',
    )
    const kind = stringValue(block.type)
    const content = block[kind]
    if (block.has_children === true || (!plainTypes.has(kind) && kind !== 'divider')) truncated = true
    if (!plainTypes.has(kind) || !record(content)) continue
    const value = text(content.rich_text).trim()
    if (value) lines.push((kind === 'to_do' ? (content.checked ? '[x] ' : '[ ] ') : '') + value)
  }
  const plain = lines.join('\n')
  const body = cleanText(plain)
  truncated ||= plain.length > 16_384
  const item: SourceItem = {
    ...basicItem(connector, 'page', secret.page),
    title,
    date,
    body,
    snippet: snippet(body),
    url: 'https://www.notion.so/' + secret.page,
  }
  return { item, truncated }
}

export async function notionSearch(connector: Connector, secret: Notion, search: Search): Promise<SearchResult> {
  const { item, truncated } = await readPage(connector, secret, search.signal)
  const result = empty()
  // Opening the selected page in Sources should show the page even when it predates a recent brief.
  const direct =
    search.connectorId === connector.id &&
    !search.background &&
    search.from === undefined &&
    search.until === undefined
  collect(result, item, direct ? { ...search, recent: false } : search)
  result.truncated = truncated
  return result
}

export async function notionDetail(connector: Connector, secret: Notion, key: string, signal: AbortSignal) {
  check(key === secret.page, 'Invalid Notion page reference.')
  return (await readPage(connector, secret, signal)).item
}
