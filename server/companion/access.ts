import {
  createHash,
  createPublicKey,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
  verify,
} from 'node:crypto'
import { z } from 'zod'
import type { PhoneAccess, PhoneCode, PhoneDevice, PhoneSettings } from '../../shared/companion.ts'
import type { Channel } from '../../shared/app.ts'
import { AppError, type Store } from '../store.ts'
import { reviewResult, type ResultGrant } from './work.ts'
import type { NotificationGrant } from './notifications.ts'

const metadata = 'companion'
const day = 24 * 60 * 60 * 1000
const codeLife = 5 * 60_000
const challengeLife = 45_000
const maxDevices = 5
const id = z.string().uuid()
const channelId = z.string().min(1).max(100)
const base64 = z.string().regex(/^[a-zA-Z0-9_-]+$/)
export const choice = z.object({ id, channel: channelId, version: z.number().int().positive() }).strict()
const approvedResult = choice.extend({ stamp: base64.length(43) }).strict()
const origin = z
  .string()
  .max(190)
  .transform((s) => s.trim().toLowerCase().replace(/\/$/, ''))
  .refine((value) => {
    const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
    return new RegExp('^https://' + label + '\\.' + label + '\\.ts\\.net(?::8443)?$').test(value)
  }, 'Use your private https://device.tailnet.ts.net address, optionally with port 8443.')
export const setup = z
  .object({
    origin,
    login: z
      .string()
      .trim()
      .max(180)
      .regex(/^[a-z0-9][a-z0-9._@+-]{0,179}$/i, 'Enter your exact Tailscale login.'),
    channels: z.array(channelId).min(1).max(12),
    model: z.string().trim().min(1).max(250).optional(),
    saveTasks: z.boolean(),
    goals: z.literal(true).optional(),
    results: z.array(approvedResult).min(1).max(8).optional(),
    confirm: z.literal(true),
  })
  .strict()
export const action = z.object({ id }).strict()
export const revoke = action.extend({ device: id }).strict()
export const mailPreview = revoke.extend({ approval: id, updatedAt: z.number().int().positive() }).strict()
export const mailGrant = revoke.extend({ review: id, confirm: z.literal(true) }).strict()
export const mailRevoke = revoke.extend({ key: id }).strict()
export const notifications = revoke
  .extend({
    channels: z.array(channelId).min(1).max(12),
    alerts: z
      .array(z.enum(['briefs', 'tasks', 'reviews']))
      .min(1)
      .max(3),
    contact: z.string().trim().email().max(254),
    confirm: z.literal(true),
  })
  .strict()
export const notificationsOff = revoke.extend({ permission: id }).strict()
export const withdraw = z.discriminatedUnion('scope', [
  action.extend({ scope: z.literal('channel'), channel: channelId }).strict(),
  action.extend({ scope: z.literal('goals') }).strict(),
  action.extend({ scope: z.literal('result'), result: id }).strict(),
])
export const pairing = z
  .object({
    code: z.string().regex(/^\d{8}$/),
    key: base64.length(122),
    name: z
      .string()
      .trim()
      .min(1)
      .max(45)
      .regex(/^[^\p{Cc}\p{Cf}]+$/u),
  })
  .strict()
export const identify = z.object({ device: id }).strict()
export const signed = identify
  .extend({
    nonce: base64.length(43),
    proof: base64.length(86),
    payload: z.string().min(2).max(4500),
  })
  .strict()
const write = z.object({
  channel: channelId,
  text: z
    .string()
    .trim()
    .min(1)
    .max(1600)
    .refine((s) => !s.includes('\0')),
  request: id,
})
export const command = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('feed'),
      channel: channelId.optional(),
      since: base64.length(43).optional(),
      work: z.object({ result: id.optional() }).strict().optional(),
    })
    .strict(),
  z.object({ type: z.literal('disconnect') }).strict(),
  z.strictObject({ type: z.literal('reviewMail'), key: id }),
  z.strictObject({
    type: z.literal('decideMail'),
    key: id,
    ticket: id,
    decision: z.enum(['approve', 'decline']),
    confirm: z.literal(true),
  }),
  z.strictObject({
    type: z.literal('subscribe'),
    permission: id,
    confirm: z.literal(true),
    subscription: z.strictObject({
      endpoint: z.string().max(2048),
      keys: z.strictObject({ p256dh: base64.length(87), auth: base64.length(22) }),
    }),
  }),
  z.strictObject({ type: z.literal('unsubscribe'), permission: id }),
  write.extend({ type: z.literal('ask') }).strict(),
  write.extend({ type: z.literal('save') }).strict(),
  z.object({ type: z.literal('stop'), output: id }).strict(),
])
export type Command = z.infer<typeof command>

