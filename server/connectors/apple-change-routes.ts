import type { Router, Response } from 'express'
import { z } from 'zod'
import type { Connectors } from './index.ts'

const source = { sourceId: z.string().min(1).max(16_384), revision: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }
const request = z.discriminatedUnion('operation', [
  z.object({ ...source, operation: z.literal('reschedule'), next: z.string().min(10).max(19) }).strict(),
  z.object({ ...source, operation: z.literal('delete') }).strict(),
])
const decision = z.object({ id: z.string().uuid() }).strict()

function session(res: Response) {
  const controller = new AbortController()
  res.once('close', () => {
    if (!res.writableEnded) controller.abort()
  })
  return controller.signal
}

/** Deliberately separate from chat, generic review actions, schedules and tools.
 * A valid confirmation still requires a separate active-window macOS sheet. */
export function registerAppleChanges(
  api: Router,
  kit: Connectors,
  changed: () => void,
  checkStart?: (start: string) => void,
) {
  api.post('/sources/apple/review', async (req, res) => {
    res.json(await kit.reviewAppleChange(request.parse(req.body), session(res), checkStart))
  })
  api.post('/sources/apple/confirm', async (req, res) => {
    const result = await kit.confirmAppleChange(decision.parse(req.body).id, session(res), checkStart)
    changed()
    res.json(result)
  })
  api.post('/sources/apple/cancel', (req, res) => {
    kit.cancelAppleChange(decision.parse(req.body).id)
    res.status(204).end()
  })
}
