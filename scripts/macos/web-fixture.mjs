// Driver for native-web-test.sh. The real production router serves an isolated
// snapshot of dist/client. A test-only gate prevents any other local API use.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { cpSync, existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import express from 'express'

const [stage, compiler, sdk] = process.argv.slice(2)
assert.equal(process.platform, 'darwin')
assert.match(stage ?? '', /^\/private\/tmp\/opendawn-native-web\.[A-Za-z0-9]{8}$/)
assert.equal(realpathSync(stage), stage)
assert.equal(lstatSync(stage).mode & 0o077, 0)
assert.equal(process.env.HOME, join(stage, 'home'))
assert.equal(process.env.CFFIXED_USER_HOME, process.env.HOME)
assert.equal(resolve(process.env.TMPDIR), join(stage, 'tmp'))
assert.equal(process.env.OPENDAWN_LOCAL_ONLY, '1')
const fixture = join(stage, 'fixture')
const directory = join(fixture, 'state')
assert.equal(process.env.OPENDAWN_DATA_DIR, directory)
assert.ok(!existsSync(directory))

const binary = join(stage, 'NativeWebTest')
const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64'
const build = spawnSync(
  compiler,
  [
    '-parse-as-library',
    '-warnings-as-errors',
    '-sdk',
    sdk,
    '-target',
    arch + '-apple-macosx13.0',
    '-module-cache-path',
    join(stage, 'swift-cache'),
    '-framework',
    'AppKit',
    '-framework',
    'WebKit',
    'scripts/macos/Runtime.swift',
    'scripts/macos/WorkspacePolicy.swift',
    'scripts/macos/FinderFiles.swift',
    'scripts/macos/NativeFiles.swift',
    'scripts/macos/NativeWebTest.swift',
    '-o',
    binary,
  ],
  { stdio: 'inherit', timeout: 90000, killSignal: 'SIGKILL' },
)
if (build.error) throw build.error
if (build.status !== 0) throw Error('Native WebKit harness compilation failed.')

mkdirSync(join(fixture, 'dist'))
cpSync('dist/client', join(fixture, 'dist/client'), {
  recursive: true,
  filter(path) {
    assert.ok(!lstatSync(path).isSymbolicLink(), 'The client build must not include links to other files.')
    return true
  },
})
process.chdir(fixture)
// Exercise both registration states. The gate below rejects all sign-in requests.
process.env.OPENDAWN_GOOGLE_CLIENT_ID = 'native-fixture.invalid'
process.env.OPENDAWN_GOOGLE_CLIENT_SECRET = 'native-fixture-placeholder'
const { application, listen } = await import('../../server/app.ts')
const { mainId } = await import('../../shared/app.ts')
const { hostedMcp } = await import('../../shared/mcp-catalog.ts')
const secret = randomBytes(24).toString('hex')
const prompt = 'This is a local native check. Please reply in two parts.'
const first = 'Native reply has started.'
const middle = 'The middle marker arrived.'
const last = 'Native reply is complete.'
const release = Promise.withResolvers()
let accepted = 0,
  uploads = 0,
  removals = 0,
  modelRequests = 0,
  streams = 0,
  frames = 0,
  completed = false
