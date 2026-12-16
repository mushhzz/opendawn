import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { packagedResources } from './package-state.ts'

process.umask(0o077)
if (existsSync('.env')) process.loadEnvFile('.env')
const dev = process.argv.includes('--dev')
// The Mac bundle is read-only. Keep all writable state (including .env, the
// private socket and user data) in the working directory chosen by the launcher.
const packaged = !dev && process.argv.includes('--packaged')
const resources = fileURLToPath(new URL('../', import.meta.url))
const clientRoot = packaged ? join(resources, 'dist/client') : 'dist/client'
if (packaged) {
  process.env.PLAYWRIGHT_BROWSERS_PATH = join(resources, 'browsers')
  process.env.OPENDAWN_VOICE_DIR = join(resources, 'speech')
}
// Playwright reads its executable root when its module is initialized.
const { application, listen } = await import('./app.ts')
const portFlag = process.argv.indexOf('--port')
const port = Number(portFlag !== -1 ? process.argv[portFlag + 1] : process.env.OPENDAWN_PORT || (dev ? 4418 : 4417))
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Choose a valid OPENDAWN_PORT.')
if (!dev && !existsSync(join(clientRoot, 'index.html')))
  throw new Error('Run npm run build before starting OpenDawn.')
const installed = packaged ? packagedResources(resources) : undefined
const instance = await application({
  dir: process.env.OPENDAWN_DATA_DIR || (dev ? '.local/dev' : '.data'),
  dev,
  clientRoot,
  installed,
})
try {
  const url = await listen(instance.server, port)
  instance.start()
  console.log('OpenDawn is running at ' + url)
} catch (error) {
  await instance.close()
  throw error
}
const stop = () => void instance.close().then(() => process.exit(0))
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, stop)
if (installed) {
  const check = setInterval(() => {
    if (installed()) return
    clearInterval(check)
    console.warn('The OpenDawn app moved or changed. Quit the app and reopen it from its current location.')
    stop()
  }, 2000)
  check.unref()
}
