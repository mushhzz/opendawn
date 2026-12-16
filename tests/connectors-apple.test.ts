import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { chmodSync, existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { Apple } from '../server/connectors/apple.ts'
import { Connectors } from '../server/connectors/index.ts'
import { ConnectionStore } from '../server/connectors/storage.ts'
import { searchOptions } from '../server/connectors/time.ts'
import type { AppleService } from '../shared/connectors.ts'

const check = { skip: process.platform === 'win32', timeout: 6000 }
const port = 54123
type Locator = { socket: string; secret: string; root: string; port: number; pid: number }
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'opendawn-apple-' + 'test-'.repeat(12)))
  const db = new DatabaseSync(':memory:')
  const store = new ConnectionStore(db, dir)
  let changes = 0
  const apple = new Apple(store, dir, () => changes++)
  const locator = join(dir, '.apple-' + port + '.json')
  t.after(() => {
    apple.close()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { dir, db, store, apple, locator, changes: () => changes }
}
async function waitFor(fn: () => boolean) {
  for (let i = 0; i < 100 && !fn(); i++) await wait(5)
  assert.ok(fn())
}

async function open(locator: string) {
  await waitFor(() => existsSync(locator))
  const descriptor = JSON.parse(readFileSync(locator, 'utf8')) as Locator
  const socket = createConnection(descriptor.socket)
  const lines = createInterface({ input: socket })
  const iterator = lines[Symbol.asyncIterator]()
  const read = async () => {
    const next = await iterator.next()
    assert.equal(next.done, false)
    return JSON.parse(next.value)
  }
  const send = (message: object) => socket.write(JSON.stringify(message) + '\n')
  const greeting = await read()
  assert.equal(greeting.type, 'hello')
  const proof = (role: string) =>
    createHmac('sha256', Buffer.from(descriptor.secret, 'base64'))
      .update('opendawn-apple-v1:' + role + ':' + greeting.challenge)
      .digest('hex')
  const pair = async (allowed: AppleService[] = []) => {
    send({ type: 'pair', proof: proof('client') })
    const reply = await read()
    assert.equal(reply.type, 'ready')
    assert.equal(reply.proof, proof('server'))
    send({ type: 'status', allowed })
    return reply.services
  }
  const enable = async (service: AppleService) => {
    const id = randomUUID()
    send({ type: 'enable', service, id })
    const reply = await read()
    assert.equal(reply.id, id)
    assert.equal(reply.type, 'enabled')
    assert.match(reply.connectorId, /^[a-f0-9-]{36}$/)
    return reply.connectorId as string
  }
  return { descriptor, socket, pair, proof, enable, send, read }
}

test(
  'Apple IPC is owner-only, rejects unauthenticated registration and replay, and removes its locator',
  check,
  async (t) => {
    const { dir, apple, locator, store, changes } = fixture(t)
    chmodSync(dir, 0o755)
    apple.serve(port)
    await wait(15)
    assert.equal(existsSync(locator), false)
    chmodSync(dir, 0o700)
    apple.serve(port)
    const untrusted = await open(locator)
    const { descriptor } = untrusted
    assert.equal(descriptor.port, port)
    assert.equal(descriptor.pid, process.pid)
    assert.equal(lstatSync(locator).mode & 0o777, 0o600)
    assert.equal(lstatSync(descriptor.socket).mode & 0o777, 0o600)
    assert.ok(lstatSync(descriptor.socket).isSocket())
    const replay = untrusted.proof('client')
    untrusted.send({ type: 'enable', service: 'calendar', id: randomUUID() })
    await once(untrusted.socket, 'close')
    const next = await open(locator)
    next.send({ type: 'pair', proof: replay })
    await once(next.socket, 'close')
    assert.deepEqual(store.list(), [])
    assert.equal(changes(), 0)
    assert.equal(apple.available, false)
    const host = await open(locator)
    assert.deepEqual(await host.pair(), [])
    await waitFor(() => apple.available)
    const duplicate = createConnection(descriptor.socket)
    duplicate.resume()
    await once(duplicate, 'close')
    assert.equal(apple.available, true)
    host.send({ type: 'enable', id: randomUUID(), service: 'contacts' })
    await once(host.socket, 'close')
    await waitFor(() => !apple.available)
    assert.deepEqual(store.list(), [])
    apple.close()
    assert.equal(existsSync(locator), false)
    assert.equal(existsSync(descriptor.socket), false)
  },
)

test(
  'Apple source metadata, granted-only reads, bounded queries, detail identity and revocation',
  check,
  async (t) => {
    const { dir, apple, locator, store, db } = fixture(t)
    apple.serve(port)
    const host = await open(locator)
    await host.pair()
    const calendar = store.get(await host.enable('calendar'))
    const reminders = store.get(await host.enable('reminders'))
    assert.equal(await host.enable('calendar'), calendar.id)
    assert.equal(store.list().length, 2)
    assert.equal(apple.status(calendar).appleStatus, 'connected')
    assert.deepEqual(calendar.actions, [])
    assert.deepEqual(reminders.sources, ['reminder'])
    const kit = new Connectors(db, dir)
    assert.throws(() =>
      kit.propose({
        type: 'create_event',
        connectorId: calendar.id,
        title: 'No edits',
        start: '2026-02-03',
        end: '2026-02-04',
      }),
    )
    assert.throws(() =>
      kit.propose({ type: 'create_file', connectorId: reminders.id, filename: 'no.md', content: 'blocked' }),
    )
    const options = searchOptions(
      'plan',
      { timeZone: 'Australia/Melbourne', from: '2026-10-04', until: '2036-10-12', limit: 100 },
      false,
    )
    const searching = apple.search(calendar, options)
    const frame = await host.read()
    assert.equal(frame.type, 'search')
    assert.equal(frame.service, 'calendar')
    assert.equal(frame.limit, 50)
    assert.equal(frame.until - frame.from, 730 * 86_400_000)
    assert.equal(new Date(frame.from).toISOString(), '2026-10-03T14:00:00.000Z')
    const event = {
      id: 'first:calendar',
      title: 'Plan reviews',
      start: '2026-10-04',
      end: '2026-10-05',
      list: 'Design',
      text: 'Debrief',
    }
    host.send({ type: 'result', id: frame.id, items: [event], truncated: false })
    const result = await searching
    assert.equal(result.truncated, true)
    assert.equal(result.items[0].date, '2026-10-03T14:00:00.000Z')
    assert.equal(result.items[0].body, undefined)
    assert.equal(result.items[0].allDay, true)
    assert.equal(result.items[0].list, 'Design')
    const selected = apple.detail(calendar, event.id, new AbortController().signal, 'America/New_York')
    const view = await host.read()
    assert.equal(view.type, 'detail')
    assert.equal(view.key, event.id)
    assert.equal(view.timeZone, 'America/New_York')
    host.send({ type: 'result', id: view.id, items: [{ ...event, id: 'second:calendar' }], truncated: false })
    await assert.rejects(selected, /could not load/)
    const all = apple.search(reminders, searchOptions('', { kind: 'reminder' }, true))
    const reminderQuery = await host.read()
    assert.equal(reminderQuery.from, undefined)
    assert.equal(reminderQuery.until, undefined)
    const reminder = { id: 'todo', title: 'Read', updated: Date.now(), text: 'Page one' }
    host.send({ type: 'result', id: reminderQuery.id, items: [reminder], truncated: false })
    assert.equal((await all).items[0].kind, 'reminder')
    const denied = apple.search(reminders, options)
    const pending = await host.read()
    host.send({ type: 'status', allowed: ['calendar'] })
    host.send({ type: 'result', id: pending.id, items: [reminder], truncated: false })
    await assert.rejects(denied, /Privacy/)
    assert.deepEqual(await host.read(), { type: 'cancel', id: pending.id })
    await assert.rejects(apple.search(reminders, options), /Privacy/)
    assert.equal(apple.status(reminders).appleStatus, 'denied')
    apple.forget('reminders')
    assert.deepEqual(await host.read(), { type: 'disable', service: 'reminders' })
    const exported = JSON.stringify([kit.list(), kit.options()])
    assert.equal(exported.includes(host.descriptor.secret), false)
    assert.equal(exported.includes(host.descriptor.socket), false)
    assert.equal(exported.includes(event.title), false)
    host.socket.end()
    await waitFor(() => !apple.available)
    await assert.rejects(apple.search(calendar, options), /Open OpenDawn/)
  },
)

test(
  'Apple cancellation, oversized replies and protocol errors fail closed without provider data in errors',
  check,
  async (t) => {
    const { apple, store, locator } = fixture(t)
    apple.serve(port)
    const host = await open(locator)
    await host.pair()
    const calendar = store.get(await host.enable('calendar'))
    const abort = new AbortController()
    const reading = apple.search(calendar, searchOptions('', { signal: abort.signal }, true))
    const pending = await host.read()
    abort.abort()
    await assert.rejects(reading, { name: 'AbortError' })
    assert.deepEqual(await host.read(), { type: 'cancel', id: pending.id })
    const detail = apple.detail(calendar, 'selected', new AbortController().signal)
    const request = await host.read()
    host.send({ type: 'error', id: request.id, code: 'failed', debug: 'Private item text' })
    await assert.rejects(
      detail,
      (error: Error) => /Open OpenDawn/.test(error.message) && !error.message.includes('Private'),
    )
    await waitFor(() => !apple.available)
    const attached = await open(locator)
    assert.deepEqual(await attached.pair(['calendar']), ['calendar'])
    await waitFor(() => apple.available)
    attached.socket.on('error', () => {})
    attached.socket.write('x'.repeat(1_048_590))
    await waitFor(() => !apple.available)
    assert.equal(apple.status(calendar).appleStatus, 'offline')
  },
)

test(
  'Apple grants remain native, expire with the session and bind each signed single-use review to the displayed destination',
  { skip: process.platform !== 'darwin', timeout: 6000 },
  async (t) => {
    const { dir, db, locator, store } = fixture(t)
    const kit = new Connectors(db, dir)
    kit.serveApple(port)
    try {
      const host = await open(locator)
      await host.pair()
      const connectorId = await host.enable('reminders')
      const calendarId = await host.enable('calendar')
      const action = {
        type: 'create_reminder' as const,
        connectorId,
        title: 'Buy paper',
        due: '2031-08-03',
        timeZone: 'Australia/Melbourne',
      }
      const source = () => kit.list().find((c) => c.id === connectorId)!
      const grant = async (destination?: string) => {
        const id = randomUUID()
        host.send({ type: 'grant', id, connectorId, service: 'reminders', destination })
        const response = await host.read()
        assert.equal(response.type, 'grant')
        assert.equal(response.id, id)
        assert.equal(response.connectorId, connectorId)
        assert.equal(Boolean(response.grant), Boolean(destination))
        return response.grant as string | undefined
      }
      assert.deepEqual(source().actions, [])
      assert.throws(() => kit.propose(action), /unavailable/)
      host.send({
        type: 'grant',
        id: randomUUID(),
        connectorId: calendarId,
        service: 'reminders',
        destination: 'Wrong service',
      })
      const invalid = await host.read()
      assert.equal(invalid.type, 'grant')
      assert.equal(invalid.grant, undefined)
      const target = 'Local · Work'
      const token = await grant(target)
      assert.ok(token)
      assert.deepEqual(source().actions, ['create_reminder'])
      assert.equal(source().appleDestination, target)
      assert.deepEqual(kit.list().find((c) => c.id === calendarId)?.actions, [])
      assert.deepEqual(store.get(connectorId).actions, [])
      const signed = kit.propose(action)
      assert.ok(signed.appleGrant)
      assert.ok(!JSON.stringify([kit.options(), kit.list(), signed]).includes(token))
      for (const changed of [
        { ...signed, appleGrant: 'changed' },
        { ...signed, preview: signed.preview + '!' },
        { ...signed, title: 'Changed title' },
        { ...signed, action: { ...signed.action, title: 'Changed title' } },
      ])
        await assert.rejects(kit.executeApproved(changed, randomUUID()), /action changed/)
      const approval = randomUUID()
      const pending = kit.executeApproved(signed, approval)
      const request = await host.read()
      assert.deepEqual(request, {
        type: 'create',
        id: signed.id,
        service: 'reminders',
        grant: token,
        action,
        preview: signed.preview,
      })
      await assert.rejects(kit.executeApproved(signed, randomUUID()), /already been used/)
      await assert.rejects(kit.executeApproved(kit.propose(action), approval), /already been used/)
      await assert.rejects(kit.executeApproved(kit.propose(action), randomUUID()), /Finish the current/)
      host.send({ type: 'created', id: randomUUID(), code: 'failed' })
      host.send({ type: 'created', id: request.id, code: 'saved' })
      assert.deepEqual(await pending, { message: 'Reminder created in Local · Work.' })
      await assert.rejects(kit.executeApproved(signed, randomUUID()), /already been used/)

      const cancelled = kit.propose(action)
      const rejection = assert.rejects(kit.executeApproved(cancelled, randomUUID()), { code: 'cancelled' })
      assert.equal((await host.read()).id, cancelled.id)
      host.send({ type: 'created', id: cancelled.id, code: 'cancelled' })
      await rejection
      await assert.rejects(kit.executeApproved(cancelled, randomUUID()), /already been used/)

      const before = kit.propose(action)
      await grant()
      assert.deepEqual(source().actions, [])
      await assert.rejects(kit.executeApproved(before, randomUUID()), /access changed/)
      assert.notEqual(await grant(target), token)
      await assert.rejects(kit.executeApproved(before, randomUUID()), /access changed/)

      const waiting = kit.propose(action)
      const failure = assert.rejects(kit.executeApproved(waiting, randomUUID()), /check the Apple app/i)
      assert.equal((await host.read()).id, waiting.id)
      host.send({ type: 'status', allowed: ['calendar'] })
      assert.deepEqual(await host.read(), { type: 'cancel', id: waiting.id })
      await failure
      assert.equal(source().appleStatus, 'denied')
      assert.deepEqual(source().actions, [])

      host.send({ type: 'status', allowed: ['reminders', 'calendar'] })
      await grant(target)
      const detached = kit.propose(action)
      host.socket.destroy()
      await waitFor(() => !kit.options().appleAvailable)
      assert.equal(source().appleStatus, 'offline')
      assert.deepEqual(source().actions, [])
      const rejoined = await open(locator)
      await rejoined.pair(['reminders', 'calendar'])
      await waitFor(() => kit.options().appleAvailable === true)
      assert.deepEqual(source().actions, [])
      await assert.rejects(kit.executeApproved(detached, randomUUID()), /access changed/)
      rejoined.socket.destroy()
    } finally {
      kit.closeApple()
    }
  },
)

test(
  'chat prepares exactly one Apple item through the worker and keeps the native grant out of model input, HTTP and review cards',
  { skip: process.platform !== 'darwin', timeout: 10_000 },
  async (t) => {
    const { application, listen } = await import('../server/app.ts')
    const { mainId } = await import('../shared/app.ts')
    const dir = mkdtempSync(join(tmpdir(), 'opendawn-apple-chat-'))
    const requests: Array<{ prompt: string; schema: unknown }> = []
    let whileDrafting: (() => Promise<void>) | undefined
    const app = await application({
      dir,
      worker: false,
      stream: async function* (request) {
        requests.push({ prompt: request.system + JSON.stringify(request.messages), schema: request.jsonSchema })
        await whileDrafting?.()
        yield JSON.stringify({
          title: 'Buy paper',
          notes: 'Keep receipt',
          due: '2099-12-24',
          start: '2099-12-24T09:15',
          minutes: 30,
          location: 'Library',
          description: 'Bring notes',
          connectorId: 'unexpected',
          content: 'No fallback',
        })
      },
    })
    t.after(async () => {
      await app.close()
      rmSync(dir, { recursive: true, force: true })
    })
    app.store.meta('preferences', { ...app.store.settings, timezone: 'Australia/Melbourne' })
    const origin = await listen(app.server)
    const post = async (path: string, body: unknown) => {
      const response = await fetch(origin + '/api/' + path, {
        method: 'POST',
        headers: { 'X-OpenDawn': '1', 'Content-Type': 'application/json', Origin: origin },
        body: JSON.stringify(body),
      })
      const result = await response.json()
      assert.equal(response.status, 200, JSON.stringify(result))
      return result
    }
    const host = await open(join(dir, '.apple-' + new URL(origin).port + '.json'))
    await host.pair()
    const compose = async (text: string) => {
      const message = await post('messages', { channel: mainId, text })
      for (let i = 0; i < 300; i++) {
        const out = app.store.need('messages', message.id)
        if (out.status === 'error' || out.status === 'done') return out
        await wait(10)
      }
      assert.fail('Chat never produced a review or error.')
    }
    const reminder = 'Create an Apple Reminder to buy paper on 2031-08-03 at 9:15 am.'
    const reminders = await host.enable('reminders')
    const off = await compose(reminder)
    assert.equal(off.status, 'error')
    assert.match(off.error!, /enable creation first/i)
    assert.equal(requests.length, 0)
    assert.equal(app.store.all('approvals').length, 0)
    const grant = async (service: AppleService, connectorId: string, destination: string) => {
      const id = randomUUID()
      host.send({ type: 'grant', service, id, connectorId, destination })
      const answer = await host.read()
      assert.equal(answer.id, id)
      assert.ok(answer.grant)
      return answer.grant as string
    }
    const firstGrant = await grant('reminders', reminders, 'Local · Errands')
    whileDrafting = async () => {
      const id = randomUUID()
      host.send({ type: 'grant', id, service: 'reminders', connectorId: reminders })
      assert.deepEqual(await host.read(), { type: 'grant', id, connectorId: reminders })
    }
    const interrupted = await compose(reminder)
    assert.equal(interrupted.status, 'error')
    assert.match(interrupted.error!, /enable creation first/i)
    assert.equal(requests.length, 1)
    assert.equal(app.store.all('approvals').length, 0)
    whileDrafting = undefined
    const grantA = await grant('reminders', reminders, 'Local · Errands')
    assert.notEqual(grantA, firstGrant)
    const a = await compose(reminder)
    assert.equal(a.status, 'done', a.error)
    const approval = app.store.need('approvals', a.approval!)
    assert.deepEqual(approval.action, {
      type: 'create_reminder',
      connectorId: reminders,
      title: 'Buy paper',
      notes: 'Keep receipt',
      due: '2031-08-03T09:15:00+10:00',
      timeZone: 'Australia/Melbourne',
    })
    assert.equal(approval.state, 'pending')
    assert.deepEqual(Object.keys((requests.at(-1)?.schema as { properties: object }).properties).sort(), [
      'notes',
      'title',
    ])
    const calendar = await host.enable('calendar')
    const grantB = await grant('calendar', calendar, 'Local · Meetings')
    const b = await compose('Create an event in Apple Calendar for 2031-08-03 at 11 am.')
    assert.equal(b.status, 'done', b.error)
    const event = app.store.need('approvals', b.approval!)
    assert.ok(event.action.type === 'create_event')
    assert.equal(event.action.connectorId, calendar)
    assert.equal(event.action.start, '2031-08-03T11:00:00+10:00')
    assert.equal(event.action.end, '2031-08-03T11:30:00+10:00')
    assert.equal(event.action.attendees, undefined)
    assert.equal(event.state, 'pending')
    assert.equal(app.store.all('approvals').length, 2)
    assert.deepEqual(Object.keys((requests.at(-1)?.schema as { properties: object }).properties).sort(), [
      'description',
      'location',
      'minutes',
      'title',
    ])
    const exposed = JSON.stringify([requests, await (await fetch(origin + '/api/state')).json()])
    for (const secret of [
      firstGrant,
      grantA,
      grantB,
      app.store.proposal(approval.id).appleGrant!,
      app.store.proposal(event.id).signature,
    ]) {
      assert.equal(exposed.includes(secret), false)
    }
    const decline = await post('approvals/' + event.id + '/decide', {
      decision: 'decline',
      updatedAt: event.updatedAt,
    })
    assert.equal(decline.state, 'declined')
    const confirmation = post('approvals/' + approval.id + '/decide', {
      decision: 'approve',
      updatedAt: approval.updatedAt,
    })
    const request = await host.read()
    assert.equal(request.type, 'create')
    assert.equal(request.grant, grantA)
    assert.equal(request.preview, approval.preview)
    assert.deepEqual(request.action, approval.action)
    host.send({ type: 'created', id: request.id, code: 'expired' })
    const expired = await confirmation
    assert.equal(expired.state, 'failed')
    assert.match(expired.error, /expired/)
    host.socket.destroy()
  },
)

test(
  'one manual Apple review expires, cancellation and changed grants invalidate it, and the raw receipt stays native',
  check,
  async (t) => {
    const { apple, locator, store } = fixture(t)
    apple.serve(port)
    const host = await open(locator)
    await host.pair()
    const connectorId = await host.enable('reminders')
    const connector = store.get(connectorId)
    const grant = async () => {
      const id = randomUUID()
      host.send({ type: 'grant', id, service: 'reminders', connectorId, destination: 'Local · Errands' })
      const reply = await host.read()
      assert.equal(reply.type, 'grant')
      assert.equal(reply.id, id)
      return reply.grant as string
    }
    const token = await grant()
    const signal = new AbortController().signal
    const nonce = randomUUID()
    const record = {
      id: 'reminder-one',
      title: 'Visit library',
      list: 'Errands',
      text: 'Bring books',
      due: '2027-02-20',
      receipt: { nonce, timeZone: 'Australia/Melbourne', due: '2027-02-20' },
    }
    const respond = async (item: object = record) => {
      const call = await host.read()
      assert.equal(call.type, 'detail')
      assert.equal(call.key, record.id)
      host.send({ type: 'result', id: call.id, items: [item], truncated: false })
    }
    const detail = apple.detail(connector, record.id, signal)
    await respond()
    const source = await detail
    assert.ok(source.appleChange?.revision)
    assert.ok(!JSON.stringify(source).includes(nonce))
    assert.ok(!JSON.stringify(source).includes(token))
    const input = {
      sourceId: store.itemId(source),
      operation: 'delete' as const,
      revision: source.appleChange.revision,
    }
    const review = async () => {
      const pending = apple.reviewChange(input, signal)
      await respond()
      return pending
    }
    const original = await review()
    assert.ok(!JSON.stringify(original).includes(nonce))
    assert.ok(!JSON.stringify(original).includes(token))
    const replaced = await review()
    await assert.rejects(apple.confirmChange(original.id, signal), /expired or was already used/)
    apple.cancelChange(replaced.id)
    await assert.rejects(apple.confirmChange(replaced.id, signal), /expired or was already used/)
    const expired = await review()
    const clock = t.mock.method(Date, 'now', () => expired.expiresAt)
    await assert.rejects(apple.confirmChange(expired.id, signal), /expired or was already used/)
    clock.mock.restore()
    const latest = await review()
    const pending = apple.confirmChange(latest.id, signal)
    const change = await host.read()
    assert.equal(change.type, 'change')
    assert.equal(change.grant, token)
    assert.deepEqual(change.action, { operation: 'delete', receipt: nonce, connectorId })
    assert.equal(change.preview, 'Before\n' + latest.before + '\n\nAfter\n' + latest.after)
    await assert.rejects(apple.confirmChange(latest.id, signal), /expired or was already used/)
    // A reply to a different operation must not mark this change successful.
    host.send({ type: 'created', id: latest.id, code: 'saved' })
    host.send({ type: 'changed', id: latest.id, code: 'cancelled' })
    await assert.rejects(pending, /Cancelled on your Mac/)
    const stale = await review()
    assert.notEqual(await grant(), token)
    await assert.rejects(apple.confirmChange(stale.id, signal), /expired or was already used/)
    const recheck = apple.reviewChange(input, signal)
    await respond()
    await assert.rejects(recheck, /item or its Apple access changed/)
    const ordinary = apple.reviewChange(input, signal)
    await respond({ ...record, receipt: undefined })
    await assert.rejects(ordinary, /item or its Apple access changed/)
    host.socket.destroy()
  },
)
