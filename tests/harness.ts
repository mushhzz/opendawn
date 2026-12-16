import { type TestContext } from 'node:test'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { Store, entity, type Job } from '../server/store.ts'
import { mainId, type Channel, type Compose } from '../shared/app.ts'
import type { Stream } from '../server/worker.ts'
import type { ModelRequest } from '../shared/providers.ts'

export function folder(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'opendawn-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
export function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'opendawn-test-'))
  const store = new Store(dir)
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return store
}
export async function appFixture(t: TestContext, stream?: Stream) {
  const dir = mkdtempSync(join(tmpdir(), 'opendawn-test-'))
  const calls: ModelRequest[] = []
  const { application } = await import('../server/app.ts')
  const app = await application({
    dir,
    worker: false,
    stream: async function* (request) {
      calls.push(request)
      if (stream) yield* stream(request)
      else yield 'A local response.'
    },
  })
  t.after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { ...app, dir, calls }
}
export function addChannel(s: Store, kind: Channel['kind'] = 'channel', title = 'Work') {
  return s.put('channels', {
    ...entity(),
    kind,
    title,
    icon: 'hash',
    instructions: '',
    archived: false,
    pinned: false,
    lastRead: 0,
    color: 'green',
  })
}
export function job(s: Store, text: string, mode: Job['mode'] = 'answer', options: Partial<Compose> = {}): Job {
  const compose = { channel: mainId, text, ...options }
  const input = s.addMessage({ channel: compose.channel, role: 'user', text, task: compose.task })
  const output = s.addMessage({
    channel: compose.channel,
    role: 'assistant',
    text: '',
    status: 'queued',
    task: compose.task,
  })
  return {
    ...entity(),
    input: input.id,
    output: output.id,
    state: 'queued',
    compose,
    model: s.settings.model,
    mode,
    task: compose.task,
  }
}
export async function idle(s: Store, timeout = 5000) {
  const before = Date.now()
  while (s.all('jobs').some((j) => j.state === 'running' || j.state === 'queued')) {
    if (Date.now() - before > timeout) throw new Error('Worker did not become idle in time')
    await delay(5)
  }
}
