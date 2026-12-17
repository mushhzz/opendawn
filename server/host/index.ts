import type { Express } from 'express'
import type { Worker } from '../worker.ts'
import { localStatus } from '../providers/local.ts'

type HostWorker = Pick<Worker, 'store'>
const ticks = new WeakMap<HostWorker, number>()

/** Called only at the end of a successful Worker.tick(). Reading this status
 * must never make a stopped scheduler look healthy or start another timer. */
export function recordHostTick(worker: HostWorker) {
  ticks.set(worker, Date.now())
}

export type ModelCheck = 'unchecked' | 'listed' | 'missing' | 'unavailable' | 'manual' | 'hosted' | 'blocked'

/** The unit provides the opt-in marker. A port number, OS or forwarded
 * address by itself says nothing about who started this process. */
export function linuxService(dir: string, env = process.env, platform = process.platform) {
  return (
    platform === 'linux' &&
    env.OPENDAWN_HOST_MODE === 'linux-service' &&
    /^[a-f0-9]{32}$/i.test(env.INVOCATION_ID || '') &&
    env.STATE_DIRECTORY === dir &&
    env.OPENDAWN_DATA_DIR === dir
  )
}

export function hostStatus(worker: HostWorker, model: ModelCheck = 'unchecked', now = Date.now()) {
  const last = ticks.get(worker)
  const age = last === undefined ? null : now - last
  // A backwards clock adjustment also needs a fresh tick. Allow three
  // missed 10-second intervals before reporting a stalled worker.
  const scheduler = age === null ? 'waiting' : age < 0 || age > 30_000 ? 'stale' : 'running'
  const service = linuxService(worker.store.dir)
  const phone = Number(process.env.OPENDAWN_COMPANION_PORT)
  return {
    app: 'opendawn',
    service,
    phonePort: service && Number.isInteger(phone) && phone >= 1024 && phone <= 65535 ? phone : null,
    localOnly: process.env.OPENDAWN_LOCAL_ONLY === '1',
    uptimeSeconds: Math.floor(process.uptime()),
    scheduler,
    background: worker.store.settings.background,
    model,
  } as const
}
export type HostStatus = ReturnType<typeof hostStatus>

async function checkModel(worker: HostWorker): Promise<ModelCheck> {
  const { provider, model } = worker.store.settings.model
  // No hosted account checks or authenticated OpenAI-compatible requests.
  // A catalog entry is only a listing. Test inference separately in Models.
  if (provider === 'openai') return 'manual'
  if (provider !== 'ollama') return process.env.OPENDAWN_LOCAL_ONLY === '1' ? 'blocked' : 'hosted'
  const catalog = await localStatus('ollama')
  if (!catalog.available) return catalog.catalogSource === 'endpoint' ? 'missing' : 'unavailable'
  return !model || catalog.models.includes(model) ? 'listed' : 'missing'
}

/** Mount behind the desktop Host, origin and workspace guards, before the
 * API fallback. Never expose systemd, filesystem access or shell commands. */
export function installHost(app: Express, worker: HostWorker) {
  app.get('/api/host', async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const workspace = worker.store.workspaceId
    if (
      req.socket.localAddress !== '127.0.0.1' ||
      req.socket.remoteAddress !== '127.0.0.1' ||
      req.get('x-opendawn') !== '1' ||
      Object.keys(req.headers).some((key) =>
        /^(?:forwarded$|x-forwarded-|x-real-ip$|tailscale-|via$)/i.test(key.replaceAll('_', '-')),
      )
    )
      return res.status(403).end()
    // The local diagnostic can obtain the ordinary workspace header without
    // downloading a profile or even rendering the page.
    if (req.method === 'HEAD') return res.status(204).end()
    if (req.get('x-opendawn-workspace') !== workspace) return res.status(403).end()
    const probe = req.query.model === '1'
    if (Object.keys(req.query).length !== Number(probe)) return res.status(400).end()
    const before = worker.store.settings.model
    const model = probe ? await checkModel(worker) : 'unchecked'
    const current = worker.store.settings.model
    if (
      workspace !== worker.store.workspaceId ||
      (probe && (before.provider !== current.provider || before.model !== current.model))
    )
      return res.status(409).end()
    return res.json(hostStatus(worker, model))
  })
}
