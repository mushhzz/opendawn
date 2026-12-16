import type { Connector, SearchResult, SourceItem, WorkInput } from '../../shared/connectors.ts'
import {
  basicItem,
  check,
  ConnectorError,
  readBody,
  readJson,
  record,
  request,
  singleLine,
  snippet,
} from './common.ts'
import { bounds, type Search } from './time.ts'
import {
  cleanText,
  collect,
  empty,
  label,
  timestamp,
  tokenFor,
  type WorkGrant,
  type WorkSecret,
} from './work-common.ts'

type GitHub = WorkSecret<'github'>

const origin = 'https://api.github.com/repos/'
const repoPattern = /^(?:https:\/\/github\.com\/)?([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[a-z0-9_.-]{1,100})\/?$/i
function headers(token?: string) {
  return {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2026-03-10',
    'User-Agent': 'OpenDawn',
    ...(token && { Authorization: 'Bearer ' + token }),
  }
}
async function repository(repo: string, token?: string, signal?: AbortSignal) {
  const result = await readJson(await request(origin + repo, { headers: headers(token), signal }, 'GitHub'))
  const id = result.id
  const name = result.full_name
  check(
    typeof id === 'number' &&
      Number.isSafeInteger(id) &&
      id > 0 &&
      typeof name === 'string' &&
      name.toLowerCase() === repo.toLowerCase(),
    'The repository identity changed. Check its name and reconnect GitHub.',
    'denied',
  )
  return { id, name }
}

export async function githubGrant(input: WorkInput, signal: AbortSignal): Promise<WorkGrant<'github'>> {
  const repo = singleLine(input.target, 220, 'GitHub repository').match(repoPattern)?.[1]
  check(repo && !/\/\.\.?$/.test(repo), 'Enter a repository in owner/repository format or paste its GitHub URL.')
  const token = input.token
    ? tokenFor(input.token, /^github_pat_[A-Za-z0-9_]{16,}$/, 'fine-grained GitHub token')
    : undefined
  const { id, name } = await repository(repo, token, signal)
  // Reading metadata alone does not imply permission to see issues.
  const response = await request(
    origin + name + '/issues?state=all&per_page=1',
    { headers: headers(token), signal },
    'GitHub',
  )
  await readIssues(response)
  return { name: 'GitHub · ' + name, target: name, secret: { kind: 'github', token, repo: name, repoId: id } }
}

async function verify(secret: GitHub, signal?: AbortSignal) {
  const { id } = await repository(secret.repo, secret.token, signal)
  check(
    id === secret.repoId,
    'The repository at this address changed. Disconnect it and check its owner.',
    'denied',
  )
}

async function readIssues(response: Response): Promise<unknown[]> {
  const body = await readBody(response, 5 * 1024 * 1024)
  let data: unknown
  try {
    data = JSON.parse(body)
  } catch {
    /* Never include provider text in errors. */
  }
  check(Array.isArray(data) && data.length <= 50, 'GitHub returned an invalid list of issues.', 'provider')
  return data
}

function issue(connector: Connector, secret: GitHub, row: unknown): SourceItem {
  const invalid = 'GitHub returned an unexpected issue. Refresh the source and try again.'
  check(record(row), invalid, 'provider')
  const { id, number, title, state, repository_url } = row
  check(
    typeof id === 'number' &&
      Number.isSafeInteger(id) &&
      id > 0 &&
      typeof number === 'number' &&
      Number.isSafeInteger(number) &&
      number > 0 &&
      (state === 'open' || state === 'closed') &&
      typeof repository_url === 'string' &&
      repository_url.toLowerCase() === (origin + secret.repo).toLowerCase() &&
      label(title),
    invalid,
    'provider',
  )
  const pr = record(row.pull_request)
  const labels = (Array.isArray(row.labels) ? row.labels : [])
    .slice(0, 8)
    .map((i) => label(record(i) ? i.name : i, 48))
    .filter(Boolean)
  const description = cleanText(row.body)
  const info = [state, ...(row.draft === true ? ['draft'] : []), ...labels].join(' · ')
  return {
    ...basicItem(connector, 'issue', String(number) + ':' + id),
    title: (pr ? 'PR' : 'Issue') + ' #' + number + ' · ' + label(title),
    snippet: snippet(info + (description ? ' — ' + description : '')),
    body: [info, description].filter(Boolean).join('\n\n'),
    from: record(row.user) ? label(row.user.login, 80) || undefined : undefined,
    date: timestamp(row.updated_at, 'GitHub'),
    url: 'https://github.com/' + secret.repo + (pr ? '/pull/' : '/issues/') + number,
  }
}

/** Fetch recent issue/PR text in a pinned repository. Never send free-form query terms to GitHub. */
export async function githubSearch(connector: Connector, secret: GitHub, search: Search): Promise<SearchResult> {
  await verify(secret, search.signal)
  const result = empty()
  const exact = search.query.match(/^#([1-9]\d{0,10})$/)?.[1]
  if (exact) {
    try {
      const item = await byNumber(connector, secret, exact, search.signal)
      collect(result, item, search)
    } catch (error) {
      if (!(error instanceof ConnectorError && error.code === 'missing')) throw error
    }
    return result
  }
  const { from } = bounds(search, 'issue')
  const perPage = 50
  for (let page = 1; page <= 2; page++) {
    const params = new URLSearchParams({
      state: 'all',
      sort: 'updated',
      direction: 'desc',
      per_page: String(perPage),
      page: String(page),
    })
    if (from !== undefined) params.set('since', new Date(from - 1).toISOString())
    const response = await request(
      origin + secret.repo + '/issues?' + params,
      { headers: headers(secret.token), signal: search.signal },
      'GitHub',
    )
    const records = await readIssues(response)
    for (const record of records) collect(result, issue(connector, secret, record), search)
    const more = response.headers.has('Link')
      ? /rel="next"/i.test(response.headers.get('Link')!)
      : records.length >= perPage
    if (!more) break
    if (page === 2 || result.items.length >= search.limit) {
      result.truncated = true
      break
    }
  }
  return result
}

export async function githubDetail(connector: Connector, secret: GitHub, key: string, signal: AbortSignal) {
  const number = key.match(/^(\d{1,16}):\d{1,16}$/)?.[1]
  check(number, 'Invalid GitHub issue reference.')
  await verify(secret, signal)
  const item = await byNumber(connector, secret, number, signal)
  check(item.id === key, 'The original issue is no longer available. Refresh GitHub sources.', 'missing')
  return item
}

async function byNumber(connector: Connector, secret: GitHub, number: string, signal?: AbortSignal) {
  const data = await readJson(
    await request(
      origin + secret.repo + '/issues/' + number,
      { headers: headers(secret.token), signal },
      'GitHub',
    ),
  )
  const item = issue(connector, secret, data)
  check(item.id.startsWith(number + ':'), 'GitHub returned a different issue.', 'provider')
  return item
}
