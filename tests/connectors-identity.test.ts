import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { application, listen } from '../server/app.ts'
import { AppleChannel } from '../server/connectors/apple-channel.ts'

const nonce = () => randomBytes(32).toString('hex')
async function published(dir: string, port: number) {
  const locator = join(dir, '.apple-' + port + '.json')
  for (let attempt = 0; attempt < 100 && !existsSync(locator); attempt++) await delay(10)
  const { pid, root, socket, secret } = JSON.parse(readFileSync(locator, 'utf8')) as {
    pid: number
    root: string
    socket: string
    secret: string
  }
  const expected = (challenge: string) =>
    createHmac('sha256', Buffer.from(secret, 'base64'))
      .update(['opendawn-workspace-v1', port, pid, root, realpathSync(dir), socket, challenge].join('\0'))
      .digest('base64')
  return { expected, secret, socket, root }
}

test(
  'A workspace proof requires a published owner-only locator and the bound HTTP port',
  { skip: process.platform === 'win32' },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'opendawn-proof-'))
    const port = 4417
    const channel = new AppleChannel({
      ready: () => {
        throw Error('The launcher must not pair an Apple client.')
      },
      receive: () => {
        throw Error('No Apple command was expected.')
      },
      detached: () => {},
    })
    t.after(() => {
      channel.close()
      rmSync(dir, { recursive: true, force: true })
    })
    const first = nonce(),
      second = nonce()
    assert.equal(channel.workspaceProof(first, port), undefined)
    channel.serve(dir, port)
    assert.equal(channel.workspaceProof(first, port), undefined)
    const { expected, secret } = await published(dir, port)
    const a = channel.workspaceProof(first, port)
    assert.equal(a, expected(first))
    assert.notEqual(a, expected(second))
    assert.equal(channel.workspaceProof(second, port), expected(second))
    for (const side of ['server', 'client']) {
      const pair = createHmac('sha256', Buffer.from(secret, 'base64'))
        .update('opendawn-apple-v1:' + side + ':' + first)
        .digest('base64')
      assert.notEqual(a, pair)
    }
    assert.equal(channel.workspaceProof(first, port + 1), undefined)
    for (const invalid of ['', first.slice(1), first + 'a', first + '\n', 'X'.repeat(64), 'a'.repeat(8192)])
      assert.equal(channel.workspaceProof(invalid, port), undefined)
    channel.reset()
    assert.equal(channel.workspaceProof(first, port), a)
    channel.close()
    assert.equal(channel.workspaceProof(first, port), undefined)
  },
)

test(
  'The loopback challenge changes only an opt-in response header and never publishes the private locator',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'opendawn-identity-http-'))
    const app = await application({ dir, worker: false })
    t.after(async () => {
      await app.close()
      rmSync(dir, { recursive: true, force: true })
    })
    const origin = await listen(app.server)
    const port = Number(new URL(origin).port)
    const { expected, secret, socket, root } = await published(dir, port)
    async function health(headers: Record<string, string> = {}) {
      const reply = await fetch(origin + '/api/health', { headers, redirect: 'error' })
      assert.equal(reply.status, 200)
      assert.equal(reply.headers.get('cache-control'), 'no-store')
      const text = await reply.text()
      assert.equal(text, '{"app":"opendawn","ok":true}')
      const publicReply = text + JSON.stringify([...reply.headers])
      for (const privateText of [secret, socket, root, dir]) assert.ok(!publicReply.includes(privateText))
      return reply.headers.get('x-opendawn-workspace-proof')
    }
    const first = nonce(),
      second = nonce()
    const header = 'X-OpenDawn-Workspace-Challenge'
    assert.equal(await health(), null)
    assert.equal(await health({ [header]: 'invalid' }), null)
    assert.equal(await health({ [header]: first, Origin: origin }), null)
    assert.equal(await health({ [header]: first, 'Sec-Fetch-Site': 'same-origin' }), null)
    assert.equal(await health({ [header]: first }), expected(first))
    assert.equal(await health({ [header]: second }), expected(second))
    assert.equal(await health(), null)
  },
)
