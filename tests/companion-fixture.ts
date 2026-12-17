import { createServer as netServer } from 'node:net'
import { request } from 'node:http'
import { once } from 'node:events'
import { application, listen } from '../server/app.ts'
import type { Stream, Worker } from '../server/worker.ts'
import { ConnectionStore } from '../server/connectors/storage.ts'
import { prepare } from '../server/reviews.ts'
import { createGoal } from '../server/goals/state.ts'
import { newTask } from '../server/intent.ts'
import { writeArtifact } from '../server/files.ts'
import { entity, type Store } from '../server/store.ts'
import type { Artifact } from '../shared/app.ts'
import type { GoalCard } from '../shared/goals.ts'

export const ownerLogin = 'test-user@example.test'
export const httpsHost = 'desk.example-test.ts.net:8443'
export const privateOrigin = 'https://' + httpsHost
export const sampleDraft = {
  type: 'send_email' as const,
  connectorId: 'synthetic-gmail',
  to: ['alex@example.test', 'jo@example.test'],
  cc: ['lee@example.test'],
  subject: 'Travel details',
  body: 'Meet by the gate.\n<img src="https://invalid.example/">',
}

/** A real signed proposal and a synthetic Gmail account. Tests intercept the
 * provider boundary before granting a decision. No OAuth or live mailbox. */
export function sampleMail(worker: Worker, channel: string, linked = false) {
  const s = worker.store
  if (!worker.kit.list().some((a) => a.id === sampleDraft.connectorId)) {
    new ConnectionStore(s.db, s.dir).insert(
      {
        kind: 'google',
        id: sampleDraft.connectorId,
        name: 'sender@example.test',
        sources: ['mail'],
        actions: ['send_email'],
        google: { services: ['gmail'], sendMail: true },
        createdAt: new Date().toISOString(),
      },
      {
        kind: 'google',
        sub: 'test-only',
        accessToken: 'synthetic',
        refreshToken: 'synthetic',
        expires: Date.now() + 3600_000,
      },
    )
  }
  const compose = { channel, text: 'Draft a note about travel.', intent: 'email' as const }
  const task = linked ? newTask(s, compose, 'input') : undefined
  const input = task && s.addMessage({ channel, task: task.id, role: 'user', text: compose.text })
  const draft = prepare(s, worker.kit, channel, task?.id, sampleDraft)
  const card = s.addMessage({
    channel,
    task: task?.id,
    role: 'assistant',
    text: 'Review this draft.',
    approval: draft.id,
  })
  if (task)
    s.put('jobs', {
      ...entity(),
      model: s.settings.model,
      state: 'finished',
      mode: 'action',
      compose,
      task: task.id,
      input: input?.id,
      output: card.id,
    })
  return { draft, task, card }
}
export const grant = {
  origin: privateOrigin,
  login: ownerLogin,
  channels: ['everything'],
  saveTasks: true,
  model: 'qwen3.5:4b',
  confirm: true,
}

export function sampleGoal(s: Store, channel: string, title = 'Prepare the garden workshop') {
  const compose = { channel, text: 'PRIVATE objective text', intent: 'goal' as const }
  const input = s.addMessage({ channel, role: 'user', text: compose.text })
  const task = newTask(s, compose, 'working')
  const output = createGoal(s, compose, input, task)
  const card: GoalCard = {
    ...output.goal!,
    title,
    phase: 'running',
    detail: 'PRIVATE technical details',
    steps: [
      {
        kind: 'analysis',
        instruction: 'PRIVATE instructions',
        status: 'done',
        attempts: 1,
        result: 'PRIVATE analysis',
      },
      {
        kind: 'document',
        instruction: 'PRIVATE brief',
        status: 'working',
        attempts: 1,
        note: 'PRIVATE working copy',
      },
      { kind: 'check', instruction: 'PRIVATE review criteria', status: 'pending', attempts: 0 },
    ],
  }
  const job = s.jobForMessage(output.id)!
  s.patch('jobs', job.id, { state: 'running' })
  s.patch('messages', output.id, { goal: card, status: 'writing', activity: 'PRIVATE activity' })
  return { id: output.id, input, task, card, job }
}
export function sampleReport(s: Store, channel: string) {
  const compose = { channel, text: 'PRIVATE document request', kind: 'document' as const }
  const task = newTask(s, compose, 'review')
  const input = s.addMessage({ channel, task: task.id, role: 'user', text: compose.text })
  const file = writeArtifact(
    s,
    { title: 'Workshop plan', kind: 'document', channel, task: task.id },
    '# Saturday workshop\n\nBring seedlings, gloves and a [spare watering can](https://example.test/PRIVATE).\n\n<!-- PRIVATE comment -->\n- Welcome volunteers\n- Water the beds',
    'opendawn',
  )
  const message = s.addMessage({
    channel,
    task: task.id,
    role: 'assistant',
    text: 'PRIVATE result caption',
    artifact: file.id,
  })
  s.patch('tasks', task.id, { artifact: file.id })
  s.put('jobs', {
    ...entity(),
    model: s.settings.model,
    state: 'finished',
    mode: 'artifact',
    compose,
    input: input.id,
    output: message.id,
    task: task.id,
  })
  return { file, message, task }
}
export const selection = ({ id, channel, version }: Artifact) => ({ id, channel, version })
export const serveHeaders = {
  host: httpsHost,
  'x-forwarded-host': httpsHost,
  'x-forwarded-proto': 'https',
  'x-forwarded-for': '100.101.102.103',
  'tailscale-user-login': ownerLogin,
  'tailscale-headers-info': 'https://tailscale.com/s/serve-headers',
}

