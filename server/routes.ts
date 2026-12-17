import express, { type Express, type Response } from 'express'
import { z } from 'zod'
import { Store, entity, AppError } from './store.ts'
import type { Worker } from './worker.ts'
import { discoverProviders } from './providers/index.ts'
import { isRunning, artifactKinds, hasStartSource } from '../shared/app.ts'
import { isRemote } from '../shared/goals.ts'
import { nextTaskPage } from './task-list.ts'
import { availableFindings } from './proactive/evidence.ts'
import { registerAppleChanges } from './connectors/apple-change-routes.ts'
import { registerMcpImports } from './connectors/mcp-routes.ts'
import { registerWorkConnections } from './connectors/work-routes.ts'
import { registerGoals, cancelGoal } from './goals/state.ts'
import { registerQuiet } from './quiet.ts'
import { registerWorkflows } from './workflows/index.ts'
import { observeWatches, registerWatches } from './watches/index.ts'
import { reviewWatchDraft } from './watches/reply.ts'
import { registerChatMemory } from './memory/routes.ts'
import { suggestMail } from './mail-suggestions.ts'
import { reviewUpdate } from './proactive/review.ts'
import { searchRouter } from './browser/search.ts'
import { handoffContext, assertQueuedHandoff } from './projects/handoff.ts'
import { Inbox, inboxRouter } from './inbox.ts'
import { invoiceRouter } from './invoices.ts'
import { transcribe } from './voice.ts'
import { decodeVoiceMessage, maxVoiceRequest, playRecording } from './voice-messages.ts'
import { decide, prepare, reviewSchema, reconcileReview } from './reviews.ts'
import { enqueue, newTask, createRoutine } from './intent.ts'
import { nextDue } from './time.ts'
import { importPast, searchPast, getPast, removePast } from './past.ts'
import { attach, inspectAttachment, readFile, version, MAX_FILE, writeArtifact, exportFile } from './files.ts'
import {
  snapshot,
  checkChannel,
  validateParent,
  blockBusy,
  removeChannel,
  removeTask,
  purgeUnused,
  duplicate,
  removeArtifact,
  updateRoutine,
  inboxExamples,
} from './workspace.ts'
import * as v from './schema.ts'
import { checkStandingRules } from './rules.ts'
import { ruleWindow } from '../shared/rules.ts'

function download(res: Response, name: string, type: string, bytes: Buffer, inline = false) {
  res.set('Content-Security-Policy', "default-src 'none'; sandbox")
  res.set(
    'Content-Disposition',
    (inline ? 'inline' : 'attachment') +
      `; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (ch) => '%' + ch.charCodeAt(0).toString(16))}`,
  )
  res.type(type).send(bytes)
}
const noContent = (r: Response) => r.status(204).end()
function checkReview(s: Store, id: string, updatedAt: number) {
  const a = s.need('approvals', id)
  if (a.updatedAt !== updatedAt) throw new AppError('This request has changed. Please reopen it.', 409)
  return a
}

