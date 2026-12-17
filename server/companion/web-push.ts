import {
  createCipheriv,
  createDecipheriv,
  createECDH,
  ECDH,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
} from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Command } from './access.ts'

export type Subscription = Extract<Command, { type: 'subscribe' }>['subscription']
interface Credentials {
  contact: string
  privateKey: string
  subscription?: Subscription
}

// The phone cannot direct the server to arbitrary URLs. Match the whole
// canonical endpoint, including the provider's push path, on every dispatch.
const endpoints = [
  /^https:\/\/fcm\.googleapis\.com\/(?:fcm\/send|wp)\/[A-Za-z0-9_:-]{16,}$/,
  /^https:\/\/web\.push\.apple\.com\/[A-Za-z0-9_-]{16,}={0,2}$/,
  /^https:\/\/updates\.push\.services\.mozilla\.com\/wpush\/v[12]\/[A-Za-z0-9_-]{16,}={0,2}$/,
]
export function validateSubscription({ endpoint, keys }: Subscription) {
  const publicKey = Buffer.from(keys.p256dh, 'base64url')
  const auth = Buffer.from(keys.auth, 'base64url')
  if (
    endpoint.length > 2048 ||
    !endpoints.some((pattern) => pattern.test(endpoint)) ||
    auth.length !== 16 ||
    auth.toString('base64url') !== keys.auth ||
    publicKey.length !== 65 ||
    publicKey[0] !== 4 ||
    ECDH.convertKey(publicKey, 'prime256v1', undefined, 'base64url', 'uncompressed') !== keys.p256dh
  )
    throw new Error('Unsupported browser subscription.')
  return { publicKey, auth }
}

// Use a separate local key and bind each credential envelope to its workspace,
// pairing and notification permission. No file is created before explicit opt-in.
function encryptionKey(dir: string, create: boolean) {
  const path = join(dir, '.companion-push.key')
  if (create) {
    try {
      writeFileSync(path, randomBytes(32), { mode: 0o600, flag: 'wx' })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = fstatSync(fd)
    if (
      !info.isFile() ||
      info.size !== 32 ||
      info.nlink !== 1 ||
      (process.platform !== 'win32' && (info.mode & 0o077) !== 0)
    )
      throw new Error('Invalid push key.')
    return readFileSync(fd)
  } finally {
    closeSync(fd)
  }
}

export function seal(dir: string, binding: string, data: Credentials) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(dir, !data.subscription), iv)
  cipher.setAAD(Buffer.from(binding))
  const body = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url')
}

export function unseal(dir: string, binding: string, envelope: string): Credentials {
  const data = Buffer.from(envelope, 'base64url')
  const cipher = createDecipheriv('aes-256-gcm', encryptionKey(dir, false), data.subarray(0, 12))
  cipher.setAAD(Buffer.from(binding))
  cipher.setAuthTag(data.subarray(12, 28))
  return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString())
}

export function vapidKeys() {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const { x, y } = pair.publicKey.export({ format: 'jwk' })
  return {
    publicKey: Buffer.concat([Buffer.of(4), Buffer.from(x!, 'base64url'), Buffer.from(y!, 'base64url')]).toString(
      'base64url',
    ),
    privateKey: pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url'),
  }
}

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')

// RFC 8292. One VAPID identity per permission. Never use the tailnet origin,
// workspace address or a connected account as a default subject.
function authorization(keys: Credentials, publicKey: string, endpoint: string) {
  const token =
    encode({ typ: 'JWT', alg: 'ES256' }) +
    '.' +
    encode({
      aud: new URL(endpoint).origin,
      exp: Math.floor(Date.now() / 1000) + 3600,
      sub: 'mailto:' + keys.contact,
    })
  const signature = sign('sha256', Buffer.from(token), {
    key: Buffer.from(keys.privateKey, 'base64url'),
    format: 'der',
    type: 'pkcs8',
    dsaEncoding: 'ieee-p1363',
  })
  return 'vapid t=' + token + '.' + signature.toString('base64url') + ', k=' + publicKey
}

// RFC 8291 section 3.4 and RFC 8188. One final aes128gcm record. Only a
// constant wake-up marker can enter this function, never an event or URL.
function encryptedMarker(subscription: Subscription) {
  const { publicKey: receiver, auth } = validateSubscription(subscription)
  const sender = createECDH('prime256v1')
  const publicKey = sender.generateKeys()
  const salt = randomBytes(16)
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), receiver, publicKey])
  const ikm = hkdfSync('sha256', sender.computeSecret(receiver), auth, info, 32)
  const key = hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16)
  const nonce = hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12)
  const cipher = createCipheriv('aes-128-gcm', key, Buffer.from(nonce))
  const ciphertext = Buffer.concat([cipher.update('opendawn\x02'), cipher.final(), cipher.getAuthTag()])
  const header = Buffer.alloc(5)
  header.writeUInt32BE(4096)
  header[4] = publicKey.length
  return Buffer.concat([salt, header, publicKey, ciphertext])
}

export async function deliver(keys: Credentials, publicKey: string, signal: AbortSignal) {
  const subscription = keys.subscription
  if (!subscription) throw new Error('Missing subscription.')
  const body = encryptedMarker(subscription)
  const response = await fetch(subscription.endpoint, {
    method: 'POST',
    headers: {
      Authorization: authorization(keys, publicKey, subscription.endpoint),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '300',
      Urgency: 'normal',
    },
    body,
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    redirect: 'error',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  })
  void response.body?.cancel().catch(() => {})
  return response.status
}