/** A random local-only gateway for each disposable test workspace. */
export async function reserve() {
  const listener = netServer()
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const address = listener.address()
  if (!address || typeof address === 'string') throw Error('Unable to bind test phone port.')
  return { port: address.port, release: () => new Promise<void>((resolve) => listener.close(() => resolve())) }
}

export async function startPhone(
  dir: string,
  options: { port?: number; clientRoot?: string; stream?: Stream } = {},
) {
  let port = options.port
  if (!port) {
    const reservation = await reserve()
    port = reservation.port
    await reservation.release()
  }
  const prev = process.env.OPENDAWN_COMPANION_PORT
  process.env.OPENDAWN_COMPANION_PORT = String(port)
  let instance: Awaited<ReturnType<typeof application>>
  try {
    instance = await application({
      dir,
      dev: process.env.OPENDAWN_COMPANION_DEV === '1',
      clientRoot: options.clientRoot || 'public',
      worker: false,
      stream:
        options.stream ||
        async function* () {
          yield 'Paired local reply.'
        },
    })
  } finally {
    if (prev === undefined) delete process.env.OPENDAWN_COMPANION_PORT
    else process.env.OPENDAWN_COMPANION_PORT = prev
  }
  const host = await listen(instance.server)
  const owner = (path = '', body?: unknown, headers?: Record<string, string>) =>
    fetch(host + '/api/companion' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        'Content-Type': 'application/json',
        'X-OpenDawn': '1',
        'X-OpenDawn-Workspace': instance.store.workspaceId,
        Origin: host,
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    })
  return { ...instance, port, host, owner }
}

export function throughProxy(
  port: number,
  path: string,
  payload?: string,
  custom: Record<string, string | undefined> = {},
  method = payload === undefined ? 'GET' : 'POST',
) {
  // No DNS lookup, Serve change or Internet connection. Emulate the exact
  // HTTP request Serve would send once it terminates HTTPS for a paired user.
  return new Promise<{ status: number; bytes: Buffer; headers: Record<string, string> }>((resolve, reject) => {
    const headers: Record<string, string | undefined> = {
      ...serveHeaders,
      ...(payload !== undefined
        ? {
            'content-type': 'application/json',
            'x-opendawn-phone': '1',
            'sec-fetch-site': 'same-origin',
            origin: privateOrigin,
          }
        : {}),
      ...custom,
    }
    for (const key of Object.keys(headers)) if (headers[key] === undefined) delete headers[key]
    const req = request(
      { hostname: '127.0.0.1', port, path, method, headers, agent: false, timeout: 6000 },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
        res.on('error', reject)
        res.on('end', () =>
          resolve({
            status: res.statusCode || 500,
            bytes: Buffer.concat(chunks),
            headers: res.headers as Record<string, string>,
          }),
        )
      },
    )
    req.on('timeout', () => req.destroy(new Error('Phone fixture timeout.')))
    req.on('error', reject)
    req.end(payload)
  })
}