export function routes(app: Express, w: Worker) {
  const s = w.store,
    kit = w.kit
  const api = express.Router()
  const inbox = new Inbox(s, kit)
  const webSearch = searchRouter()
  app.use('/api', api)
  api.get('/health', (req, res) => {
    const challenge = req.get('X-OpenDawn-Workspace-Challenge')
    const port = req.socket.localPort
    if (
      challenge &&
      port &&
      req.method === 'GET' &&
      req.socket.localAddress === '127.0.0.1' &&
      req.get('host') === '127.0.0.1:' + port &&
      !req.get('origin') &&
      !req.get('sec-fetch-site')
    ) {
      const proof = kit.workspaceProof(challenge, port)
      if (proof) res.set('X-OpenDawn-Workspace-Proof', proof)
    }
    res.json({ app: 'opendawn', ok: true })
  })
  api.get('/state', (_req, res) => {
    res.json(snapshot(w))
  })
  api.post('/past', (req, res) => {
    res.json(importPast(s, req.body))
  })
  api.get('/past', (req, res) => {
    const query = z
      .object({
        q: z.string().max(500).default(''),
        limit: z.coerce.number().int().min(1).max(100).default(40),
        offset: z.coerce.number().int().min(0).max(5000).default(0),
      })
      .parse(req.query)
    res.json(searchPast(s, query.q, query.limit, query.offset))
  })
  api.get('/past/:id', (req, res) => {
    res.json(getPast(s, req.params.id))
  })
  api.delete('/past/:id', (req, res) => {
    removePast(s, req.params.id)
    noContent(res)
  })
  api.get('/models', async (_req, res) => {
    res.set('Cache-Control', 'no-store').json(await discoverProviders())
  })
  api.post('/models/test', async (req, res) => {
    const { model, confirmOnline } = z
      .strictObject({ model: v.modelConfig, confirmOnline: z.literal(true).optional() })
      .parse(req.body)
    if (['claude', 'codex'].includes(model.provider) && !confirmOnline)
      throw new AppError('Confirm the online test first.')
    const workspace = s.workspaceId
    const result = await w.withModelPreview(model, sourceSignal(res), async (signal) => {
      const system = 'This is a connection test. Reply with the requested word only.'
      const content = 'Reply OK.'
      const started = Date.now()
      let characters = 0,
        received = false
      for await (const chunk of w.stream({
        config: model,
        system,
        messages: [{ role: 'user', content }],
        signal,
        maxTokens: 32,
        thinking: false,
      })) {
        signal.throwIfAborted()
        if (chunk.trim()) received = true
        characters += chunk.length
        if (characters > 4096) throw new AppError('The test response was unexpectedly large.', 502)
      }
      signal.throwIfAborted()
      if (!received) throw new AppError('The model returned an empty response.', 502)
      if (s.workspaceId !== workspace) throw new AppError('The workspace changed. Try again.', 409)
      const elapsed = Date.now() - started
      s.countUsage(model, system.length + content.length, characters, elapsed)
      return { elapsed }
    })
    res.set('Cache-Control', 'no-store').json(result)
  })
  api.patch('/settings', (req, res) => {
    const patch = v.settings.parse(req.body)
    if (
      patch.model &&
      ['codex', 'claude'].includes(patch.model.provider) &&
      s.settings.model.provider !== patch.model.provider &&
      req.body.confirmOnline !== true
    )
      throw new AppError('Confirm that you want to send context to this online provider.')
    s.atomic(() => {
      const previous = s.settings
      const prefs = { ...previous, ...patch }
      s.meta('preferences', prefs)
      if (prefs.quietEnd !== previous.quietEnd || prefs.quietStart !== previous.quietStart) {
        for (const r of s.all('routines')) {
          if (r.deletedAt || !['brief', 'checkin'].includes(r.kind)) continue
          const schedule =
            r.kind === 'brief' && r.schedule.type === 'weekly' && prefs.quietEnd !== previous.quietEnd
              ? { ...r.schedule, time: prefs.quietEnd }
              : r.schedule
          s.patch('routines', r.id, { schedule, next: r.enabled ? nextDue(schedule, prefs.timezone) : null })
        }
      }
      if (prefs.timezone !== previous.timezone || previous.background !== prefs.background) {
        for (const r of s.all('routines'))
          if (r.enabled && !r.deletedAt && r.schedule.type !== 'once')
            s.patch('routines', r.id, { next: nextDue(r.schedule, prefs.timezone) })
      }
      if (!prefs.background) s.stopScheduled()
    })
    if (patch.parallelLocal) w.kick()
    res.json(s.settings)
  })
  api.get('/export', (_req, res) => {
    const { browser, options, ...data } = snapshot(w)
    const backup = { ...data, versions: s.all('versions'), comments: s.all('comments') }
    download(
      res,
      'opendawn-' + new Date().toISOString().slice(0, 10) + '.json',
      'application/json',
      Buffer.from(JSON.stringify(backup, null, 2)),
    )
  })
  let pendingUploads = 0
  function guardReset() {
    if (pendingUploads)
      throw new AppError('Wait for attachments to finish uploading and processing, then reset the workspace.', 409)
    blockBusy(w)
    inbox.guard()
  }
  api.post('/reset', async (req, res) => {
    if (req.body.confirm !== 'DELETE') throw new AppError('Type DELETE to continue.')
    guardReset()
    await w.browser.close()
    guardReset()
    s.reset(() => {
      kit.resetStorage()
      s.meta('inboxInitialized', true)
    })
    kit.finishReset()
    inbox.clear()
    webSearch.clearResearch()
    noContent(res)
  })
  api.post('/channels', (req, res) => {
    const data = v.channel.parse(req.body)
    const parent = data.parent || undefined
    validateParent(s, parent, data.kind)
    const location = z.string().trim().max(2048).optional().parse(req.body.path)
    const channel = s.atomic(() => {
      const channel = s.put('channels', {
        ...entity(),
        pinned: false,
        archived: false,
        instructions: '',
        color: 'blue',
        icon: data.kind === 'session' ? 'code' : 'hash',
        ...data,
        parent,
        lastRead: Date.now(),
      })
      if (data.kind === 'session') w.projects.connect(channel.id, location || undefined)
      return channel
    })
    res.json(channel)
  })
  api.patch('/channels/:id', (req, res) => {
    const current = s.need('channels', req.params.id)
    const data = v.channel.omit({ kind: true }).partial().extend({ read: z.boolean().optional() }).parse(req.body)
    const { read, parent, ...rest } = data
    if (current.kind === 'main' && (data.title || data.archived || parent))
      throw new AppError('Everything is the main thread.')
    if (data.archived) blockBusy(w, current.id)
    validateParent(s, parent || undefined, current.kind)
    res.json(
      s.patch('channels', current.id, {
        ...rest,
        ...(parent === undefined ? {} : { parent: parent || undefined }),
        ...(read ? { lastRead: Date.now() } : {}),
      }),
    )
  })
  api.delete('/channels/:id', (req, res) => {
    removeChannel(w, s.need('channels', req.params.id))
    noContent(res)
  })
  api.get('/projects/:id/context', (req, res) => {
    res.json(handoffContext(s, w.projects, req.params.id))
  })
  api.get('/projects/:id', (req, res) => {
    const id = req.params.id
    const project = w.projects.get(id)
    let listing, warning
    try {
      listing = project ? w.projects.files(id) : undefined
    } catch (error) {
      warning = error instanceof AppError ? error.message : 'Project folder unavailable.'
    }
    res.json({ project, listing, warning, reviews: w.projects.reviews(id) })
  })
  api.put('/projects/:id', (req, res) => {
    const c = s.need('channels', req.params.id)
    if (c.kind !== 'session') throw new AppError('Projects require a coding session.')
    blockBusy(w, c.id)
    const paths = z.array(z.string().min(1).max(512)).max(8).parse(req.body.paths)
    const project = w.projects.select(c.id, paths)
    res.json(project)
  })
  api.post('/projects/:id/decide', (req, res) => {
    const { proposal, paths } = z
      .object({ proposal: v.id, paths: z.array(z.string().max(512)).max(8) })
      .parse(req.body)
    const review = w.projects.decide(req.params.id, proposal, paths)
    res.json(review)
  })
  registerGoals(api, w, (token) => webSearch.consumeResearch(token))
  registerQuiet(api, s, kit)
  registerWorkflows(api, s)
  registerWatches(api, s, kit)
  api.post('/messages/:id/review-reply', async (req, res) => {
    res.json(await reviewWatchDraft(s, kit, req.params.id, req.body, sourceSignal(res)))
  })
  registerChatMemory(api, s)
  api.post('/messages/:id/more-tasks', (req, res) => {
    res.json(nextTaskPage(s, kit, req.params.id))
  })
  api.post('/messages', (req, res) => {
    const { typed, ...c } = v.message.parse(req.body)
    if (c.browser && (!c.browserSession || w.browser.status().sessionId !== c.browserSession))
      throw new AppError('This browser session has closed. Open a new page to continue.', 409)
    const m = enqueue(s, c, {
      desktopChat: typed && req.get('x-opendawn-workspace') === s.workspaceId,
      chatConnections: () => kit.list(),
      projects: w.projects,
      consumeResearch: (token) => webSearch.consumeResearch(token),
    })
    w.kick()
    res.json(m)
  })
  api.post(
    '/voice-messages',
    express.raw({ type: 'application/octet-stream', limit: maxVoiceRequest }),
    (req, res) => {
      const { compose, recording } = decodeVoiceMessage(s, req.body)
      const m = enqueue(s, compose, { projects: w.projects, recording })
      w.kick()
      res.json(m)
    },
  )
  api.get('/messages/:id/voice', (req, res) => playRecording(s, req.params.id, req, res))
  api.post('/messages/:id/stop', (req, res) => {
    w.stopMessage(req.params.id)
    noContent(res)
  })
  api.post('/messages/:id/retry', (req, res) => {
    const original = s.need('messages', req.params.id)
    const job = s.jobForMessage(original.id)
    if (!job || isRunning(original.status)) throw new AppError('This message can’t be retried.')
    if (job.mode === 'goal') throw new AppError('Use the goal card to resume or start a new goal.', 409)
    if (job.phone) throw new AppError('Send a new message from the phone to retry.', 409)
    if (job.watchRequest) throw new AppError('Send a new message in chat to request this watch again.', 409)
    if (job.taskListId || original.taskList)
      throw new AppError('Ask for the current task list again in chat.', 409)
    if (original.searchReading)
      throw new AppError('Select your search results again to review and share fresh excerpts.', 409)
    if (
      job.mode === 'readBrowser' &&
      (!original.browserSession || original.browserSession !== w.browser.status().sessionId)
    )
      throw new AppError('Open the website again before retrying.')
    if (job.handoffGuard) assertQueuedHandoff(s, w.projects, job.compose.channel, job.handoffGuard)
    if (original.approval) throw new AppError('Use the review card for this action.')
    const m = enqueue(
      s,
      {
        ...job.compose,
        task: job.task,
        idempotencyKey: undefined,
        browser: job.mode === 'readBrowser' || undefined,
        browserSession: original.browserSession,
        artifact: original.artifact || job.compose.artifact,
      },
      {
        reference: job.reference,
        handoffGuard: job.handoffGuard,
        noInput: true,
        force: true,
        threadOnly: job.threadOnly,
        routine: job.routine ? s.get('routines', job.routine) : undefined,
      },
    )
    w.kick()
    res.json(m)
  })
  api.patch('/messages/:id', (req, res) => {
    const m = s.need('messages', req.params.id)
    const { saved, reaction } = z
      .object({
        saved: z.boolean().optional(),
        reaction: z.enum(['thumbs-up', 'thumbs-down', 'heart', 'check', 'laugh', 'idea']).optional(),
      })
      .parse(req.body)
    const reactions = new Set(m.reactions)
    if (reaction) {
      if (reactions.has(reaction)) reactions.delete(reaction)
      else reactions.add(reaction)
    }
    res.json(s.patch('messages', m.id, { reactions: Array.from(reactions), saved: saved ?? m.saved }))
  })
  api.delete('/messages/:id', (req, res) => {
    const m = s.need('messages', req.params.id)
    if (isRunning(m.status)) throw new AppError('Stop this message before deleting it.')
    if (
      m.goal ||
      (m.task && s.get('tasks', m.task)?.goal && s.jobForMessage(s.need('tasks', m.task).goal!)?.input === m.id)
    )
      throw new AppError('Delete the goal from Tasks to remove the full plan and its messages.', 409)
    if (m.approval && s.get('approvals', m.approval)?.state === 'running')
      throw new AppError('Wait for this action to finish.')
    s.atomic(() => {
      if (m.approval) {
        const a = s.get('approvals', m.approval)
        s.remove('approvals', m.approval)
        if (a && (a.state === 'pending' || a.state === 'later')) reconcileReview(s, a.task, 'Review removed')
      }
      s.remove('messages', m.id)
      s.removeWhere(
        'jobs',
        (j) => j.output === m.id || (j.input === m.id && !['queued', 'running'].includes(j.state)),
      )
      purgeUnused(s, m.attachments || [])
    })
    noContent(res)
  })
  api.post('/tasks', (req, res) => {
    const d = v.task.parse(req.body)
    checkChannel(s, d.channel)
    const c = {
      text: d.prompt,
      channel: d.channel,
      attachments: d.attachments,
      sourceId: d.sourceId,
      intent: 'task' as const,
    }
    const t = s.atomic(() => {
      const added = newTask(s, c, 'later', 'Saved for later')
      s.patch('tasks', added.id, { priority: d.priority || false, title: d.title || added.title })
      if (!d.later) enqueue(s, { ...c, task: added.id })
      return s.need('tasks', added.id)
    })
    w.kick()
    res.json(t)
  })
  api.post('/tasks/:id/start', (req, res) => {
    const t = s.need('tasks', req.params.id)
    if (
      req.body?.updatedAt !== undefined &&
      (t.updatedAt !== req.body.updatedAt ||
        !['suggested', 'later'].includes(t.status) ||
        !hasStartSource(t) ||
        isRemote(s.settings.model) ||
        !availableFindings(s, kit, [t], Date.now()).has(t.id))
    )
      throw new AppError('This suggestion changed. Check the task before starting it.', 409)
    if (t.goal) throw new AppError('Use the goal card to start or resume this work.', 409)
    if (isRunning(t.status)) throw new AppError('This task is already running.', 409)
    const pending = s
      .all('approvals')
      .find((a) => a.task === t.id && ['pending', 'later', 'running'].includes(a.state))
    if (pending) {
      if (pending.state === 'later') s.patch('approvals', pending.id, { state: 'pending' })
      res.json(s.patch('tasks', t.id, { status: 'input', summary: 'Waiting for your input' }))
      return
    }
    enqueue(
      s,
      {
        channel: t.channel,
        text: t.prompt,
        task: t.id,
        intent: 'task',
        kind: t.kind,
        artifact: t.artifact,
        sourceId: t.sourceId,
        attachments: t.attachments,
      },
      { noInput: t.status === 'suggested' || t.status === 'later' },
    )
    w.kick()
    res.json(s.need('tasks', t.id))
  })
  api.patch('/tasks/:id', (req, res) => {
    const t = s.need('tasks', req.params.id)
    const patch = v.updateTask.parse(req.body)
    if (patch.channel) checkChannel(s, patch.channel)
    if (patch.status || patch.channel) blockBusy(w, t.channel, t.id)
    s.atomic(() => {
      const pending = s.all('approvals').filter((a) => a.task === t.id && ['pending', 'later'].includes(a.state))
      if (t.goal && patch.channel && patch.channel !== t.channel)
        throw new AppError('Goals stay in their original conversation.', 409)
      if (patch.status === 'done' || patch.status === 'archived') {
        if (t.goal) {
          const job = s.jobForMessage(t.goal)
          if (job) cancelGoal(s, job, 'The goal was closed from Tasks.')
        }
        for (const a of pending) s.patch('approvals', a.id, { state: 'declined' })
      }
      if (patch.channel && patch.channel !== t.channel) {
        for (const m of s.all('messages'))
          if (m.task === t.id || m.suggestion === t.id) s.patch('messages', m.id, { channel: patch.channel })
        for (const a of s.all('approvals'))
          if (a.task === t.id) s.patch('approvals', a.id, { channel: patch.channel })
        for (const j of s.all('jobs'))
          if (j.task === t.id) s.patch('jobs', j.id, { compose: { ...j.compose, channel: patch.channel } })
      }
      s.patch('tasks', t.id, patch)
    })
    res.json(s.need('tasks', t.id))
  })
  api.delete('/tasks/:id', (req, res) => {
    const t = s.need('tasks', req.params.id)
    blockBusy(w, t.channel, t.id)
    const ids = [
      ...new Set([
        ...(t.attachments || []),
        ...s
          .all('messages')
          .filter((m) => m.task === t.id)
          .flatMap((m) => m.attachments || []),
      ]),
    ]
    s.atomic(() => {
      removeTask(s, t)
      purgeUnused(s, ids)
    })
    noContent(res)
  })
  api.post('/routines', (req, res) => {
    const d = v.routine.parse(req.body)
    checkChannel(s, d.channel)
    res.json(createRoutine(s, d))
  })
  api.patch('/routines/:id', (req, res) => {
    const id = req.params.id,
      data = v.routineEdit.parse(req.body)
    res.json(
      s.atomic(() => {
        const updated = updateRoutine(s, id, data)
        if (!updated.enabled) s.stopScheduled(id)
        return updated
      }),
    )
  })
  api.post('/routines/:id/run', (req, res) => {
    const r = s.need('routines', req.params.id)
    if (r.deletedAt) throw new AppError('Restore this schedule first.')
    const msg = w.runRoutine(r)
    if (!msg) throw new AppError('This schedule is already running.', 409)
    w.kick()
    res.json(msg)
  })
  api.delete('/routines/:id', (req, res) => {
    const id = req.params.id
    s.need('routines', id)
    s.atomic(() => {
      s.stopScheduled(id)
      s.patch('routines', id, { enabled: false, deletedAt: Date.now(), next: null })
    })
    noContent(res)
  })
  api.post('/notes', (req, res) => {
    const note = v.note.parse(req.body)
    if (note.enforce && (note.kind !== 'rule' || !ruleWindow(note.body)))
      throw new AppError('This wording can only be used as model guidance.')
    res.json(s.put('notes', { ...entity(), ...note }))
  })
  api.patch('/notes/:id', (req, res) => {
    const prior = s.need('notes', req.params.id)
    const patch = v.note.omit({ kind: true }).partial().parse(req.body)
    if (patch.body !== undefined && prior.body !== patch.body && patch.enforce === undefined) patch.enforce = false
    if (patch.enforce && (prior.kind !== 'rule' || !ruleWindow(patch.body ?? prior.body)))
      throw new AppError('This wording can only be used as model guidance.')
    res.json(s.patch('notes', req.params.id, patch))
  })
  api.delete('/notes/:id', (req, res) => {
    s.remove('notes', req.params.id)
    noContent(res)
  })
  const attachmentBody = express.raw({ type: 'application/octet-stream', limit: MAX_FILE })
  api.post('/attachments', async (req, res) => {
    pendingUploads++
    try {
      await new Promise<void>((resolve, reject) =>
        attachmentBody(req, res, (error) => (error ? reject(error) : resolve())),
      )
      if (!Buffer.isBuffer(req.body)) throw new AppError('Attach a file.')
      res.json(await attach(s, v.title.max(255).parse(req.query.name), req.body))
    } finally {
      pendingUploads--
    }
  })
  // Preview before committing an editable copy. A Make upload is converted
  // directly from memory and never inserted into the attachment store.
  const sheetIndex = z.coerce.number().int().min(0).max(5000).default(0)
  async function previewImport(
    res: Response,
    sheet: number,
    read: (signal: AbortSignal) => ReturnType<typeof readFile> | ReturnType<typeof inspectAttachment>,
  ) {
    if (res.destroyed) return
    const cancel = new AbortController()
    const close = () => {
      if (!res.writableEnded) cancel.abort()
    }
    res.once('close', close)
    try {
      const { editableFile } = await import('./files/import.ts')
      cancel.signal.throwIfAborted()
      const copy = await editableFile(await read(cancel.signal), sheet, cancel.signal)
      if (!cancel.signal.aborted) res.json(copy)
    } catch (error) {
      if (!cancel.signal.aborted) throw error
    } finally {
      res.off('close', close)
    }
  }
  api.post(
    '/import-preview',
    express.raw({ type: 'application/octet-stream', limit: MAX_FILE }),
    async (req, res) => {
      if (!Buffer.isBuffer(req.body)) throw new AppError('Choose a file to import.')
      await previewImport(res, sheetIndex.parse(req.query.sheet), (signal) =>
        inspectAttachment(v.title.max(255).parse(req.query.name), req.body, signal, 'import'),
      )
    },
  )
  api.post('/attachments/:id/import-preview', async (req, res) => {
    await previewImport(res, sheetIndex.parse(req.query.sheet), () => readFile(s, req.params.id))
  })
  api.get('/attachments/:id', (req, res) => {
    const file = readFile(s, req.params.id)
    download(res, file.meta.name, file.meta.type, file.bytes, file.meta.image && req.query.inline === '1')
  })
  api.delete('/attachments/:id', (req, res) => {
    purgeUnused(s, [req.params.id])
    noContent(res)
  })
  api.post(
    '/transcribe',
    express.raw({ type: 'application/octet-stream', limit: 180 * 16000 * 2 }),
    async (req, res) => {
      try {
        res.json({ text: await transcribe(req.body) })
      } catch (err) {
        throw new AppError(err instanceof Error ? err.message : 'Could not transcribe audio.')
      }
    },
  )
  api.post('/artifacts', (req, res) => {
    const { body, channel, title, kind } = z
      .object({ body: v.fileEdit.shape.body, channel: v.id, title: v.title, kind: z.enum(artifactKinds) })
      .parse(req.body)
    checkChannel(s, channel)
    res.json(writeArtifact(s, { title, channel, kind }, body, 'you'))
  })
  api.get('/artifacts/:id', (req, res) => {
    const file = s.need('artifacts', req.params.id)
    const current = version(
      s,
      file.id,
      req.query.version ? z.coerce.number().int().positive().parse(req.query.version) : undefined,
    )
    const versions = s.db
      .prepare(
        "SELECT id,json_extract(value,'$.version') AS version,json_extract(value,'$.by') AS 'by',json_extract(value,'$.createdAt') AS createdAt FROM items WHERE kind='versions' AND json_extract(value,'$.artifact')=? ORDER BY version DESC",
      )
      .all(file.id)
    res.json({ file, current, versions, comments: s.all('comments').filter((c) => c.artifact === file.id) })
  })
  api.get('/artifacts/:id/download', async (req, res) => {
    const file = s.need('artifacts', req.params.id)
    const current = version(
      s,
      file.id,
      req.query.version ? z.coerce.number().int().positive().parse(req.query.version) : undefined,
    )
    const out = await exportFile(file, current.body, z.string().optional().parse(req.query.format))
    download(res, out.name, out.type, out.content)
  })
  api.patch('/artifacts/:id', (req, res) => {
    const d = z
      .object({ title: v.title.optional(), pinned: z.boolean().optional(), open: z.boolean().optional() })
      .parse(req.body)
    const { open, ...changes } = d
    const item = s.need('artifacts', req.params.id)
    res.json(open ? s.put('artifacts', { ...item, openedAt: Date.now() }) : s.patch('artifacts', item.id, changes))
  })
  api.put('/artifacts/:id', (req, res) => {
    const a = s.need('artifacts', req.params.id)
    const d = v.fileEdit.parse(req.body)
    res.json(writeArtifact(s, { ...a, version: d.version }, d.body, 'you'))
  })
  api.post('/artifacts/:id/duplicate', (req, res) => {
    res.json(s.atomic(() => duplicate(s, req.params.id)))
  })
  api.post('/artifacts/:id/comments', (req, res) => {
    const f = s.need('artifacts', req.params.id)
    res.json(
      s.put('comments', {
        ...entity(),
        artifact: f.id,
        resolved: false,
        text: v.prompt.max(2000).parse(req.body.text),
      }),
    )
  })
  api.patch('/comments/:id', (req, res) => {
    res.json(s.patch('comments', req.params.id, { resolved: z.boolean().parse(req.body.resolved) }))
  })
  api.delete('/artifacts/:id', (req, res) => {
    const id = req.params.id
    if (s.liveJobs().some((j) => j.compose.artifact === id || j.reference?.id === id))
      throw new AppError('This file is being edited. Stop the edit first.')
    s.atomic(() => removeArtifact(s, id))
    noContent(res)
  })
  api.post('/connectors/folder', (req, res) => {
    const result =
      req.body.builtin === 'examples'
        ? inboxExamples(w)
        : req.body.builtin === 'inbox'
          ? kit.connectInbox()
          : kit.connectFolder(z.string().max(2048).parse(req.body.path))
    s.touch()
    res.json(result)
  })
  function guardDisconnect(id: string) {
    inbox.guard()
    if (
      s
        .all('approvals')
        .some((a) => a.state === 'running' && 'connectorId' in a.action && a.action.connectorId === id)
    )
      throw new AppError('Wait for the approved action to finish before changing this connection.', 409)
  }
  registerMcpImports(api, kit, () => s.touch())
  api.post('/connectors/mcp', async (req, res) => {
    const cancel = new AbortController()
    res.once('close', () => {
      if (!res.writableEnded) cancel.abort(new AppError('Connection setup was cancelled.'))
    })
    const result = await kit.connectMcp(v.mcp.parse(req.body), cancel.signal)
    s.touch()
    res.json(result)
  })
  registerWorkConnections(api, kit, () => s.touch())
  registerAppleChanges(
    api,
    kit,
    () => s.touch(),
    (start) => checkStandingRules(s, { type: 'create_event', start }),
  )
  api.post('/connectors/google', (req, res) => {
    res.json(
      kit.beginGoogle('http://' + req.get('host') + '/api/connectors/google/callback', v.google.parse(req.body)),
    )
  })
  api.get('/connectors/google/callback', async (req, res) => {
    try {
      let old: string | undefined
      await kit.finishGoogle(z.string().parse(req.query.code), z.string().parse(req.query.state), (id) => {
        guardDisconnect(id)
        old = id
      })
      if (old) inbox.clear(old)
      s.touch()
      res.redirect('/?google=connected')
    } catch {
      res.redirect('/?google=failed')
    }
  })
  api.delete('/connectors/:id', (req, res) => {
    guardDisconnect(req.params.id)
    kit.disconnect(req.params.id)
    inbox.clear(req.params.id)
    s.touch()
    noContent(res)
  })
  function sourceSignal(res: Response) {
    const cancel = new AbortController()
    res.once('close', () => {
      if (!res.writableEnded) cancel.abort(new AppError('Source request cancelled.'))
    })
    return cancel.signal
  }
  api.post('/sources', async (req, res) => {
    const { query, ...options } = v.source.parse(req.body)
    const opts = { ...options, timeZone: s.settings.timezone, limit: 50, signal: sourceSignal(res) }
    const result = query ? await kit.search(query, opts) : await kit.recent(opts)
    opts.signal.throwIfAborted()
    observeWatches(s, result.items)
    res.json(result)
  })
  api.post('/sources/detail', async (req, res) => {
    const signal = sourceSignal(res)
    const { item, mailView } = await kit.displayDetail(z.string().max(16384).parse(req.body.id), signal)
    signal.throwIfAborted()
    observeWatches(s, [item])
    res.json({ ...item, mailView })
  })
  api.post('/approvals', (req, res) => {
    const d = z.object({ channel: v.id, action: reviewSchema }).parse(req.body)
    checkChannel(s, d.channel)
    const a = s.atomic(() => {
      const a = prepare(s, kit, d.channel, undefined, d.action)
      s.addMessage({
        channel: a.channel,
        text: 'Review this action before continuing.',
        role: 'assistant',
        approval: a.id,
      })
      return a
    })
    res.json(a)
  })
  api.post('/approvals/:id/suggest', async (req, res) => {
    res.json(await suggestMail(w, req.params.id, req.body, sourceSignal(res)))
  })
  api.post('/approvals/:id/evidence', async (req, res) => {
    res.json(await reviewUpdate(w, req.params.id, req.body, sourceSignal(res)))
  })
  api.put('/approvals/:id', (req, res) => {
    const a = checkReview(s, req.params.id, v.revision.parse(req.body.updatedAt))
    res.json(
      s.atomic(() => {
        const updated = prepare(s, kit, a.channel, a.task, reviewSchema.parse(req.body.action), a)
        reconcileReview(s, a.task, 'Review updated')
        return updated
      }),
    )
  })
  api.post('/approvals/:id/decide', async (req, res) => {
    const d = z
      .object({ decision: z.enum(['approve', 'decline', 'later', 'undo']), updatedAt: v.revision })
      .parse(req.body)
    const result = await decide(s, kit, req.params.id, d.decision, d.updatedAt)
    w.kick()
    res.json(result)
  })
  api.use('/web-search', webSearch)
  api.use('/invoices', invoiceRouter())
  api.use('/inbox', inboxRouter(inbox))
  api.use('/browser', w.browser.router)
  api.use((_req, res) => {
    res.status(404).json({ error: 'Unknown API route.' })
  })
  return () => webSearch.clearResearch()
}
