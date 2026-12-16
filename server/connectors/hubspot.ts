import type { Connector, SearchResult, SourceItem, WorkInput } from '../../shared/connectors.ts'
import { basicItem, check, clip, readJson, record, request, singleLine, snippet, stringValue } from './common.ts'
import type { Search } from './time.ts'
import {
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

type HubSpot = WorkSecret<'hubspot'>
type Target = Pick<HubSpot, 'portal' | 'object' | 'id'>
const fields = {
  '0-2': ['name', 'domain', 'industry', 'city', 'country'],
  '0-3': ['dealname', 'dealstage', 'pipeline', 'closedate'],
} as const
const objects = 'https://api.hubapi.com/crm/objects/2026-09/'

/** Use only the identity in a CRM link. API requests never use its host, query or fragment. */
function parseLink(value: string): (Target & { url: string }) | undefined {
  const match =
    /^https:\/\/(app(?:-[a-z]{2}\d{1,2})?\.hubspot\.com)\/contacts\/([1-9]\d{0,19})\/(record\/0-[23]|company|deal)\/([1-9]\d{0,19})\/?(?:[?#].*)?$/i.exec(
      value,
    )
  if (!match) return
  const [, host, portal, type, id] = match
  const object = /^(?:company|record\/0-2)$/i.test(type) ? '0-2' : '0-3'
  return {
    portal,
    object,
    id,
    url: 'https://' + host.toLowerCase() + '/contacts/' + portal + '/record/' + object + '/' + id,
  }
}
function reference(target: Target) {
  return [target.portal, target.object, target.id].join(':')
}
async function readRecord(secret: HubSpot, signal?: AbortSignal) {
  const company = secret.object === '0-2'
  const params = new URLSearchParams({ properties: fields[secret.object].join(','), archived: 'false' })
  const endpoint = objects + (company ? 'companies' : 'deals') + '/' + secret.id
  const data = await readJson(
    await request(
      endpoint + '?' + params,
      {
        headers: { Authorization: 'Bearer ' + secret.token },
        signal,
      },
      'HubSpot',
    ),
    128 * 1024,
  )
  const target = parseLink(stringValue(data.url))
  // Record IDs alone are not unique across HubSpot accounts or CRM object types.
  check(
    target && reference(target) === reference(secret) && data.id === secret.id && data.archived === false,
    'HubSpot could not verify the account and record. Check the link and access.',
    'denied',
  )
  const p = data.properties
  check(record(p), 'HubSpot did not return the selected properties. Check read access.', 'denied')
  const title = label(company ? p.name : p.dealname)
  check(title, 'HubSpot did not return a name for this record.', 'missing')
  const values = company
    ? ([
        ['Domain', p.domain],
        ['Industry', p.industry],
        ['City', p.city],
        ['Country', p.country],
      ] as const)
    : ([
        ['Stage ID', p.dealstage],
        ['Pipeline ID', p.pipeline],
        ['Close date', p.closedate],
      ] as const)
  const lines = [(company ? 'Company' : 'Deal') + ' #' + secret.id + ' · ' + title]
  for (const [name, value] of values) {
    const text = label(value, 128)
    if (text) lines.push(name + ' · ' + text)
  }
  return {
    title,
    date: timestamp(data.updatedAt, 'HubSpot'),
    url: target.url,
    body: lines.join('\n'),
    snippet: snippet(lines.join(' · ')),
  }
}

/** The OAuth picker requests only names. The selected record is rechecked against the token's account. */
export async function hubspotChoices(
  session: WorkAuthorization,
  signal: AbortSignal,
  after = '',
): Promise<WorkPage> {
  const company = session.oauth.access === 'company'
  const field = company ? 'name' : 'dealname'
  const params = new URLSearchParams({
    limit: '100',
    archived: 'false',
    properties: field,
    ...(after && { after }),
  })
  const endpoint = objects + (company ? 'companies' : 'deals') + '?' + params
  const data = await readJson(
    await request(
      endpoint,
      {
        headers: { Authorization: 'Bearer ' + session.token },
        signal,
      },
      'HubSpot',
    ),
    2 * 1024 * 1024,
  )
  check(
    Array.isArray(data.results) && data.results.length <= 100,
    'HubSpot returned an invalid record list.',
    'provider',
  )
  const choices = data.results.flatMap((row) => {
    if (!record(row) || row.archived || !record(row.properties) || !/^[1-9]\d{0,19}$/.test(stringValue(row.id)))
      return []
    const name = label(row.properties[field])
    return name ? [{ id: stringValue(row.id), label: name }] : []
  })
  const next = record(data.paging) && record(data.paging.next) ? pageCursor(data.paging.next.after) : ''
  return { choices, next: next ? (s) => hubspotChoices(session, s, next) : undefined }
}

export async function hubspotGrant(
  input: WorkInput,
  signal: AbortSignal,
  selection?: WorkSelection,
): Promise<WorkGrant<'hubspot'>> {
  const target: Target | undefined = selection
    ? {
        portal: selection.oauth.subject,
        object: selection.oauth.access === 'company' ? '0-2' : '0-3',
        id: selection.choice.id,
      }
    : parseLink(singleLine(input.target, 2048, 'HubSpot company or deal link'))
  check(target, 'Paste a HubSpot company or deal record link from your browser.')
  const token =
    selection?.token ?? tokenFor(input.token, /^pat-[a-z]{2}\d{1,2}-[A-Za-z0-9-]{16,}$/, 'HubSpot service key')
  const { portal, object, id } = target
  const secret: HubSpot = { kind: 'hubspot', portal, object, id, token }
  const { title } = await readRecord(secret, signal)
  return {
    name: 'HubSpot · ' + clip(title, 94),
    target: (object === '0-2' ? 'Company' : 'Deal') + ' #' + id + ' · Account ' + portal,
    secret,
  }
}

export function includesHubspot(secret: HubSpot, search: Search) {
  if (search.hubspotType && search.hubspotType !== (secret.object === '0-2' ? 'company' : 'deal')) return false
  return !/^#\d+$/.test(search.query) || search.query === '#' + secret.id
}

export async function hubspotSearch(connector: Connector, secret: HubSpot, search: Search): Promise<SearchResult> {
  const result = empty()
  if (!includesHubspot(secret, search)) return result
  const item = await hubspotDetail(connector, secret, reference(secret), search.signal)
  // Show a pinned record on explicit browse even when it has not changed during the recent window.
  const direct =
    search.connectorId === connector.id &&
    !search.background &&
    search.from === undefined &&
    search.until === undefined
  collect(result, item, direct ? { ...search, recent: false } : search)
  return result
}

export async function hubspotDetail(
  connector: Connector,
  secret: HubSpot,
  key: string,
  signal?: AbortSignal,
): Promise<SourceItem> {
  check(key === reference(secret), 'Invalid HubSpot record reference.')
  return { ...basicItem(connector, 'record', key), ...(await readRecord(secret, signal)) }
}
