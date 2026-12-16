import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdirSync, writeFileSync, renameSync } from 'node:fs'
import { application, listen } from '../server/app.ts'
import { packagedResources } from '../server/package-state.ts'
import { folder } from './harness.ts'

test('a moved package stops advertising a healthy server, even if another package takes its path', async (t) => {
  const dir = folder(t)
  const root = join(dir, 'Bundle')
  const install = () => {
    for (const path of ['dist/client', 'server', 'speech', 'browsers'])
      mkdirSync(join(root, path), { recursive: true })
    for (const path of ['dist/client/index.html', 'server/main.ts']) writeFileSync(join(root, path), 'Test file')
  }
  install()
  const installed = packagedResources(root)
  const app = await application({
    dir: join(dir, 'data'),
    clientRoot: join(root, 'dist/client'),
    installed,
    worker: false,
  })
  try {
    const base = await listen(app.server)
    const health = async () => (await fetch(base + '/api/health')).status
    assert.equal(await health(), 200)
    renameSync(root, join(dir, 'Moved'))
    assert.equal(installed(), false)
    assert.equal(await health(), 503)
    assert.equal((await fetch(base + '/')).status, 503)
    install()
    assert.equal(await health(), 503)
    assert.equal(packagedResources(root)(), true)
    assert.equal(packagedResources(join(dir, 'Moved'))(), true)
  } finally {
    await app.close()
  }
})
