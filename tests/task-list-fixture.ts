import { mainId as channel } from '../shared/app.ts'
import type { Connector, SourceItem } from '../shared/connectors.ts'
import { citation } from '../server/context.ts'
import { newTask } from '../server/intent.ts'
import { hash, revision, thread } from '../server/proactive/assess.ts'
import type { Store } from '../server/store.ts'

export const mailAccount: Connector = {
  id: 'fixtures',
  name: 'Fixture inbox',
  kind: 'google',
  google: { services: ['gmail'] },
  createdAt: '2026-01-01',
  sources: ['mail'],
  actions: [],
}

export function suggestedTask(s: Store, n: number, now = Date.now()) {
  const title =
    ['Approve the Oriole artwork', 'Choose the Cedar print finish', 'Confirm the Alpine booking'][n - 1] ||
    'Check delivery ' + n
  const row: SourceItem = {
    id: 'mail-' + n,
    connectorId: mailAccount.id,
    kind: 'mail',
    threadId: 'thread-' + n,
    title,
    snippet: 'Can you confirm the details for order ' + n + '?',
    date: new Date(now - n * 60_000).toISOString(),
    source: 'Fixture inbox',
    from: 'Casey <casey@example.org>',
  }
  const t = newTask(
    s,
    { channel, text: 'Draft a reply to this email for my review.', sourceId: row.id },
    'suggested',
  )
  const key = thread(row)
  const task = s.patch('tasks', t.id, {
    title,
    priority: n === 1,
    summary: row.snippet,
    due: '2030-06-' + String(n).padStart(2, '0'),
    finding: {
      kind: 'request',
      managed: true,
      sources: [citation(row)],
      observedAt: Date.parse(row.date),
      evidence: [{ thread: key, revision: revision(row) }],
      threads: [key],
      revision: hash(revision(row)),
    },
  })
  return { task, row }
}
