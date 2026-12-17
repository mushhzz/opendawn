import { createServer, type Server } from 'node:http'
import { isIP } from 'node:net'
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'
import express, { type Express, type Request, type Response, type ErrorRequestHandler } from 'express'
import { ZodError } from 'zod'
import type { Worker } from '../worker.ts'
import { AppError } from '../store.ts'
import {
  Access,
  action,
  choice,
  identify,
  mailGrant,
  mailPreview,
  mailRevoke,
  notifications,
  notificationsOff,
  pairing,
  revoke,
  setup,
  signed,
  withdraw,
  type Registration,
} from './access.ts'
import { handlePhone } from './chat.ts'
import { PhoneReviews } from './reviews.ts'
import { Notifications } from './notifications.ts'

interface Options {
  clientRoot?: string
  /** Only test fixtures pass 0 to request a private ephemeral port. */
  port?: number
}
const directory = fileURLToPath(new URL('./web/', import.meta.url))
const policies = {
  'Cache-Control': 'private, no-store',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; manifest-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
}
function failure(res: Response, status: number, error: string) {
  res.status(status).json({ error })
}
const handleError: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error)
  if (error instanceof AppError) return failure(res, error.status, error.message)
  if (error instanceof ZodError || error?.type === 'entity.parse.failed')
    return failure(res, 400, 'Check your phone settings and try again.')
  if (error?.status === 413) return failure(res, 413, 'Phone request too large.')
  if (error?.status === 404) return failure(res, 404, 'File unavailable.')
  failure(res, 500, 'The phone connection could not complete this request.')
}

function direct(req: Request) {
  return req.socket.remoteAddress === '127.0.0.1' && req.socket.localAddress === '127.0.0.1'
}

function privateAddress(value?: string) {
  if (!value || value.includes('%')) return false
  const version = isIP(value)
  if (version === 4) {
    const [a, b] = value.split('.').map(Number)
    return a === 100 && b >= 64 && b <= 127
  }
  return version === 6 && /^fd7a:115c:a1e0:/i.test(value)
}

function proxyHeader(name: string) {
  return /^(?:forwarded$|x-forwarded-|x-real-ip$|tailscale-|via$)/i.test(name.replaceAll('_', '-'))
}

/** Trust only a dedicated HTTPS Tailscale Serve on this same computer.
 * Serve overwrites identity and forwarding fields and preserves Host.
 * A direct LAN request, Funnel, tagged node or generic reverse proxy fails
 * closed. Local processes are within the desktop's existing trust boundary. */
function approved(req: Request, current: Registration) {
  const h = req.headers
  const host = new URL(current.origin).host
  if (
    !direct(req) ||
    h.host !== host ||
    h['x-forwarded-host'] !== host ||
    h['x-forwarded-proto'] !== 'https' ||
    h['tailscale-user-login'] !== current.login ||
    !privateAddress(req.get('x-forwarded-for')) ||
    (h.origin !== undefined && h.origin !== current.origin)
  )
    return false
  for (const [name, values] of Object.entries(req.headersDistinct)) {
    if (
      ['host', 'origin', 'content-type', 'sec-fetch-site', 'x-opendawn-phone'].includes(name) &&
      values?.length !== 1
    )
      return false
    if (!proxyHeader(name)) continue
    if (
      values?.length !== 1 ||
      ![
        'x-forwarded-for',
        'x-forwarded-host',
        'x-forwarded-proto',
        'tailscale-user-login',
        'tailscale-user-name',
        'tailscale-user-profile-pic',
        'tailscale-headers-info',
      ].includes(name)
    )
      return false
  }
  return true
}

/** Exact allowlist. Never mount the desktop API, a whole client directory,
 * a filesystem tree, or an upstream URL behind the remote listener. */
