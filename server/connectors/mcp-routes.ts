import type { Response, Router } from 'express'
import { z } from 'zod'
import type { Connectors } from './index.ts'

const scan = z.discriminatedUnion('source', [
  z.object({ source: z.enum(['claude', 'codex']) }).strict(),
  z
    .object({
      source: z.literal('custom'),
      config: z
        .string()
        .min(1)
        .max(4 * 1024 * 1024),
      name: z.string().max(80).optional(),
    })
    .strict(),
])
const review = z
  .object({
    batch: z.uuid(),
    id: z.uuid(),
    name: z.string().trim().min(1).max(80),
    consent: z.enum(['connect', 'launch']),
  })
  .strict()

const name = z.string().trim().min(1).max(80)
const offer = z.discriminatedUnion('source', [
  z.object({ source: z.literal('catalog'), provider: z.string().min(1).max(64), name: name.optional() }).strict(),
  z
    .object({
      source: z.literal('custom'),
      name,
      url: z.string().max(2048),
      trustedOrigin: z.string().max(2048).optional(),
    })
    .strict(),
  z.object({ source: z.literal('import'), name, batch: z.uuid(), id: z.uuid() }).strict(),
])
const nonce = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const attempt = z.object({ handle: nonce }).strict()
function cancelOnClose(res: Response) {
  const cancel = new AbortController()
  res.once('close', () => {
    if (!res.writableEnded) cancel.abort()
  })
  return cancel.signal
}

export function registerMcpImports(api: Router, kit: Connectors, changed: () => void) {
  const oauth = '/connectors/mcp/oauth'
  api.post(oauth + '/offer', (req, res) => {
    res.json(kit.offerMcp(offer.parse(req.body)))
  })
  api.post(oauth + '/activate', (req, res) => {
    kit.activateMcp(attempt.parse(req.body).handle)
    res.status(204).end()
  })
  api.get(oauth + '/launch/:id', async (req, res) => {
    if (
      req.method !== 'GET' ||
      Object.keys(req.query).length ||
      req.get('purpose') ||
      req.get('sec-purpose') ||
      (req.get('sec-fetch-dest') && req.get('sec-fetch-dest') !== 'document')
    ) {
      res.status(403).end()
      return
    }
    try {
      const url = await kit.launchMcp(nonce.parse(req.params.id), req.socket.localPort!, cancelOnClose(res))
      res.redirect(303, url)
    } catch {
      res.status(400).type('text').send('Return to OpenDawn to check this sign-in. You can close this tab.')
    }
  })
  api.get(oauth + '/callback', async (req, res) => {
    if (!Object.keys(req.query).length || req.method !== 'GET') {
      res.type('text').send('Return to OpenDawn to finish signing in. You can close this tab.')
      return
    }
    try {
      await kit.finishMcp(
        nonce.parse(req.query.state),
        req.query.code,
        req.query.iss,
        req.query.error !== undefined,
        cancelOnClose(res),
      )
    } catch {
      // Only the initiating window can retrieve the outcome.
    }
    res.redirect(303, '/api' + oauth + '/callback')
  })
  api.post(oauth + '/poll', async (req, res) => {
    const result = await kit.pollMcp(attempt.parse(req.body).handle, cancelOnClose(res))
    if (result.status === 'connected') changed()
    res.json(result)
  })
  api.post(oauth + '/cancel', (req, res) => {
    kit.cancelMcp(attempt.parse(req.body).handle)
    res.status(204).end()
  })
  api.post('/connectors/mcp/preview', (req, res) => {
    res.json(kit.previewMcp(scan.parse(req.body)))
  })
  api.delete('/connectors/mcp/preview/:batch', (req, res) => {
    kit.discardMcp(z.uuid().parse(req.params.batch))
    res.json({ ok: true })
  })
  api.post('/connectors/mcp/import', async (req, res) => {
    const connector = await kit.importMcp(review.parse(req.body), cancelOnClose(res))
    changed()
    res.json(connector)
  })
}
