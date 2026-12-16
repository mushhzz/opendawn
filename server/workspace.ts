import type { Worker } from './worker.ts'
import { Store, type Tables, AppError, entity, short } from './store.ts'
import { mainId, type Workspace, type Channel, type Task } from '../shared/app.ts'
import { pastCount } from './past.ts'
import { voiceReady } from './voice.ts'
import { validateRoutine } from './intent.ts'
import { nextDue, zoned } from './time.ts'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'

export function snapshot(w: Worker): Workspace {
  const s = w.store
  return {
    revision: s.revision,
    settings: s.settings,
    pastCount: pastCount(s),
    channels: s.all('channels'),
    messages: s.all('messages'),
    approvals: s.all('approvals'),
    artifacts: s.all('artifacts'),
    attachments: s.all('attachments'),
    tasks: s.all('tasks'),
    routines: s.all('routines').filter((r) => !r.deletedAt || Date.now() - r.deletedAt < 14 * 86400000),
    notes: s.all('notes'),
    browser: w.browser.status(),
    connectors: w.kit.list(),
    options: w.kit.options(),
    voiceReady: voiceReady(),
    usage: s.getMeta('usage', {}),
  }
}
export function checkChannel(s: Store, id: string) {
  const channel = s.need('channels', id)
  if (channel.kind === 'group' || channel.archived) throw new AppError('Select an active channel.')
  return channel
}
export function validateParent(s: Store, parent: string | undefined, kind: Channel['kind']) {
  if (!parent) return
  if (kind !== 'channel' || s.need('channels', parent).kind !== 'group')
    throw new AppError('Only channels can be moved into a group.')
}
export function blockBusy(w: Worker, channel?: string, task?: string) {
  const match = (t: { channel: string; task?: string }) =>
    !channel || (t.channel === channel && (!task || t.task === task))
  if (w.store.all('approvals').some((a) => a.state === 'running' && match(a)))
    throw new AppError('Wait for the approved action to finish.', 409)
  if (w.store.all('messages').some((m) => ['writing', 'queued'].includes(m.status) && match(m)))
    throw new AppError('Stop the current request before continuing.', 409)
}
export function removeArtifact(s: Store, id: string) {
  s.remove('artifacts', id)
  s.removeWhere('versions', (v) => v.artifact === id)
  s.removeWhere('comments', (v) => v.artifact === id)
  for (const m of s.all('messages')) if (m.artifact === id) s.patch('messages', m.id, { artifact: undefined })
  for (const t of s.all('tasks')) if (t.artifact === id) s.patch('tasks', t.id, { artifact: undefined })
}
export function removeTask(s: Store, t: Task) {
  s.remove('tasks', t.id)
  if (t.objective) {
    for (const message of s.all('messages').filter((m) => m.plan?.includes(t.id))) {
      const plan = message.plan!.filter((id) => id !== t.id)
      if (plan.length)
        s.patch('messages', message.id, {
          plan,
          text:
            plan.length === 1
              ? 'One task remains from this request.'
              : 'This request has ' + plan.length + ' remaining tasks.',
        })
      else s.remove('messages', message.id)
    }
  }
  s.removeWhere('approvals', (a) => a.task === t.id)
  s.removeWhere('jobs', (j) => j.task === t.id)
  s.removeWhere('messages', (m) => m.task === t.id || m.suggestion === t.id)
  for (const f of s.all('artifacts')) if (f.task === t.id) s.patch('artifacts', f.id, { task: undefined })
}
export function purgeUnused(s: Store, ids: string[]) {
  const used = new Set([...s.all('messages'), ...s.all('tasks')].flatMap((item) => item.attachments || []))
  for (const id of ids) if (!used.has(id)) s.remove('attachments', id)
}
export function removeChannel(w: Worker, c: Channel) {
  const s = w.store
  if (c.kind === 'main') throw new AppError('Everything is the main thread.')
  blockBusy(w, c.id)
  s.atomic(() => {
    const files = [...s.all('messages'), ...s.all('tasks')]
      .filter((m) => m.channel === c.id)
      .flatMap((m) => m.attachments || [])
    for (const channel of s.all('channels'))
      if (channel.parent === c.id) s.patch('channels', channel.id, { parent: undefined })
    for (const r of s.all('routines'))
      if (r.channel === c.id) {
        if (r.kind === 'checkin' || r.kind === 'brief') s.patch('routines', r.id, { channel: mainId })
        else s.remove('routines', r.id)
      }
    for (const f of s.all('artifacts'))
      if (f.channel === c.id) s.patch('artifacts', f.id, { channel: mainId, task: undefined })
    s.removeWhere('tasks', (t) => t.channel === c.id)
    s.removeWhere('messages', (m) => m.channel === c.id)
    s.removeWhere('jobs', (j) => j.compose.channel === c.id)
    s.removeWhere('approvals', (a) => a.channel === c.id)
    s.remove('channels', c.id)
    purgeUnused(s, files)
  })
}
export function inboxExamples(w: Worker) {
  const kit = w.kit
  const source = kit.connectInbox(true)
  const now = zoned(Date.now(), w.store.settings.timezone)
  const date = (now.hour >= 14 ? now.add({ days: 1 }) : now).toPlainDate().toString().replaceAll('-', '')
  const files: Record<string, string> = {
    'Example - venue quote.eml': [
      'Subject: Venue quote needs approval today',
      'From: Priya Shah <priya@example.com>',
      'To: Team <team@example.com>',
      'Date: ' + new Date().toUTCString(),
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'The hotel sent the final workshop terms. They can hold the room for 48 people until Friday at 4 pm. Could you review the cancellation clause and confirm whether you want the optional catering? No deposit is required yet.',
      'Priya',
    ].join('\r\n'),
    'Example - workshop.ics': [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//OpenDawn//Example//EN',
      'BEGIN:VEVENT',
      'UID:workshop@example.com',
      'DTSTAMP:' + date + 'T000000Z',
      'DTSTART:' + date + 'T140000',
      'DTEND:' + date + 'T143000',
      'SUMMARY:Workshop planning with Priya',
      'LOCATION:Studio 2',
      'DESCRIPTION:Decide on catering and confirm the room layout.',
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join('\r\n'),
    'Example - launch notes.md':
      '# Launch checklist\n\nDesign review is complete. The team still needs a decision on the example landing page headline and a speaker bio for the workshop. The three email drafts are due by Friday.\n',
  }
  for (const [name, content] of Object.entries(files)) {
    try {
      writeFileSync(join(kit.examplesPath, name), content, { flag: 'wx', mode: 0o600 })
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
  }
  return source
}
export function updateRoutine(s: Store, id: string, values: Partial<Tables['routines']> & { restore?: boolean }) {
  const r = s.need('routines', id)
  if (values.channel) checkChannel(s, values.channel)
  const { restore, ...rest } = values
  if (r.deletedAt && (!restore || Date.now() - r.deletedAt > 14 * 86400000))
    throw new AppError('This schedule has been deleted.')
  const enabled = restore ? true : (rest.enabled ?? r.enabled)
  if (enabled || rest.prompt || rest.channel) validateRoutine(s, { ...r, ...rest })
  const schedule = rest.schedule || r.schedule
  const next = enabled
    ? rest.schedule || restore || !r.enabled
      ? nextDue(schedule, s.settings.timezone)
      : r.next
    : null
  if (enabled && !next) throw new AppError('Choose a time in the future.')
  return s.patch('routines', r.id, { ...rest, enabled, next, deletedAt: undefined })
}
export function duplicate(s: Store, id: string) {
  const original = s.need('artifacts', id)
  const f = s.put('artifacts', {
    ...original,
    ...entity(),
    title: short('Copy of ' + original.title, 120),
    version: 1,
    pinned: false,
    task: undefined,
  })
  const rev = s.need('versions', original.id + '@' + original.version)
  s.put('versions', { ...entity(f.id + '@1'), artifact: f.id, version: 1, body: rev.body, by: 'you' })
  return f
}