function phoneServer(
  worker: Worker,
  access: Access,
  reviews: PhoneReviews,
  push: Notifications,
  clientRoot: string,
) {
  const files = new Map([
    ['/', join(directory, 'index.html')],
    ['/phone.js', join(directory, 'phone.js')],
    ['/permissions.js', join(directory, 'permissions.js')],
    ['/notify.js', join(directory, 'notify.js')],
    ['/phone.css', join(directory, 'phone.css')],
    ['/manifest.webmanifest', join(directory, 'manifest.webmanifest')],
    ...['opendawn-face.png', 'opendawn-face-dark.png', 'opendawn-192.png', 'opendawn-512.png'].map(
      (name) => ['/' + name, join(clientRoot, name)] as const,
    ),
  ])
  try {
    const name = readdirSync(join(clientRoot, 'assets')).find((file) =>
      /^inter-latin-wght-normal-[\w-]+\.woff2$/.test(file),
    )
    if (name) files.set('/inter.woff2', join(clientRoot, 'assets', name))
  } catch {
    /* The system font is a fallback during development. */
  }

  const phone = express()
  phone.disable('x-powered-by')
  phone.disable('etag')
  phone.use((req, res, next) => {
    res.set(policies)
    const current = access.current
    if (!current || !approved(req, current))
      return failure(res, 403, 'Open the private HTTPS address with your Tailscale account.')
    if (req.method === 'GET') {
      const file = files.get(req.url)
      if (!file) return failure(res, 404, 'Unknown phone page.')
      res.sendFile(file, { acceptRanges: false, cacheControl: false, lastModified: false, dotfiles: 'allow' })
      return
    }
    if (req.method !== 'POST' || !['/api/pair', '/api/challenge', '/api/request'].includes(req.url))
      return failure(res, 404, 'Unknown phone request.')
    if (
      req.get('origin') !== current.origin ||
      req.get('x-opendawn-phone') !== '1' ||
      (req.get('sec-fetch-site') && req.get('sec-fetch-site') !== 'same-origin') ||
      !req.is('application/json')
    )
      return failure(res, 403, 'Use the phone companion on this site.')
    res.locals.access = current.id
    next()
  })
  phone.use(express.json({ limit: '16kb', inflate: false }))
  phone.use(async (req, res) => {
    access.checked(res.locals.access)
    if (req.url === '/api/pair') return res.json(access.pair(pairing.parse(req.body)))
    if (req.url === '/api/challenge') return res.json(access.challenge(identify.parse(req.body).device))
    const { device, request } = access.authorize(signed.parse(req.body))
    switch (request.type) {
      case 'subscribe':
        push.subscribe(device.id, request)
        return res.json({ ok: true })
      case 'unsubscribe':
        push.off(device.id, request.permission)
        return res.json({ ok: true })
      case 'reviewMail':
        return res.json(reviews.open(device.id, request.key))
      case 'decideMail':
        req.socket.setTimeout(65_000)
        return res.json(await reviews.act(device.id, request))
      case 'disconnect':
        push.cancel(device.id)
        reviews.clear(device.id)
        break
    }
    const mail = request.type === 'feed' ? reviews.status(device.id)?.summary : undefined
    return res.json(handlePhone(worker, access, device.id, request, mail))
  })
  phone.use(handleError)
  const server = createServer(
    { headersTimeout: 8000, requestTimeout: 12000, keepAliveTimeout: 3000, maxHeaderSize: 16384 },
    phone,
  )
  server.maxConnections = 24
  server.setTimeout(12000, (socket) => socket.destroy())
  return server
}

function portOf(server?: Server) {
  const bound = server?.address()
  return bound && typeof bound === 'object' ? bound.port : undefined
}

