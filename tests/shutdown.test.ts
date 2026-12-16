import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { connect } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { appFixture } from './harness.ts'
import { listen } from '../server/app.ts'
import { Store } from '../server/store.ts'

test(
  'shutdown drains events and incomplete requests while a submitted write can finish',
  { timeout: 8000 },
  async (t) => {
    const instance = await appFixture(t)
    const url = await listen(instance.server)
    const { host, hostname, port } = new URL(url)
    const started = Promise.withResolvers<void>(),
      finish = Promise.withResolvers<void>()
    instance.app.post('/shutdown-write', async (_, res) => {
      started.resolve()
      await finish.promise
      instance.store.meta('test-write', 'completed')
      res.json({ ok: true })
    })
    const write = fetch(url + '/shutdown-write', {
      method: 'POST',
      headers: { Origin: url, 'X-OpenDawn': '1', 'Content-Type': 'application/json' },
      body: '{}',
    })
    await started.promise
    const events = await fetch(url + '/api/events')
    const reader = events.body!.getReader()
    assert.equal((await reader.read()).done, false)
    const slow = await Promise.all(
      [
        'GET /api/events HTTP/1.1\r\nHost: ' + host + '\r\n',
        'POST /api/settings HTTP/1.1\r\nHost: ' +
          host +
          '\r\nContent-Type: application/json\r\nX-OpenDawn: 1\r\nContent-Length: 1500\r\n\r\n{"unfinished":',
      ].map(async (text) => {
        const socket = connect(Number(port), hostname)
        socket.on('error', () => {})
        t.after(() => {
          socket.destroy()
        })
        await once(socket, 'connect')
        socket.write(text)
        socket.resume()
        return socket
      }),
    )
    await delay(40)
    let stopped = false
    const closing = instance.close()
    void closing.then(() => {
      stopped = true
    })
    assert.equal(instance.close(), closing)
    assert.equal((await reader.read()).done, true)
    await delay(1250)
    assert.equal(stopped, false)
    assert.ok(slow.every((s) => s.destroyed))
    finish.resolve()
    assert.deepEqual(await (await write).json(), { ok: true })
    await closing
    const reopened = new Store(instance.dir)
    try {
      assert.equal(reopened.getMeta('test-write', ''), 'completed')
    } finally {
      reopened.close()
    }
  },
)
