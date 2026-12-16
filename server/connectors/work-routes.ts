import type { Router, Response } from 'express'
import { z } from 'zod'
import { workServices } from '../../shared/connectors.ts'
import type { Connectors } from './index.ts'

const connection = z
  .object({
    service: z.enum(workServices),
    target: z.string().min(1).max(2048),
    token: z.string().max(8192).optional(),
    briefs: z.boolean().default(false),
  })
  .strict()

const attempt = z.object({ handle: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict()

function cancelOnClose(res: Response): AbortSignal {
  const controller = new AbortController()
  res.once('close', () => {
    if (!res.writableEnded) controller.abort()
  })
  return controller.signal
}

/** No credential-bearing payload may pass through chat, model tools or the action queue. */
export function registerWorkConnections(api: Router, kit: Connectors, changed: () => void) {
  api.post('/connectors/microsoft/start', async (req, res) => {
    const input = z
      .object({
        services: z
          .array(z.enum(['mail', 'event']))
          .min(1)
          .max(2),
        briefs: z.boolean().default(false),
      })
      .strict()
      .parse(req.body)
    res.json(await kit.beginMicrosoft(input, cancelOnClose(res)))
  })
  api.post('/connectors/microsoft/poll', async (req, res) => {
    res.json(await kit.pollMicrosoft(attempt.parse(req.body).handle, cancelOnClose(res)))
  })
  api.post('/connectors/microsoft/cancel', (req, res) => {
    kit.cancelMicrosoft(attempt.parse(req.body).handle)
    res.status(204).end()
  })
  api.post('/connectors/microsoft/confirm', (req, res) => {
    const { handle, account } = attempt.extend({ account: z.string().max(254) }).parse(req.body)
    const result = kit.confirmMicrosoft(handle, account)
    changed()
    res.json(result)
  })
  api.post('/connectors/work', async (req, res) => {
    const result = await kit.connectWork(connection.parse(req.body), cancelOnClose(res))
    changed()
    res.json(result)
  })
  api.post('/connectors/work/:id/briefs', (req, res) => {
    const { briefs } = z.object({ briefs: z.boolean() }).strict().parse(req.body)
    const result = kit.workBriefs(req.params.id, briefs)
    changed()
    res.json(result)
  })
}