export interface Device extends PhoneDevice {
  notifications?: NotificationGrant
  publicKey: string
  receipts: { request: string; digest: string; at: number }[]
}
export interface Registration extends PhoneAccess {
  id: string
  workspace: string
  devices: Device[]
  results?: ResultGrant[]
}

export function registration(store: Store): Registration | undefined {
  const current = store.getMeta<Registration | undefined>(metadata, undefined)
  return current?.workspace === store.workspaceId ? current : undefined
}

export function shareable(s: Store, channel?: Channel): channel is Channel {
  if (!channel || channel.archived || !['main', 'channel'].includes(channel.kind)) return false
  if (!channel.parent) return true
  const parent = s.get('channels', channel.parent)
  return parent?.kind === 'group' && !parent.archived
}

export function sharedChannels(store: Store, current: Registration) {
  return current.channels
    .map((id) => store.get('channels', id))
    .filter((c) => shareable(store, c))
    .map(({ id, title }) => ({ id, title }))
}

export function allowedChannel(store: Store, current: Registration, channel: string) {
  if (!current.channels.includes(channel) || !shareable(store, store.get('channels', channel)))
    throw new AppError('Choose a shared channel.', 403)
}

export function localModel(store: Store, current: Registration) {
  const model = store.settings.model
  return model.provider === 'ollama' && current.model && current.model === model.model ? model : undefined
}
const digest = (s: string) => createHash('sha256').update(s).digest()
export const unpaired = () => new AppError('Pair this phone again from your computer.', 401)
const noPairing = () => new AppError('That code is incorrect or expired. Check the code on your computer.', 401)
const changed = () => new AppError('Phone access has changed. Reopen Computers to refresh.', 409)

export function deviceInfo({ id, name, added, expires, notifications }: PhoneDevice): PhoneDevice {
  const info: PhoneDevice = { id, name, added, expires }
  if (notifications) {
    const { id, channels, alerts, state, acceptedAt } = notifications
    info.notifications = { id, channels, alerts, state, acceptedAt }
  }
  return info
}

/** Keep authorization and replay protection on this side of the gateway.
 * Pairing codes, challenges and one-time mail decisions never survive a restart. */
export class Access {
  private store: Store
  private pending?: { id: string; hash: Buffer; access: string; expires: number; remaining: number }
  private nonces = new Map<string, { device: string; expires: number }>()
  constructor(store: Store) {
    this.store = store
  }
  get current() {
    return registration(this.store)
  }

  checked(expected: string) {
    const current = this.current
    if (!current || current.id !== expected) throw changed()
    return current
  }

  review(input: z.infer<typeof choice>) {
    if (this.current || !shareable(this.store, this.store.get('channels', input.channel))) throw changed()
    const review = reviewResult(this.store, input)
    if (!review)
      throw new AppError('Choose a current text or table result without private sources or attached files.', 409)
    return review
  }

  enable(input: z.infer<typeof setup>) {
    if (this.current) throw changed()
    if (
      new Set(input.channels).size !== input.channels.length ||
      input.channels.some((id) => !shareable(this.store, this.store.get('channels', id)))
    )
      throw changed()
    const chosen = this.store.settings.model
    if (input.model && (chosen.provider !== 'ollama' || chosen.model !== input.model))
      throw new AppError('Select the same local Ollama model in Settings and try again.', 409)
    const seen = new Set<string>()
    const results = input.results?.map((pick) => {
      if (!input.channels.includes(pick.channel) || seen.has(pick.id)) throw changed()
      seen.add(pick.id)
      const reviewed = this.review(pick)
      if (pick.stamp !== reviewed.choice.stamp)
        throw new AppError('This result changed. Review its phone preview again.', 409)
      return { ...reviewed.choice, key: randomUUID(), source: reviewed.source }
    })
    const next: Registration = {
      id: randomUUID(),
      workspace: this.store.workspaceId,
      origin: input.origin,
      login: input.login,
      channels: input.channels,
      model: input.model,
      saveTasks: input.saveTasks,
      goals: input.goals,
      results,
      devices: [],
    }
    this.clear()
    this.store.meta(metadata, next)
  }