export function installCompanion(app: Express, worker: Worker, options: Options = {}) {
  const s = worker.store
  const access = new Access(s)
  const reviews = new PhoneReviews(worker, access)
  const push = new Notifications(s, access, reviews)
  const port = options.port ?? Number(process.env.OPENDAWN_COMPANION_PORT || 4427)
  const clientRoot = resolve(options.clientRoot || 'dist/client')
  let listener: Server | undefined
  let maintenance: ReturnType<typeof setInterval> | undefined
  let changing = false,
    closed = false
  function status() {
    const settings = access.status(portOf(listener) ?? port, !!listener?.listening)
    for (const device of settings.devices) {
      const review = reviews.status(device.id)
      if (review) device.mail = { ...review.summary, approval: review.approval }
    }
    return settings
  }
  function stop() {
    clearInterval(maintenance)
    reviews.clear()
    push.cancel()
    access.clear()
    const current = listener
    listener = undefined
    if (!current) return Promise.resolve()
    const result = new Promise<void>((resolve) => current.close(() => resolve()))
    current.closeAllConnections()
    return result
  }

  async function listen() {
    if (closed) throw new AppError('The app is closing.', 503)
    if (listener?.listening) return
    if (!Number.isInteger(port) || port > 65535 || (port < 1024 && options.port !== 0))
      throw new AppError('Set OPENDAWN_COMPANION_PORT to a port between 1024 and 65535.', 400)
    const gateway = phoneServer(worker, access, reviews, push, clientRoot)
    listener = gateway
    await new Promise<void>((resolve, reject) => {
      const onError = () => {
        if (listener === gateway) listener = undefined
        reject(new AppError('The phone port is unavailable. Check the port on your computer and try again.', 409))
      }
      gateway.once('error', onError)
      gateway.listen(port, '127.0.0.1', () => {
        gateway.off('error', onError)
        gateway.on('error', () => {
          if (listener === gateway) void stop()
        })
        resolve()
      })
    })
    if (closed) {
      await stop()
      throw new AppError('The app is closing.', 503)
    }
    maintenance = setInterval(() => {
      const current = access.current
      if (!current) return void stop()
      for (const device of current.devices) {
        if (device.expires <= Date.now()) {
          push.cancel(device.id)
          reviews.clear(device.id)
          access.remove(current.id, device.id)
        }
      }
      reviews.prune()
      void push.check()
    }, 5000)
    maintenance.unref()
  }
  // Restore only a prior, explicit grant from this workspace. A busy
  // companion port must never prevent launch of the desktop app.
  const ready = access.current ? listen().catch(() => undefined) : Promise.resolve()

  const owner = express.Router()
  app.use('/api/companion', owner)
  owner.use(async (req, res, next) => {
    if (
      !direct(req) ||
      req.get('x-opendawn') !== '1' ||
      req.get('x-opendawn-workspace') !== s.workspaceId ||
      Object.keys(req.headers).some(proxyHeader) ||
      (req.method !== 'GET' && (req.get('origin') !== 'http://' + req.get('host') || !req.is('application/json')))
    )
      return failure(res, 403, 'Open phone access in this workspace on your computer.')
    await ready
    if (closed) return failure(res, 503, 'The app is closing.')
    next()
  })
  owner.get('/', (_req, res) => res.json(status()))
  owner.post('/preview', (req, res) => {
    const reviewed = access.review(choice.parse(req.body))
    res.json({ choice: reviewed.choice, preview: reviewed.preview })
  })
  owner.post('/withdraw', (req, res) => {
    const affected = access.withdraw(withdraw.parse(req.body))
    for (const device of affected) push.cancel(device)
    reviews.prune()
    res.json(status())
  })
  owner.post('/mail/preview', (req, res) => {
    if (!listener?.listening) throw new AppError('Phone access is unavailable.', 409)
    res.json(reviews.preview(mailPreview.parse(req.body)))
  })
  owner.post('/mail/allow', (req, res) => {
    if (!listener?.listening) throw new AppError('Phone access is unavailable.', 409)
    reviews.allow(mailGrant.parse(req.body))
    res.json(status())
  })
  owner.post('/mail/revoke', (req, res) => {
    reviews.revoke(mailRevoke.parse(req.body))
    res.json(status())
  })
  owner.post('/notifications', (req, res) => {
    if (!listener?.listening) throw new AppError('Phone access is unavailable.', 409)
    push.allow(notifications.parse(req.body))
    res.json(status())
  })
  owner.post('/notifications/off', (req, res) => {
    const { id, device, permission } = notificationsOff.parse(req.body)
    access.checked(id)
    push.off(device, permission)
    res.json(status())
  })
  owner.post('/enable', async (req, res) => {
    if (changing || access.current) throw new AppError('Reopen Computers to refresh phone access.', 409)
    const input = setup.parse(req.body)
    const workspace = s.workspaceId
    changing = true
    try {
      await listen()
      if (workspace !== s.workspaceId) throw new AppError('The workspace changed.', 409)
      access.enable(input)
      res.json(status())
    } catch (error) {
      await stop()
      throw error
    } finally {
      changing = false
    }
  })
  owner.post('/disable', async (req, res) => {
    if (changing) throw new AppError('Wait for phone setup to finish.', 409)
    access.disable(action.parse(req.body).id)
    await stop()
    res.json(status())
  })
  owner.post('/issue', (req, res) => {
    if (!listener?.listening) throw new AppError('Turn phone access off then back on to reconnect.', 409)
    res.json(access.issue(action.parse(req.body).id))
  })
  owner.post('/cancel', (req, res) => {
    access.cancel(action.parse(req.body).id)
    res.json(status())
  })
  owner.post('/revoke', (req, res) => {
    const { id, device } = revoke.parse(req.body)
    access.remove(id, device)
    push.cancel(device)
    reviews.clear(device)
    res.json(status())
  })
  owner.use(handleError)

  return {
    async close() {
      closed = true
      await ready
      await stop()
      await reviews.drain()
    },
  }
}
