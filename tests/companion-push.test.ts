import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createECDH, generateKeyPairSync, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { Access, setup } from '../server/companion/access.ts'
import { Notifications } from '../server/companion/notifications.ts'
import { PhoneReviews } from '../server/companion/reviews.ts'
import { validateSubscription } from '../server/companion/web-push.ts'
import { newTask } from '../server/intent.ts'
import { mainId } from '../shared/app.ts'
import type { PhoneAlert } from '../shared/companion.ts'
import { addChannel, appFixture } from './harness.ts'
import { grant, sampleMail } from './companion-fixture.ts'

const minute = 60_000
const contact = 'notifications@example.test'
const endpoint = 'https://web.push.apple.com/' + 'synthetic-fixture'.repeat(4)

async function fixture(t: TestContext) {
  const { store, worker, dir } = await appFixture(t)
  const pushKey = join(dir, '.companion-push.key')
  const access = new Access(store)
  const reviews = new PhoneReviews(worker, access)
  const push = new Notifications(store, access, reviews)
  const unshared = addChannel(store)
  const second = addChannel(store)
  let now = Date.parse('2026-12-17T10:00:00Z')
  t.mock.method(Date, 'now', () => now)
  const tick = (minutes = 1) => (now += minutes * minute)
  store.meta('preferences', { ...store.settings, timezone: 'UTC', quietStart: '23:00', quietEnd: '06:00' })
  access.enable(setup.parse({ ...grant, channels: [mainId, second.id] }))
  const id = access.current!.id
  const calls: { url: string; init: RequestInit }[] = []
  const mock = { respond: async (_init: RequestInit) => new Response(null, { status: 201 }) }
  // No pass-through to the network, even if a provider or URL changes.
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return mock.respond(init)
  })
  function pair() {
    const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
      .publicKey.export({ type: 'spki', format: 'der' })
      .toString('base64url')
    const device = access.pair({ name: 'Synthetic phone', key, code: access.issue(id).code }).id
    const receiver = createECDH('prime256v1')
    const keys = { p256dh: receiver.generateKeys('base64url'), auth: randomBytes(16).toString('base64url') }
    const status = () => access.find(device).device.notifications
    const allow = (alerts: PhoneAlert[], channels = [mainId]) => {
      push.allow({ id, device, channels, alerts, contact, confirm: true })
      return status()!
    }
    const subscribe = (address = endpoint) =>
      push.subscribe(device, {
        type: 'subscribe',
        confirm: true,
        permission: status()!.id,
        subscription: { endpoint: address, keys },
      })
    return { device, receiver, keys, status, allow, subscribe }
  }
  function brief(channel = mainId, internal = false) {
    return store.addMessage({
      channel,
      role: 'assistant',
      text: 'PRIVATE calendar',
      internal,
      brief: { calendar: 'PRIVATE appointment', items: [{ title: 'PRIVATE', detail: 'PRIVATE' }] },
    })
  }
  return { store, worker, access, id, push, pushKey, reviews, pair, calls, mock, tick, brief, second, unshared }
}