  /** The common sharing grant may only shrink. Notifications and individual
   * mail decisions are separate permissions bound to one paired device. */
  withdraw(input: z.infer<typeof withdraw>) {
    const current = this.checked(input.id)
    const affected: string[] = []
    if (input.scope === 'channel') {
      if (!current.channels.includes(input.channel) || current.channels.length === 1) throw changed()
      current.channels = current.channels.filter((id) => id !== input.channel)
      current.results = current.results?.filter((item) => item.channel !== input.channel)
      if (!current.results?.length) delete current.results
      for (const device of current.devices) {
        const grant = device.notifications
        if (!grant?.channels.includes(input.channel)) continue
        affected.push(device.id)
        grant.channels = grant.channels.filter((id) => id !== input.channel)
        if (!grant.channels.length) delete device.notifications
      }
    } else if (input.scope === 'goals') {
      if (current.goals !== true) throw changed()
      delete current.goals
    } else {
      if (!current.results?.some((result) => result.id === input.result)) throw changed()
      current.results = current.results.filter((result) => result.id !== input.result)
      if (!current.results.length) delete current.results
    }
    // Outstanding signatures are still checked against the narrowed grant.
    this.pending = undefined
    this.store.atomic(() => {
      this.store.meta(metadata, current)
      if (input.scope === 'channel') {
        for (const job of this.store.liveJobs()) {
          if (job.phone && job.compose.channel === input.channel) this.store.stopJob(job)
        }
      }
    })
    return affected
  }

  disable(expected: string) {
    this.checked(expected)
    this.clear()
    this.store.atomic(() => {
      this.store.meta(metadata, null)
      this.stop()
    })
  }

  clear() {
    this.pending = undefined
    this.nonces.clear()
  }

  status(port: number, listening: boolean): PhoneSettings {
    const current = this.current
    if (!current) return { port, listening: false, devices: [] }
    const { id, origin, login, channels, model, saveTasks, goals } = current
    const results = current.results?.map(({ id, channel, version }) => ({ id, channel, version }))
    const pending = this.pending
    return {
      port,
      listening,
      access: { id, origin, login, channels, model, saveTasks, goals, results },
      devices: current.devices.filter((d) => d.expires > Date.now()).map(deviceInfo),
      pending:
        pending && pending.access === current.id && pending.expires > Date.now()
          ? { id: pending.id, expires: pending.expires }
          : undefined,
    }
  }

  issue(expected: string): PhoneCode {
    const current = this.checked(expected)
    const now = Date.now()
    if (current.devices.filter((d) => d.expires > now).length >= maxDevices)
      throw new AppError('Remove a phone before pairing another one.', 409)
    if (!sharedChannels(this.store, current).length)
      throw new AppError('No shared channel is available. Turn off phone access and choose another.', 409)
    const code = randomInt(100_000_000).toString().padStart(8, '0')
    const id = randomUUID(),
      expires = now + codeLife
    this.pending = { id, access: expected, hash: digest(code), remaining: 5, expires }
    return { id, code, expires }
  }

  cancel(id: string) {
    if (this.pending?.id !== id) throw changed()
    this.pending = undefined
  }

