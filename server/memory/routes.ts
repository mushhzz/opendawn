import type { Router } from 'express'
import { z } from 'zod'
import { AppError, type Store } from '../store.ts'
import { decideChatMemory, listChatMemory } from './index.ts'
import { changeWorkMemory, workMemoryState } from './work-store.ts'

const decision = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('approve'), source: z.uuid(), replaces: z.uuid().optional() }),
  z.strictObject({ action: z.literal('dismiss'), source: z.uuid() }),
  z.strictObject({ action: z.literal('forget'), source: z.uuid() }),
])

export function registerChatMemory(api: Router, s: Store) {
  // A normal retry replays the original compose text using today's provider.
  // Memory statements and protected answers must stay on the typed path.
  api.post('/messages/:id/retry', (req, _res, next) => {
    const id = req.params.id
    const source = s.jobForMessage(id)?.input
    if (s.get('messages', id)?.memoryControl || (source && s.get('messages', source)?.memoryControl))
      throw new AppError('Type a new message in this channel to use memory again.', 409)
    next()
  })
  api.use('/chat-memory', (req, _res, next) => {
    if (
      req.get('x-opendawn') !== '1' ||
      req.get('x-opendawn-workspace') !== s.workspaceId ||
      (req.method !== 'GET' && (req.get('origin') !== 'http://' + req.get('host') || !req.is('application/json')))
    )
      throw new AppError('Open Memory in this workspace to review preferences.', 403)
    next()
  })
  api.get('/chat-memory', (_req, res) => {
    res.json(listChatMemory(s))
  })
  api.post('/chat-memory', (req, res) => {
    decideChatMemory(s, decision.parse(req.body))
    res.status(204).end()
  })
  api.get('/chat-memory/work', (_req, res) => {
    res.json(workMemoryState(s))
  })
  api.post('/chat-memory/work', (req, res) => {
    res.json(changeWorkMemory(s, req.body))
  })
}
