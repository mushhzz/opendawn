import { createServer, type Server, type IncomingMessage } from 'node:http'
import type { Socket } from 'node:net'
import { resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
import express, { type ErrorRequestHandler, type Response } from 'express'
import { ZodError } from 'zod'
import { Store, AppError } from './store.ts'
import { Connectors, ConnectorError } from './connectors/index.ts'
import { workServices } from '../shared/connectors.ts'
import { LocalPreview } from './preview.ts'
import { LocalBrowser } from './browser/index.ts'
import { Projects } from './projects/index.ts'
import { routes } from './routes.ts'
import type { Message } from '../shared/app.ts'
import { installMacTools } from './mac-tools/index.ts'
import { installCompanion } from './companion/index.ts'
import { installHost } from './host/index.ts'
import { Worker, type Stream } from './worker.ts'

export interface ServerOptions {
  dir?: string
  dev?: boolean
  clientRoot?: string
  installed?: () => boolean
  stream?: Stream
  worker?: boolean
}
export async function application(options: ServerOptions = {}) {
  const dir = resolve(options.dir || '.data')
  const s = new Store(dir)
  const kit = new Connectors(s.db, dir)
  kit.onChange = () => s.touch()
  kit.timeZone = () => s.settings.timezone
  if (!s.getMeta('inboxInitialized', false)) {
    kit.connectInbox()
    s.meta('inboxInitialized', true)
  }
  const browser = new LocalBrowser()
  const preview = new LocalPreview()
  const projects = new Projects(s)
  const worker = new Worker(s, kit, browser, projects, options.stream)
  const app = express()
  app.disable('x-powered-by')
  const server = createServer(app)
  let closing: Promise<void> | undefined
  const requests = new Map<Socket, Set<IncomingMessage>>()
  server.on('connection', (socket) => {
    requests.set(socket, new Set())
    socket.once('close', () => requests.delete(socket))
  })
  server.once('listening', () => {
    const address = server.address()
    if (!options.dev && address && typeof address !== 'string' && address.address === '127.0.0.1')
      kit.serveApple(address.port)
  })
  const clients = new Set<Response>()
  let flush: ReturnType<typeof setTimeout> | undefined
  let base = s.revision
  let needsState = false
  const writing = new Map<string, Message>()
  s.onChange = (frame) => {
    if (frame) writing.set(frame.id, frame)
    else needsState = true
    if (!flush)
      flush = setTimeout(() => {
        flush = undefined
        const event = needsState
          ? 'id: ' + s.workspaceId + '\ndata: ' + s.revision
          : 'event: reply\ndata: ' +
            JSON.stringify({ base, revision: s.revision, messages: [...writing.values()] })
        for (const client of clients) client.write(event + '\n\n')
        writing.clear()
        needsState = false
        base = s.revision
      }, 60)
  }
  const keepAlive = setInterval(() => {
    for (const c of clients) c.write(': pulse\n\n')
  }, 20000)
  keepAlive.unref()
  app.use((req, res, next) => {
    if (closing) {
      res.status(503).set('Connection', 'close').end()
      return
    }
    const socket = req.socket
    const pending = requests.get(socket)
    pending?.add(req)
    res.once('close', () => {
      pending?.delete(req)
      if (closing && !pending?.size && !socket.destroyed) socket.end()
    })
    const port = req.socket.localPort
    const host = req.headers.host
    const allowed = ['localhost', '127.0.0.1', '[::1]'].map((name) => name + ':' + port)
    const oauth =
      req.method === 'GET' &&
      (req.path === '/api/connectors/google/callback' ||
        req.path === '/api/connectors/mcp/oauth/callback' ||
        workServices.some((service) => req.path === '/api/connectors/work/' + service + '/callback'))
    if (
      !host ||
      !allowed.includes(host) ||
      Object.keys(req.headers).some((name) =>
        /^(?:forwarded$|x-forwarded-|x-real-ip$|tailscale-|via$)/i.test(name.replaceAll('_', '-')),
      ) ||
      (!oauth &&
        ((req.headers.origin && req.headers.origin !== 'http://' + host) ||
          (req.path.startsWith('/api/') &&
            req.get('sec-fetch-site') &&
            !['same-origin', 'none'].includes(req.get('sec-fetch-site')!)) ||
          (!['GET', 'HEAD'].includes(req.method) && req.get('x-opendawn') !== '1')))
    ) {
      res.status(403).json({ error: 'OpenDawn only accepts requests from this computer and window.' })
      return
    }
    if (options.installed && (req.path === '/api/health' || req.path === '/') && !options.installed()) {
      res
        .status(503)
        .set('Cache-Control', 'no-store')
        .json({ error: 'The app moved. Quit OpenDawn and reopen it from the new location.' })
      return
    }
    const devScript = options.dev ? " 'unsafe-inline'" : ''
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-DNS-Prefetch-Control': 'off',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), microphone=(self), geolocation=()',
      'Content-Security-Policy': `default-src 'self'; base-uri 'none'; script-src 'self'${devScript}; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; font-src 'self' data:; frame-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; connect-src 'self'${options.dev ? ' ws://127.0.0.1:* ws://localhost:*' : ''}; form-action 'self'`,
    })
    if (req.path.startsWith('/api/')) {
      res.set('Cache-Control', 'no-store')
      if (req.path !== '/api/health' && !oauth) {
        const workspace = s.workspaceId
        const expected = req.get('X-OpenDawn-Workspace')
        res.set('X-OpenDawn-Workspace', workspace)
        if (expected && expected !== workspace) {
          res.status(409).json({ error: 'This window belongs to another workspace. Reopen OpenDawn.' })
          return
        }
      }
    }
    next()
  })
  app.get('/api/events', (_req, res) => {
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    res.flushHeaders()
    clients.add(res)
    res.write('id: ' + s.workspaceId + '\ndata: ' + s.revision + '\n\n')
    res.on('close', () => {
      clients.delete(res)
    })
  })
  app.use(express.json({ limit: '5mb' }))
  app.use('/api/preview', preview.router)
  const companion = installCompanion(app, worker, { clientRoot: options.clientRoot })
  const releaseMacTools = installMacTools(app, worker)
  installHost(app, worker)
  const releaseRoutes = routes(app, worker)
  let closeDev: (() => Promise<void>) | undefined
  if (options.dev) {
    const { createServer: createVite } = await import('vite')
    const vite = await createVite({ server: { middlewareMode: true, ws: { server } }, appType: 'spa' })
    closeDev = () => vite.close()
    app.use(vite.middlewares)
  } else {
    const root = resolve(options.clientRoot || 'dist/client')
    app.use(express.static(root, { index: false, dotfiles: 'deny', fallthrough: true }))
    app.get(/^(?:\/|\/(?:channel|task|make|session|settings|tasks)(?:\/[^./]+)?)$/, async (_req, res) => {
      const html = await readFile(resolve(root, 'index.html'), 'utf8')
      const scope = '<meta name="opendawn-workspace" content="' + s.workspaceId + '">'
      res
        .set('Cache-Control', 'no-store')
        .type('html')
        .send(html.replace('<head>', '<head>' + scope))
    })
  }
  const handleError: ErrorRequestHandler = (error, req, res, next) => {
    if (closing && res.destroyed) return
    if (res.headersSent) {
      next(error)
      return
    }
    if (error instanceof ZodError) {
      res.status(400).json({ error: error.issues[0]?.message || 'Check the input.' })
      return
    }
    if (error instanceof AppError || error instanceof ConnectorError) {
      res.status(error instanceof AppError ? error.status : 400).json({ error: error.message })
      return
    }
    const status = error?.status === 413 ? 413 : error?.type === 'entity.parse.failed' ? 400 : 500
    console.error(
      '[opendawn]',
      req.method,
      req.route?.path || 'request',
      error?.name || 'Error',
      error?.code || '',
    )
    res.status(status).json({
      error:
        status === 413
          ? 'This file is too large.'
          : status === 400
            ? 'Invalid JSON.'
            : 'The local service couldn’t complete this request.',
    })
  }
  app.use(handleError)
  function close() {
    closing ??= shutdown()
    return closing
  }
  async function shutdown() {
    releaseRoutes()
    releaseMacTools()
    kit.closeApple()
    kit.closeMcp()
    kit.closeWork()
    clearInterval(keepAlive)
    for (const c of clients) c.end()
    clients.clear()
    const stopped = new Promise<void>((resolve) => server.close(() => resolve()))
    server.closeIdleConnections()
    // A preconnected socket or a partial upload can otherwise keep Node
    // waiting past the native launcher's stop deadline. Never discard a
    // submitted request while its handler is finishing a mutation.
    const incomplete = setTimeout(() => {
      for (const [socket, pending] of requests) {
        if (![...pending].some((req) => req.complete && req.url?.split('?')[0] !== '/api/events')) socket.destroy()
      }
    }, 1000)
    incomplete.unref()
    try {
      await Promise.all([stopped, worker.shutdown(), preview.close(), companion.close(), closeDev?.()])
    } finally {
      clearTimeout(incomplete)
    }
    clearTimeout(flush)
    s.close()
  }
  return {
    server,
    app,
    worker,
    store: s,
    close,
    start() {
      if (options.worker !== false) worker.start()
    },
  }
}

export function listen(server: Server, port = 0): Promise<string> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      const address = server.address()
      server.off('error', reject)
      if (!address || typeof address === 'string')
        return reject(new Error('The server did not bind to an IP address.'))
      resolve('http://127.0.0.1:' + address.port)
    })
  })
}