test('notification does not contact a provider by default, and uses a signed VAPID token and one encrypted constant record after consent', async (t) => {
  const { store, push, pushKey, pair, calls, tick, brief } = await fixture(t)
  const phone = pair()
  brief()
  await push.check()
  assert.equal(existsSync(pushKey), false)
  assert.equal(calls.length, 0)
  const permission = phone.allow(['briefs'])
  if (process.platform !== 'win32') assert.equal(statSync(pushKey).mode & 0o777, 0o600)
  brief()
  await push.check()
  phone.subscribe()
  await push.check()
  assert.equal(calls.length, 0)
  for (const address of [
    endpoint,
    'https://fcm.googleapis.com/fcm/send/foo:0123456789abcdef',
    'https://updates.push.services.mozilla.com/wpush/v2/' + 'x'.repeat(140) + '==',
  ])
    assert.doesNotThrow(() => validateSubscription({ endpoint: address, keys: phone.keys }))
  tick()
  brief()
  await push.check()
  assert.equal(calls.length, 1)
  const { url, init } = calls[0]
  assert.equal(url, endpoint)
  assert.equal(init.method, 'POST')
  assert.equal(init.redirect, 'error')
  assert.equal(init.credentials, 'omit')
  assert.equal(init.referrerPolicy, 'no-referrer')
  const headers = new Headers(init.headers)
  assert.equal(headers.get('Content-Type'), 'application/octet-stream')
  assert.equal(headers.get('Content-Encoding'), 'aes128gcm')
  assert.equal(headers.get('TTL'), '300')
  const authorization = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(headers.get('authorization')!)
  assert.ok(authorization)
  const [, header, payload, signature, key] = authorization
  assert.equal(key, permission.publicKey)
  assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url').toString()), { typ: 'JWT', alg: 'ES256' })
  assert.deepEqual(JSON.parse(Buffer.from(payload, 'base64url').toString()), {
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 3600,
    sub: 'mailto:' + contact,
  })
  const verify = await crypto.subtle.importKey(
    'raw',
    Buffer.from(key, 'base64url'),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  )
  assert.equal(
    await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      verify,
      Buffer.from(signature, 'base64url'),
      Buffer.from(header + '.' + payload),
    ),
    true,
  )
  // Verify the encrypted record independently with browser Web Crypto.
  const record = Buffer.from(init.body as Uint8Array)
  const salt = record.subarray(0, 16)
  assert.equal(record.readUInt32BE(16), 4096)
  assert.equal(record[20], 65)
  const publicKey = record.subarray(21, 86)
  const secret = phone.receiver.computeSecret(publicKey)
  async function hkdf(raw: Buffer, salt: Buffer, info: Buffer, bits: number) {
    const key = await crypto.subtle.importKey('raw', Uint8Array.from(raw), 'HKDF', false, ['deriveBits'])
    return Buffer.from(
      await crypto.subtle.deriveBits(
        {
          name: 'HKDF',
          hash: 'SHA-256',
          salt: Uint8Array.from(salt),
          info: Uint8Array.from(info),
        },
        key,
        bits,
      ),
    )
  }
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), phone.receiver.getPublicKey(), publicKey])
  const ikm = await hkdf(secret, Buffer.from(phone.keys.auth, 'base64url'), info, 256)
  const contentKey = await hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 128)
  const iv = await hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 96)
  const aes = await crypto.subtle.importKey('raw', contentKey, 'AES-GCM', false, ['decrypt'])
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aes, record.subarray(86))
  assert.equal(Buffer.from(plaintext).toString(), 'opendawn\x02')
  assert.equal(phone.status()?.acceptedAt, Date.now())
  assert.doesNotMatch(JSON.stringify(store.getMeta('companion', {})), /PRIVATE|web\.push|notifications@example/)
  tick()
  await push.check()
  assert.equal(calls.length, 1)
})

test('only fresh visible events in individually selected channels can notify, with coalescing, quiet hours, revocation and expiry', async (t) => {
  const { store, worker, push, pair, calls, tick, brief, id, access, second, unshared } = await fixture(t)
  const one = pair(),
    two = pair()
  one.allow(['tasks'])
  one.subscribe()
  two.allow(['briefs'], [second.id])
  const secondEndpoint = endpoint + 'b'
  two.subscribe(secondEndpoint)
  const task = (channel = mainId) => newTask(store, { channel, text: 'PRIVATE task' }, 'input')
  tick()
  brief()
  brief(second.id, true)
  brief(unshared.id)
  task(second.id)
  task(unshared.id)
  const hidden = task()
  store.patch('tasks', hidden.id, { artifact: 'private' })
  await push.check()
  assert.equal(calls.length, 0)
  tick()
  const current = task()
  task()
  await push.check()
  assert.deepEqual(
    calls.map((c) => c.url),
    [endpoint],
  )
  store.patch('tasks', current.id, { status: 'done' })
  await push.check()
  assert.equal(calls.length, 1)
  tick()
  brief(second.id)
  await push.check()
  assert.deepEqual(
    calls.map((c) => c.url),
    [endpoint, endpoint, secondEndpoint],
  )
  tick()
  await new Notifications(store, access, new PhoneReviews(worker, access)).check()
  assert.equal(calls.length, 3)
  store.patch('tasks', current.id, { title: 'Edited text' })
  await push.check()
  assert.equal(calls.length, 3)
  tick(13 * 60)
  task()
  brief(second.id)
  await push.check()
  assert.equal(calls.length, 3)
  tick(8 * 60)
  await push.check()
  assert.equal(calls.length, 3)
  assert.deepEqual(access.withdraw({ id, scope: 'channel', channel: second.id }), [two.device])
  assert.equal(two.status(), undefined)
  brief(second.id)
  await push.check()
  assert.equal(calls.length, 3)
  tick(31 * 24 * 60)
  task()
  await push.check()
  assert.equal(calls.length, 3)
})

test('corrupt or swapped notification credentials stop delivery before contacting a provider', async (t) => {
  const { push, access, pair, calls, tick, brief } = await fixture(t)
  const one = pair(),
    two = pair()
  for (const phone of [one, two]) {
    phone.allow(['briefs'])
    phone.subscribe(endpoint + phone.device)
  }
  const first = one.status()!
  const second = two.status()!
  access.setNotifications(one.device, first.id, { ...first, envelope: second.envelope })
  access.setNotifications(two.device, second.id, { ...second, envelope: second.envelope!.slice(0, -5) })
  tick()
  brief()
  await push.check()
  for (const phone of [one, two]) {
    assert.equal(phone.status()?.state, 'expired')
    assert.equal(phone.status()?.envelope, undefined)
  }
  assert.equal(calls.length, 0)
})

