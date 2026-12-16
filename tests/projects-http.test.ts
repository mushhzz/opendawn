import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { application, listen } from '../server/app.ts'
import type { Channel, Message, Workspace } from '../shared/app.ts'
import type { ModelRequest } from '../shared/providers.ts'
import type { ProjectInfo, ProjectListing, ProjectProposal } from '../shared/projects.ts'

interface ProjectPanel {
  project?: ProjectInfo
  listing?: ProjectListing
  reviews: ProjectProposal[]
}

test('a session chat sends only selected project sources and writes only after a matching review', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'opendawn-http-project-'))
  const source = join(folder, 'source')
  mkdirSync(source)
  const path = join(source, 'hello.ts')
  writeFileSync(path, 'export const greeting = "original-text"\n')
  writeFileSync(join(source, 'other.ts'), 'export const detail = "unselected-text"\n')
  const calls: ModelRequest[] = []
  const instance = await application({
    dir: join(folder, 'data'),
    worker: false,
    stream: async function* (request) {
      calls.push(request)
      yield JSON.stringify({
        summary: 'Update the greeting and add a note',
        files: [
          { path: 'hello.ts', content: 'export const greeting = "edited-text"\n' },
          { path: 'notes.md', content: '# Changes\n' },
        ],
      })
    },
  })
  t.after(async () => {
    try {
      await instance.close()
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
  const origin = await listen(instance.server)
  async function api<T>(route: string, method = 'GET', body?: unknown, status = 200): Promise<T> {
    const response = await fetch(origin + '/api/' + route, {
      method,
      headers: { Origin: origin, 'x-opendawn': '1', 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    const text = await response.text()
    assert.equal(response.status, status, text)
    return JSON.parse(text || 'null')
  }
  const channel = await api<Channel>('channels', 'POST', { kind: 'session', title: 'Example', path: source })
  const project = 'projects/' + channel.id
  const listing = await api<ProjectPanel>(project)
  assert.deepEqual(listing.project?.selected, [])
  assert.deepEqual(
    listing.listing?.files.map((file) => file.path),
    ['hello.ts', 'other.ts'],
  )
  await api(project, 'PUT', { paths: ['hello.ts'] })
  const message = await api<Message>('messages', 'POST', {
    channel: channel.id,
    text: 'Edit hello.ts and add a brief release note.',
  })
  const state = await api<Workspace>('state')
  const output = state.messages.find((item) => item.id === message.id)
  assert.equal(output?.status, 'done', output?.error)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].responseFormat, 'json')
  assert.ok(calls[0].jsonSchema)
  const prompt = JSON.stringify(calls[0].messages)
  assert.match(prompt, /original-text/)
  assert.doesNotMatch(prompt, /unselected-text/)
  assert.ok(!prompt.includes(source))
  const panel = await api<ProjectPanel>(project)
  assert.equal(panel.reviews.length, 1)
  const [review] = panel.reviews
  assert.equal(review.id, output?.projectReview)
  assert.equal(review.message, message.id)
  assert.equal(review.state, 'pending')
  assert.equal(readFileSync(path, 'utf8'), 'export const greeting = "original-text"\n')
  const decide = project + '/decide'
  await api(decide, 'POST', { proposal: review.id, paths: ['other.ts'] }, 400)
  const result = await api<ProjectProposal>(decide, 'POST', { proposal: review.id, paths: ['hello.ts'] })
  assert.equal(result.state, 'partial')
  assert.equal(readFileSync(path, 'utf8'), 'export const greeting = "edited-text"\n')
  assert.ok(!existsSync(join(source, 'notes.md')))
  await api(decide, 'POST', { proposal: review.id, paths: ['notes.md'] }, 409)
  await api('channels/' + channel.id, 'DELETE', undefined, 204)
  assert.deepEqual((await api<ProjectPanel>(project)).reviews, [])
  assert.ok(existsSync(path))
})
