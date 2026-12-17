import { createHash, randomUUID } from 'node:crypto'
import type { z } from 'zod'
import type { PhoneNotifications } from '../../shared/companion.ts'
import { AppError, type Store } from '../store.ts'
import { quietUntil } from '../time.ts'
import {
  allowedChannel,
  sharedChannels,
  type Access,
  type Command,
  type Registration,
  type notifications,
} from './access.ts'
import { phoneEvents } from './chat.ts'
import type { PhoneReviews } from './reviews.ts'
import { deliver, seal, unseal, validateSubscription, vapidKeys } from './web-push.ts'

const minute = 60_000
const changed = () => new AppError('Notification access changed. Check it on your computer.', 409)

export interface NotificationGrant extends PhoneNotifications {
  publicKey: string
  envelope?: string
  since?: number
  seen?: string[]
  next?: number
  attempts?: number
}

function binding(current: Registration, device: string, permission: string) {
  return JSON.stringify([current.workspace, current.id, device, permission])
}

export class Notifications {
  private store: Store
  private access: Access
  private reviews: PhoneReviews
  private sending = new Map<string, AbortController>()
  private checked = new Map<string, string>()

  constructor(store: Store, access: Access, reviews: PhoneReviews) {
    this.store = store
    this.access = access
    this.reviews = reviews
  }

  allow(input: z.infer<typeof notifications>) {
    const { current, device } = this.access.find(input.device)
    const { channels, alerts, contact } = input
    if (
      current.id !== input.id ||
      device.notifications ||
      new Set(channels).size !== channels.length ||
      new Set(alerts).size !== alerts.length
    )
      throw changed()
    for (const channel of channels) allowedChannel(this.store, current, channel)
    const id = randomUUID()
    const { publicKey, privateKey } = vapidKeys()
    const envelope = seal(this.store.dir, binding(current, device.id, id), { contact, privateKey })
    this.access.setNotifications(device.id, undefined, {
      id,
      channels,
      alerts,
      publicKey,
      envelope,
      state: 'waiting',
    })
  }

  subscribe(device: string, input: Extract<Command, { type: 'subscribe' }>) {
    const { current, device: target } = this.access.find(device)
    const grant = target.notifications
    if (!grant || grant.id !== input.permission || grant.state !== 'waiting' || !grant.envelope) throw changed()
    for (const channel of grant.channels) allowedChannel(this.store, current, channel)
    try {
      validateSubscription(input.subscription)
    } catch {
      throw new AppError('This browser’s push service is unsupported. Try Safari, Chrome or Firefox.', 400)
    }
    const context = binding(current, device, grant.id)
    const keys = unseal(this.store.dir, context, grant.envelope)
    const envelope = seal(this.store.dir, context, { ...keys, subscription: input.subscription })
    // Existing items never trigger a notification at enrollment.
    const since = Date.now()
    const seen = this.events(current, grant, this.reviews.status(device)).map((e) => e.key)
    this.access.setNotifications(device, grant.id, { ...grant, envelope, state: 'active', since, seen })
  }

  off(device: string, permission: string) {
    this.access.setNotifications(device, permission)
    this.cancel(device)
  }

  cancel(device?: string) {
    if (device) {
      this.sending.get(device)?.abort()
      this.sending.delete(device)
      this.checked.delete(device)
    } else {
      for (const active of this.sending.values()) active.abort()
      this.sending.clear()
      this.checked.clear()
    }
  }

  private events(current: Registration, grant: NotificationGrant, review: ReturnType<PhoneReviews['status']>) {
    const entries = sharedChannels(this.store, current)
      .filter(({ id }) => grant.channels.includes(id))
      .flatMap(({ id }) => phoneEvents(this.store, id, grant.alerts))
    if (review && grant.alerts.includes('reviews') && grant.channels.includes(review.summary.channel))
      entries.push({ key: review.summary.key, at: review.at })
    return entries.map(({ key, at }) => ({
      key: createHash('sha256').update(key).digest('base64url').slice(0, 16),
      at,
    }))
  }

  /** Called by the existing companion maintenance timer. Only inspect
   * visible work after enrollment, on a new revision or when a retry is due. */
  async check() {
    const current = this.access.current
    if (!current) return
    await Promise.allSettled(
      current.devices.map(async (device) => {
        const grant = device.notifications
        const now = Date.now()
        if (
          !grant ||
          !grant.envelope ||
          grant.since === undefined ||
          !['active', 'retrying'].includes(grant.state) ||
          device.expires <= now ||
          this.sending.has(device.id) ||
          (grant.next && grant.next > now)
        )
          return
        const review = grant.alerts.includes('reviews') ? this.reviews.status(device.id) : undefined
        const mark = [grant.id, this.store.revision, review?.summary.key].join('/')
        if (this.checked.get(device.id) === mark) return
        const events = this.events(current, grant, review)
        const seen = new Set(grant.seen)
        const fresh = events.filter((e) => e.at >= Math.max(grant.since!, now - 15 * minute) && !seen.has(e.key))
        if (!fresh.length) {
          this.checked.set(device.id, mark)
          if (grant.state === 'retrying')
            this.access.setNotifications(device.id, grant.id, {
              ...grant,
              state: 'active',
              attempts: 0,
              next: undefined,
            })
          return
        }
        const consumed: NotificationGrant = {
          ...grant,
          state: 'active',
          since: Math.max(...fresh.map((e) => e.at)),
          seen: events.map((e) => e.key),
          attempts: 0,
          next: undefined,
        }
        const settings = this.store.settings
        if (quietUntil(settings, now) || fresh.every((e) => quietUntil(settings, e.at))) {
          this.access.setNotifications(device.id, grant.id, consumed)
          return
        }
        const controller = new AbortController()
        this.sending.set(device.id, controller)
        let status = 0
        try {
          const keys = unseal(this.store.dir, binding(current, device.id, grant.id), grant.envelope)
          status = await deliver(keys, grant.publicKey, controller.signal).catch(() => 0)
        } catch {
          status = 410 // Lost local credentials require a fresh grant.
        } finally {
          if (this.sending.get(device.id) === controller) this.sending.delete(device.id)
        }
        // Revocation, shutdown or channel withdrawal may have happened while
        // waiting for the push service. Never write the old grant back.
        if (controller.signal.aborted) return
        const latest = this.access.find(device.id).device.notifications
        if (latest?.id !== grant.id || JSON.stringify(latest.channels) !== JSON.stringify(grant.channels)) return
        if (status >= 200 && status < 300) {
          const acceptedAt = Date.now()
          this.access.setNotifications(device.id, grant.id, { ...consumed, acceptedAt, next: acceptedAt + minute })
        } else if (status === 0 || status === 408 || status === 429 || status >= 500) {
          const attempts = (grant.attempts || 0) + 1
          this.access.setNotifications(device.id, grant.id, {
            ...grant,
            state: 'retrying',
            attempts,
            next: Date.now() + minute * 2 ** Math.min(attempts - 1, 3),
          })
        } else {
          this.access.setNotifications(device.id, grant.id, { ...consumed, state: 'expired', envelope: undefined })
        }
      }),
    )
  }
}