test('only the chosen phone can get an alert for an active email authorization, even without a workspace revision change', async (t) => {
  const { push, pair, worker, id, reviews, calls, tick } = await fixture(t)
  const one = pair(),
    two = pair()
  for (const phone of [one, two]) {
    phone.allow(['reviews'])
    phone.subscribe(endpoint + phone.device)
  }
  const { draft } = sampleMail(worker, mainId)
  const selection = { id, device: two.device, approval: draft.id, updatedAt: draft.updatedAt }
  const preview = reviews.preview(selection)
  await push.check()
  assert.equal(calls.length, 0)
  reviews.allow({ id, device: two.device, review: preview.review, confirm: true })
  await push.check()
  assert.deepEqual(
    calls.map((c) => c.url),
    [endpoint + two.device],
  )
  tick()
  await push.check()
  assert.equal(calls.length, 1)
  const next = sampleMail(worker, mainId)
  const again = reviews.preview({
    ...selection,
    device: one.device,
    approval: next.draft.id,
    updatedAt: next.draft.updatedAt,
  })
  reviews.allow({ id, device: one.device, review: again.review, confirm: true })
  reviews.revoke({ id, device: one.device, key: reviews.status(one.device)!.summary.key })
  await push.check()
  assert.equal(calls.length, 1)
})

test('transient failures back off and recheck visibility, expired endpoints stop, and delayed responses cannot undo revocation', async (t) => {
  const { store, push, pair, mock, calls, tick, brief } = await fixture(t)
  const phone = pair()
  phone.allow(['briefs'])
  phone.subscribe()
  mock.respond = async () => new Response(null, { status: 503 })
  tick()
  brief()
  await push.check()
  assert.equal(phone.status()?.state, 'retrying')
  await push.check()
  assert.equal(calls.length, 1)
  tick()
  await push.check()
  assert.equal(calls.length, 2)
  tick()
  await push.check()
  assert.equal(calls.length, 2)
  store.patch('channels', mainId, { archived: true })
  tick()
  await push.check()
  assert.equal(calls.length, 2)
  store.patch('channels', mainId, { archived: false })
  mock.respond = async () => new Response(null, { status: 410 })
  brief()
  await push.check()
  assert.equal(phone.status()?.state, 'expired')
  assert.equal(phone.status()?.envelope, undefined)
  tick()
  brief()
  await push.check()
  assert.equal(calls.length, 3)
  push.off(phone.device, phone.status()!.id)
  const grant = phone.allow(['briefs'])
  phone.subscribe()
  const waiting = Promise.withResolvers<Response>()
  mock.respond = () => waiting.promise
  tick()
  brief()
  const request = push.check()
  await push.check()
  assert.equal(calls.length, 4)
  push.off(phone.device, grant.id)
  assert.equal(calls[3].init.signal?.aborted, true)
  waiting.resolve(new Response(null, { status: 201 }))
  await request
  assert.equal(phone.status(), undefined)
})

test('push worker shows a generic alert and opens only its own root without reading the feed or acting on event data', async () => {
  const handlers = new Map<string, (event: object) => void>()
  const shown: string[] = [],
    opened: string[] = []
  let focused = false
  const clients = [{ url: 'https://untrusted.invalid/', focus: () => assert.fail('wrong client') as void }]
  const self = {
    location: { origin: grant.origin },
    registration: {
      showNotification: (...args: unknown[]) => {
        shown.push(JSON.stringify(args))
      },
    },
    clients: { matchAll: () => clients, openWindow: (url: string) => opened.push(url) },
    addEventListener: (type: string, run: (event: object) => void) => handlers.set(type, run),
  }
  const code = readFileSync(new URL('../server/companion/web/notify.js', import.meta.url), 'utf8')
  runInNewContext(code, { self, URL })
  assert.deepEqual([...handlers.keys()], ['push', 'notificationclick'])
  const fake = { PRIVATE: 'https://untrusted.invalid/', action: 'send_email' }
  async function fire(type: string) {
    let work
    handlers.get(type)!({
      data: fake,
      notification: { data: fake, close() {} },
      waitUntil: (pending: unknown) => (work = pending),
    })
    await work
  }
  await fire('push')
  assert.match(shown[0], /OpenDawn/)
  assert.doesNotMatch(shown[0], /PRIVATE|untrusted|action|send_email/i)
  await fire('notificationclick')
  assert.deepEqual(opened, [grant.origin + '/'])
  clients.push({
    url: grant.origin + '/',
    focus() {
      focused = true
    },
  })
  await fire('notificationclick')
  assert.equal(focused, true)
  assert.equal(opened.length, 1)
})