  pair(input: z.infer<typeof pairing>) {
    const current = this.current,
      now = Date.now(),
      pending = this.pending
    if (!current || !pending || pending.expires <= now || pending.access !== current.id) throw noPairing()
    if (--pending.remaining <= 0) this.pending = undefined
    if (!timingSafeEqual(digest(input.code), pending.hash)) throw noPairing()
    this.pending = undefined
    if (!sharedChannels(this.store, current).length) throw noPairing()
    try {
      const bytes = Buffer.from(input.key, 'base64url')
      const key = createPublicKey({ key: bytes, format: 'der', type: 'spki' })
      if (
        key.asymmetricKeyType !== 'ec' ||
        key.asymmetricKeyDetails?.namedCurve !== 'prime256v1' ||
        key.export({ format: 'der', type: 'spki' }).toString('base64url') !== input.key
      )
        throw new Error()
    } catch {
      throw new AppError('Couldn’t check the browser’s key. Generate another code and retry.', 400)
    }
    const devices = current.devices.filter((d) => d.expires > now)
    if (devices.length >= maxDevices || devices.some((d) => d.publicKey === input.key)) throw noPairing()
    const device: Device = {
      id: randomUUID(),
      name: input.name,
      added: now,
      expires: now + 30 * day,
      publicKey: input.key,
      receipts: [],
    }
    this.store.meta(metadata, { ...current, devices: [...devices, device] })
    return deviceInfo(device)
  }

  private stop(device?: string) {
    for (const j of this.store.liveJobs())
      if (j.phone && (!device || j.phone.device === device)) this.store.stopJob(j)
  }

  remove(expected: string, device: string) {
    const cur = this.checked(expected)
    for (const [nonce, grant] of this.nonces) if (grant.device === device) this.nonces.delete(nonce)
    this.store.atomic(() => {
      this.store.meta(metadata, { ...cur, devices: cur.devices.filter((d) => d.id !== device) })
      this.stop(device)
    })
  }

  find(id: string) {
    const current = this.current
    const device = current?.devices.find((d) => d.id === id && d.expires > Date.now())
    if (!current || !device) throw unpaired()
    return { current, device }
  }

  setNotifications(id: string, expected: string | undefined, next?: NotificationGrant) {
    const { current, device } = this.find(id)
    if (device.notifications?.id !== expected) throw changed()
    device.notifications = next
    this.store.meta(metadata, current)
  }

  challenge(id: string) {
    this.find(id)
    const now = Date.now()
    for (const [nonce, grant] of this.nonces) if (grant.expires <= now) this.nonces.delete(nonce)
    if (this.nonces.size >= 128) throw new AppError('Try again shortly.', 429)
    const nonce = randomBytes(32).toString('base64url')
    this.nonces.set(nonce, { device: id, expires: now + challengeLife })
    return { nonce }
  }

  authorize(packet: z.infer<typeof signed>) {
    const { current, device } = this.find(packet.device)
    const grant = this.nonces.get(packet.nonce)
    this.nonces.delete(packet.nonce)
    if (!grant || grant.device !== device.id || grant.expires <= Date.now()) throw unpaired()
    const body = JSON.stringify(['opendawn-phone-v1', current.origin, device.id, packet.nonce, packet.payload])
    if (
      !verify(
        'sha256',
        Buffer.from(body),
        {
          key: Buffer.from(device.publicKey, 'base64url'),
          format: 'der',
          type: 'spki',
          dsaEncoding: 'ieee-p1363',
        },
        Buffer.from(packet.proof, 'base64url'),
      )
    )
      throw unpaired()
    let parsed: unknown
    try {
      parsed = JSON.parse(packet.payload)
    } catch {
      throw new AppError('Invalid phone request.')
    }
    return { current, device, request: command.parse(parsed) }
  }

  /** Device retries use a new signature but keep the operation ID. Duplicate
   * deliveries within the retained window cannot add a second task or reply. */
  once(deviceId: string, request: Extract<Command, { type: 'ask' | 'save' }>, run: () => void) {
    this.store.atomic(() => {
      const { current, device } = this.find(deviceId)
      const hash = digest(JSON.stringify(request)).toString('hex')
      const prior = device.receipts.find((r) => r.request === request.request)
      if (prior) {
        if (prior.digest !== hash)
          throw new AppError('This phone request changed. Check the channel and retry.', 409)
        return
      }
      const now = Date.now()
      if (device.receipts.filter((r) => r.at >= now - 60_000).length >= 10)
        throw new AppError('Wait a minute before sending more requests.', 429)
      run()
      device.receipts = [...device.receipts.slice(-63), { request: request.request, digest: hash, at: now }]
      this.store.meta(metadata, current)
    })
  }
}
