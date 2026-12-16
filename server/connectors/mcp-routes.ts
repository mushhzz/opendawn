import type { Router } from 'express'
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

export function registerMcpImports(api: Router, kit: Connectors, changed: () => void) {
  api.post('/connectors/mcp/preview', (req, res) => {
    res.json(kit.previewMcp(scan.parse(req.body)))
  })
  api.delete('/connectors/mcp/preview/:batch', (req, res) => {
    kit.discardMcp(z.uuid().parse(req.params.batch))
    res.json({ ok: true })
  })
  api.post('/connectors/mcp/import', async (req, res) => {
    const cancel = new AbortController()
    res.once('close', () => {
      if (!res.writableEnded) cancel.abort()
    })
    const connector = await kit.importMcp(review.parse(req.body), cancel.signal)
    changed()
    res.json(connector)
  })
}