const instance = await application({
  dir: directory,
  worker: false,
  async *stream(request) {
    assert.equal(++modelRequests, 1)
    assert.ok(request.messages.at(-1)?.content.includes(prompt))
    yield first + ' '
    // The worker batches new job state and rate-limits its text patches.
    await delay(320, undefined, { signal: request.signal })
    yield middle + ' '
    await release.promise
    request.signal?.throwIfAborted()
    yield last
  },
})
instance.store.meta('preferences', {
  ...instance.store.settings,
  background: false,
  notifications: false,
  sounds: false,
})
// The application's own listener stays closed, so native connector services
// never start. Only this ephemeral, restricted HTTP server is bound.
const gate = express()
gate.disable('x-powered-by')
const artwork = new Set([
  '/opendawn.svg',
  '/opendawn-192.png',
  '/opendawn-512.png',
  '/opendawn-face.png',
  '/opendawn-face-dark.png',
  '/mark.svg',
  '/mark-dark.svg',
  '/wordmark.svg',
  '/make-doc.svg',
  '/make-slides.svg',
  '/manifest.webmanifest',
  '/favicon.ico',
])
let rejected
gate.use((req, res, next) => {
  const host = '127.0.0.1:' + req.socket.localPort
  if (
    req.get('host') !== host ||
    !req.get('user-agent')?.includes('OpenDawnNativeTest/' + secret) ||
    (req.get('origin') && req.get('origin') !== 'http://' + host)
  )
    return res.sendStatus(403)
  // Report rejected fixture requests at their source. A rejected Send can
  // otherwise look like a timeout waiting for the first streamed reply.
  res.once('finish', () => {
    if (res.statusCode < 400 || rejected) return
    rejected = req.method + ' ' + req.path + ' returned HTTP ' + res.statusCode
    stop()
  })
  if (req.method === 'GET' && (req.path === '/' || req.path.startsWith('/assets/') || artwork.has(req.path)))
    return next()
  if (req.method === 'GET' && req.path === '/api/state') return next()
  if (req.method === 'GET' && req.path === '/api/events') {
    streams++
    const write = res.write
    res.write = function (chunk, ...args) {
      if (typeof chunk === 'string' && chunk.startsWith('event: reply\n') && chunk.includes(middle)) frames++
      return write.call(this, chunk, ...args)
    }
    return next()
  }
  if (req.method === 'POST' && req.path === '/api/attachments' && req.get('x-opendawn') === '1') {
    return express.raw({ type: 'application/octet-stream', limit: '1kb' })(req, res, (error) => {
      if (
        error ||
        ++uploads !== 1 ||
        accepted ||
        req.originalUrl !== '/api/attachments?name=Finder%20review.txt' ||
        !Buffer.isBuffer(req.body) ||
        !req.body.equals(Buffer.from('Local Finder attachment.'))
      )
        return res.sendStatus(400)
      next()
    })
  }
  if (req.method === 'DELETE' && req.get('x-opendawn') === '1') {
    const files = instance.store.all('attachments')
    if (
      files.length === 1 &&
      files[0].name === 'Finder review.txt' &&
      req.originalUrl === '/api/attachments/' + files[0].id &&
      ++removals === 1
    )
      return next()
  }
  if (req.method === 'POST' && req.originalUrl === '/api/messages' && req.get('x-opendawn') === '1') {
    return express.json({ limit: '4kb' })(req, res, (error) => {
      if (error) return res.sendStatus(400)
      // A keyboard draft is explicitly marked as typed and scoped to this
      // workspace. Only this exact message may reach the production router.
      const idempotencyKey = req.body?.idempotencyKey
      if (
        accepted ||
        req.get('x-opendawn-workspace') !== instance.store.workspaceId ||
        typeof idempotencyKey !== 'string' ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(idempotencyKey) ||
        !isDeepStrictEqual(req.body, {
          channel: mainId,
          text: prompt,
          typed: true,
          attachments: [],
          idempotencyKey,
        })
      )
        return res.sendStatus(400)
      accepted++
      next()
    })
  }
  if (
    req.method === 'POST' &&
    req.path === '/api/native-continue' &&
    req.get('x-opendawn') === '1' &&
    frames > 0
  ) {
    release.resolve()
    return res.sendStatus(204)
  }
  return res.sendStatus(403)
})
gate.use(instance.app)
const server = createServer(gate)
let child
const stop = () => {
  release.resolve()
  if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, stop)
try {
  const origin = await listen(server)
  child = spawn(binary, [], { stdio: ['pipe', 'inherit', 'inherit'], timeout: 45000, killSignal: 'SIGKILL' })
  const exit = once(child, 'exit')
  child.stdin.on('error', () => {})
  child.stdin.end(
    JSON.stringify({
      port: Number(new URL(origin).port),
      secret,
      prompt,
      middle,
      last,
      hostedServices: hostedMcp.length,
    }),
  )
  const [code, signal] = await exit
  if (rejected) throw Error('Native fixture request failed: ' + rejected)
  if (code !== 0) throw Error('WKWebView harness exited with ' + (signal || code) + '.')
  assert.equal(accepted, 1)
  assert.equal(uploads, 1)
  assert.equal(removals, 1)
  assert.equal(instance.store.all('attachments').length, 0)
  assert.equal(modelRequests, 1)
  assert.ok(
    streams >= 1 && frames >= 1,
    'A streamed reply frame must be observed on the production SSE connection.',
  )
  const reply = instance.store.all('messages').find((m) => m.role === 'assistant' && m.text.includes(last))
  assert.equal(reply?.status, 'done')
  assert.equal(reply.text, first + ' ' + middle + ' ' + last)
  completed = true
} finally {
  stop()
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  await instance.close()
}
if (completed) console.log('PASS  One synthetic message, an intermediate SSE frame, and the final stored reply.')
