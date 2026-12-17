import { normalizeBrowserUrl } from '../shared/browser.ts'
import { noProposal, pluginScope, requestText } from './plugin-targets.ts'
import {
  type Compose,
  type ArtifactKind,
  type Task,
  type Routine,
  scheduleText,
  type Message,
  type Channel,
} from '../shared/app.ts'
import { Store, AppError, entity, short, type Job } from './store.ts'
import { meetingBrief } from './meeting.ts'
import { commitmentPeriod } from './commitments.ts'
import { getPast } from './past.ts'
import { followUp, validateSelection, reuseUploads } from './followup.ts'
import { assertHandoff } from './projects/handoff.ts'
import type { Projects } from './projects/index.ts'
import { shortcut, shortcutMessage } from './shortcuts.ts'
import { workflowShortcut } from './workflows/chat.ts'
import { shouldPlan, localOutputs } from './goals/plan.ts'
import { watchCandidate } from './watches/model.ts'
import { listReference } from './task-reference.ts'
import { isRemote, sameModel } from '../shared/goals.ts'
import { ruleWindow, explainWindow } from '../shared/rules.ts'
import { createGoal } from './goals/state.ts'
import { assertTabDestinations } from './research-file.ts'
import { splitObjective } from './objectives.ts'
import { isWorkInstruction, isWorkReminderQuestion } from './memory/work.ts'
import {
  chatMemorySources,
  decideChatMemory,
  listChatMemory,
  plainChat,
  suggestChatMemory,
} from './memory/index.ts'
import { routineRequest, nextDue, readWhen, reminderBody, type ParsedSchedule } from './time.ts'
import { intervalLimits } from './intervals.ts'

export function isBrief(q: string) {
  if (/^(?:what is (?:a|the)|how (?:do|would|can)|explain|describe|write a guide|teach me)\b/i.test(q.trim()))
    return false
  return (
    /\b(?:(?:morning|daily|today(?:’s|'s)?) (?:brief(?:ing)?|digest|roundup)|brief me (?:on|about) (?:my|the) day|plan my day|what(?:'s| is|’s) on (?:my )?plate(?: today)?|what (?:do i have to do|needs my attention) today)\b/i.test(
      q,
    ) || /^(?:please )?brief me[.!?]*$/i.test(q.trim())
  )
}
const informational =
  /^(?:(?:please |hey opendawn[, ]+)*(?:how (?:can|do|should|would|to)|what (?:is|are|can|do|would|makes)|when (?:do|can|should)|why|can i|should i|teach me|describe|explain|tell me how|show me how|tips for|advice on|help me understand)\b)|\b(?:don['’]t|do not|never|without|avoid)\s+(?:creat|writ|mak|generat|draft|send|compos|schedul|book|open|design|build|export|sav|post|email|us(?:e|ing) (?:a )?tool)/i
export function makeKind(text: string): ArtifactKind | undefined {
  if (informational.test(text)) return
  if (meetingBrief(text)) return 'document'
  if (/^(?:(?:please|can you|would you|could you|now) )*(?:chart|plot|graph|visuali[sz]e)\s+\S/i.test(text))
    return 'data'
  if (
    !/\b(?:give me|prepare|build|make|generate|create|design|draft|compose|write|develop|compile|turn|put together|produce|export|draw|prototype|convert|transform|adapt|repurpose)\b/i.test(
      text,
    )
  )
    return
  const kinds: [RegExp, ArtifactKind][] = [
    [/\b(?:slides?|slideshows?|powerpoint|presentation|deck|pptx)\b/i, 'slides'],
    [/\b(?:sheet|spreadsheet|excel|csv|tracker|workbook|xlsx|budget planner)\b/i, 'sheet'],
    [/\b(?:whiteboard|mind map|sticky notes?|kanban board)\b/i, 'whiteboard'],
    [/\b(?:motion|animation|animated)\b/i, 'motion'],
    [
      /\b(?:dashboard|web ?page|web ?site|web ?app|app|landing page|html|prototype|interactive|calculator|cost estimator|price estimator)\b/i,
      'page',
    ],
    [/\b(?:poster|mockup|logo|flyer|design|banner|invitation design)\b/i, 'design'],
    [/\b(?:data ?set|data table|chart|graph|plot|visuali[sz]e)\b/i, 'data'],
    [
      /\b(?:document|docx?|memo|proposal|one.pager|research brief|briefing note|guide|report|checklist|paper|markdown|article|roadmap|agenda|project plan)\b/i,
      'document',
    ],
  ]
  const target = text.match(
    /\b(?:turn|convert|transform|adapt|repurpose|export)\b.{0,100}\b(?:into|as|to)\s+(.{2,90})/i,
  )?.[1]
  const subject =
    target || text.replace(/^(?:(?:please|now|can you|could you|would you|will you) )*design\s+/i, '')
  const matches = kinds
    .map(([pattern, kind]) => ({ kind, index: subject.search(pattern) }))
    .filter((m) => m.index >= 0)
  return matches.sort((a, b) => a.index - b.index)[0]?.kind
}
export function actionType(c: Compose) {
  if (c.intent === 'email' || c.intent === 'event' || c.intent === 'file') return c.intent
  const s = c.text
  if (informational.test(s) || meetingBrief(s)) return
  const apple = s.replace(/^(?:(?:please|can you|would you|could you|will you)\s+)+/i, '').trim()
  if (
    /^(?:set up|setup|connect|configure|enable|add|link|install) (?:my |the )?(?:(?:apple|icloud|mac(?:os)?|iphone) reminders|(?:apple|google|icloud|mac(?:os)?|iphone) calendar)(?: (?:plug-?in|connector|integration|access))?(?: for me)?[.!?]*$/i.test(
      apple,
    )
  )
    return
  if (
    !/\b(?:don['’]t|do not|never|avoid|without (?:adding|creating|making|using|setting|saving|scheduling))\b/i.test(
      apple,
    )
  ) {
    if (
      /^(?:in (?:my )?(?:apple|mac(?:os)?|iphone|icloud) reminders,? )?(?:make|add|save|set(?!\s+up\s+(?:my\s+)?(?:apple|mac(?:os)?|iphone|icloud) reminders\b)|create|schedule|put|remind me)\b/i.test(
        apple,
      ) &&
      /\b(?:apple|mac(?:os)?|iphone|icloud) reminders?\b/i.test(apple) &&
      (/^(?:add|put|save) (?:to|in) (?:my )?(?:apple|mac(?:os)?|iphone|icloud) reminders\b/i.test(apple) ||
        /^(?:in (?:my )?(?:apple|mac(?:os)?|iphone|icloud) reminders,? )?(?:(?:make|add|save|set|create|schedule|put) (?:an? |the |my )?(?:new )?(?:(?:apple|mac(?:os)?|iphone|icloud) )?reminder\b|remind me\b)/i.test(
          apple,
        ) ||
        !makeKind(s))
    )
      return 'reminder'
    if (
      /^(?:schedule|add|create|book|arrange|set up)\s+(?:an? |the |my )?(?:new )?(?:apple calendar )?(?:event|appointment|call|meeting)\b/i.test(
        apple,
      ) &&
      /\bapple calendar\b/i.test(apple)
    )
      return 'event'
  }
  if (/\b(?:don['’]t|do not|never)\s+(?:send|draft|write|compose|reply|email|schedule|save)/i.test(s)) return
  const deliverable = s.match(
    /\b(?:write|draft|compose|prepare|create|make|generate|design|build|produce|compile)\b.{0,46}?\b(?:guide|article|report|document|deck|slides?|spreadsheet|tutorial|checklist|memo|paper|website|web ?page|poster|presentation|proposal|e-?mail|reply|response|message)\b/i,
  )?.[0]
  if (
    /\b(?:save|write|create|export)\b.{0,160}(?:\.(?:txt|md|csv|ics|eml)\b|\b(?:to|in|into) (?:the |my )?(?:folder|local inbox)\b)/i.test(
      s,
    )
  )
    return 'file'
  if (
    deliverable &&
    !/\b(?:e-?mail|reply|response|message)$/i.test(deliverable) &&
    makeKind(s) &&
    !/\b(?:send|reply|respond) to\b/i.test(s)
  )
    return
  if (
    /\b(?:send|write|draft|compose|prepare|reply to|respond to|answer)\b.{0,80}\b(?:e-?mail|reply|reply to|response to|message to)\b|\b(?:send|e-?mail|reply to)\s+(?:to )?[\w.+%-]+@|\b(?:reply|respond) to (?:this|the|that)\b/i.test(
      s,
    )
  )
    return 'email'
  if (
    /^(?:add|insert|append) (?:a |an |1 |another |one )?(?:new |additional |extra )?(?:slide|row|column|paragraph|section)\b/i.test(
      apple,
    )
  )
    return
  if (
    !makeKind(s) &&
    /\b(?:create|schedule|book|arrange|add|set up)\b.{0,80}\b(?:calendar|meeting|event|appointment|invite|call|lunch|catch.up)\b/i.test(
      s,
    )
  )
    return 'event'
  const instruction = requestText(s)
  if (!noProposal.test(instruction) && /\b(?:use|run|call|invoke)\b.{0,60}\b(?:MCP|tool)\b/i.test(instruction))
    return 'tool'
}
export function requestedUrl(text: string) {
  const exact = text.match(/^(?:read\s+)?<(https?:\/\/[^<>\s]+)>/i)
  if (exact) {
    try {
      return normalizeBrowserUrl(exact[1])
    } catch (error) {
      throw new AppError(error instanceof Error ? error.message : 'Check the website address.')
    }
  }
  const direct =
    text.match(/https?:\/\/[^\s<>"`]+/i)?.[0] ||
    text.match(
      /\b(?:open|visit|browse|go to|check|read|look at|summari[sz]e)\s+([a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s]*)?)/i,
    )?.[1]
  if (direct) {
    try {
      return normalizeBrowserUrl(direct.replace(/[.,!?)\]]+$/, ''))
    } catch (error) {
      throw new AppError(error instanceof Error ? error.message : 'Check the website address.')
    }
  }
  const search = text.match(
    /^(?:please )?(?:search (?:the )?(?:web|internet|online)(?: for)?|look up online|google|find online)\s+(.+)/i,
  )
  if (search) return 'https://www.google.com/search?q=' + encodeURIComponent(search[1])
}
export function titleFor(text: string) {
  const s = text
    .replace(/^(?:(?:hey )?opendawn[, ]+|please |(?:can|would|could) you |i(?:'d|’d) like you to )+/i, '')
    .replace(/[.!?]$/, '')
  return short(s.charAt(0).toUpperCase() + s.slice(1), 74)
}
export function newTask(
  store: Store,
  c: Compose,
  status: Task['status'] = 'queued',
  summary = 'Waiting to start',
): Task {
  return store.put('tasks', {
    ...entity(),
    channel: c.channel,
    title: titleFor(c.text) || 'Review attachment',
    prompt: c.text,
    status,
    priority: false,
    summary,
    kind: c.kind,
    artifact: c.artifact,
    attachments: c.attachments,
    sourceId: c.sourceId,
    steps: [{ text: summary, at: Date.now() }],
  })
}
export function validateRoutine(store: Store, fields: Pick<Routine, 'prompt' | 'channel' | 'kind'>) {
  if (fields.kind !== 'routine') return
  const channel = store.need('channels', fields.channel)
  if (channel.kind === 'session' || channel.kind === 'group')
    throw new AppError('Schedule this in Everything or an ordinary channel.')
  // Perform the same synchronous request checks as a due run. No reads,
  // jobs or browser visits are made while saving a schedule.
  plan(store, { channel: fields.channel, text: fields.prompt }, channel, undefined)
}
export function createRoutine(
  store: Store,
  fields: Pick<Routine, 'title' | 'prompt' | 'channel' | 'kind' | 'schedule'>,
) {
  validateRoutine(store, fields)
  const next = nextDue(fields.schedule, store.settings.timezone)
  if (!next) throw new AppError('Choose a time in the future.')
  return store.put('routines', { ...entity(), ...fields, enabled: true, next })
}
export function saveChatRoutine(store: Store, channel: string, request: ParsedSchedule) {
  const { settings } = store
  const { schedule, prompt, kind } = request
  const existing =
    schedule.type === 'interval' &&
    store
      .all('routines')
      .find(
        (r) =>
          !r.deletedAt &&
          r.kind === kind &&
          r.channel === channel &&
          r.prompt.toLowerCase() === prompt.toLowerCase() &&
          r.schedule.type === 'interval' &&
          r.schedule.minutes === schedule.minutes &&
          r.schedule.days?.join() === schedule.days?.join() &&
          r.schedule.window?.start === schedule.window?.start &&
          r.schedule.window?.end === schedule.window?.end,
      )
  const routine = existing || createRoutine(store, { ...request, title: titleFor(prompt), channel })
  const confirmation = existing ? 'Already scheduled' : 'I’ve scheduled'
  const paused = !settings.background
    ? ' Scheduled work is paused. Resume it in Settings to run this.'
    : !routine.enabled
      ? ' This schedule is paused.'
      : ''
  return {
    routine: routine.id,
    text: `${confirmation} “${routine.title}”. ${scheduleText(routine.schedule, settings.timezone)} (${settings.timezone}).${paused}`,
  }
}
function quickAction(store: Store, c: Compose, task?: Task, desktopChat = false) {
  if (desktopChat && isWorkReminderQuestion(store, c)) return
  const text = c.text.trim()
  if (commitmentPeriod(text)) return
  const channel = c.channel
  const reply = (text: string, extra: Partial<Message> = {}) => {
    if (task) store.step(task.id, short(text, 160), { status: 'done' })
    return store.addMessage({ channel, role: 'assistant', task: task?.id, text, ...extra })
  }
  const settings = store.settings
  const requested = routineRequest(text, settings.timezone)
  if (requested && 'issue' in requested)
    return reply(
      requested.issue,
      desktopChat && requested.intervalPrompt ? { intervalPrompt: requested.intervalPrompt } : {},
    )
  let schedule = requested
  if (!schedule && desktopChat && text.length < 100) {
    const previous = store
      .all('messages')
      .filter((m) => m.channel === channel && !m.internal)
      .at(-2)
    if (
      previous?.role === 'assistant' &&
      previous.intervalPrompt &&
      Date.now() - previous.createdAt <= 10 * 60000
    ) {
      const times = intervalLimits(text)
      if (times?.limits.window && !times.rest.replace(/[.,!\s]/g, '')) {
        const resolved = routineRequest(previous.intervalPrompt + ' ' + text, settings.timezone)
        if (!resolved || 'issue' in resolved)
          return reply('Please include the whole schedule with its hours. Nothing was saved.')
        schedule = resolved
      }
    }
  }
  if (!schedule && text.length < 100) {
    const previous = store
      .all('messages')
      .filter((m) => m.channel === channel && m.task === task?.id && m.role === 'assistant' && !m.suggestion)
      .at(-1)
    if (previous?.reminderPrompt && Date.now() - previous.createdAt <= 10 * 60000) {
      const when = readWhen(text, settings.timezone)
      if (
        when &&
        when.date > Date.now() &&
        !text
          .replace(when.matched, '')
          .replace(/^(?:at|on)\b/i, '')
          .replace(/[\s.,!]/g, '')
      ) {
        schedule = { kind: 'reminder', schedule: { type: 'once', at: when.date }, prompt: previous.reminderPrompt }
      }
    }
  }
  // A cadence without a standalone task is a follow-up, not a new routine.
  if (
    desktopChat &&
    schedule?.kind === 'routine' &&
    schedule.schedule.type === 'interval' &&
    /^(?:(?:make|run|check|do|schedule) )?(?:it|that|this|the same|instead|works|please)?(?: instead)?(?:,? (?:please|pls))?[.!?]*$/i.test(
      schedule.prompt,
    )
  )
    return
  if (schedule) {
    if (!schedule.prompt) return reply('What should I remind you about? Include the time in your reply.')
    const saved = saveChatRoutine(store, channel, schedule)
    return reply(saved.text, { routine: saved.routine })
  }
  const body = reminderBody(text)
  if (body !== undefined) {
    const followup =
      body.length >= 2 &&
      !readWhen(body, settings.timezone) &&
      !/(?:every|weekly|daily|monthly|if|when)\b/i.test(body)
    return followup
      ? reply(
          'When should I remind you to ' +
            short(body, 90) +
            '? You can just send a time, like “tomorrow at 9 am”.',
          { reminderPrompt: body },
        )
      : reply('Please include the task and a future time, like “Remind me tomorrow at 9 am to call Sam.”')
  }
  const manage = text.match(
    /^(?:please )?(pause|stop|delete|cancel|resume|unpause|restart|turn off|turn on)\s+(?:my |the |that )?(.{1,120})[.!]?$/i,
  )
  if (manage) {
    const name = manage[2].toLowerCase().replace(/[.!]$/, '').trim()
    if (/^(?:all )?(?:scheduled tasks|background work|schedules|routines|check-ins and briefs)$/.test(name)) {
      const background = /^(?:resume|unpause|restart|turn on)$/i.test(manage[1])
      store.meta('preferences', { ...settings, background })
      if (!background) store.stopScheduled()
      else if (!settings.background)
        for (const r of store.all('routines'))
          if (r.enabled && !r.deletedAt && r.schedule.type !== 'once')
            store.patch('routines', r.id, { next: nextDue(r.schedule, settings.timezone) })
      return reply(
        background ? 'I’ve resumed scheduled work.' : 'I’ve paused scheduled work. You can resume it in Settings.',
      )
    }
    const key = name
      .replace(/\b(?:reminder|routine|schedule|task|to|for)\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    const list = store.all('routines').filter((r) => !r.deletedAt)
    const pronoun = /^(?:it|this|that)$/.test(key)
    // The current user message has already been added. Do not look through
    // an intervening answer, including a visible background task.
    const previous = store
      .all('messages')
      .filter((m) => m.channel === channel && !m.internal)
      .at(-2)
    const referenced =
      desktopChat &&
      pronoun &&
      !/^(?:cancel|delete)$/i.test(manage[1]) &&
      previous?.role === 'assistant' &&
      previous.status === 'done' &&
      !previous.task
        ? previous.routine
        : undefined
    if (pronoun && !referenced) return
    const matches = referenced
      ? list.filter((r) => r.channel === channel && r.id === referenced)
      : key.length >= 3
        ? list.filter((r) => r.channel === channel && (r.title.toLowerCase().includes(key) || r.kind === key))
        : /reminder|routine|schedule/.test(name)
          ? list.filter(
              (r) => r.channel === channel && r.kind === (/reminder/.test(name) ? 'reminder' : 'routine'),
            )
          : []
    if (matches.length === 1) {
      const routine = matches[0]
      const enabled = /^(?:resume|unpause|restart|turn on)$/i.test(manage[1])
      const remove = /^(?:delete|cancel)$/i.test(manage[1]) && !['checkin', 'brief'].includes(routine.kind)
      const next = enabled ? nextDue(routine.schedule, settings.timezone) : null
      if (enabled && !next)
        return reply('That time has already passed. Edit the schedule to choose another time.', {
          routine: routine.id,
        })
      if (!enabled) store.stopScheduled(routine.id)
      store.patch('routines', routine.id, { enabled, next, ...(remove ? { deletedAt: Date.now() } : {}) })
      return reply(`I’ve ${remove ? 'removed' : enabled ? 'resumed' : 'paused'} “${routine.title}”.`, {
        routine: routine.id,
      })
    }
    if (matches.length > 1)
      return reply('Which routine should I change? ' + matches.map((m) => m.title).join(', ') + '.')
  }
  if (!desktopChat && isWorkInstruction(text))
    return reply('Type this directly in a desktop chat to change work memory.', { memoryControl: true })
  const remember = text.match(
    /^(?:please )?(remember (?:that )?|remember: ?|save (?:this )?to memory: ?|add (?:a )?rule:?\s*|new rule:?\s*|rule:\s*)([\s\S]{2,4000})$/i,
  )
  if (remember) {
    const body = remember[2].trim()
    const rule = /rule/i.test(remember[1])
    if (!rule && !settings.memory) return reply('Memory is turned off. You can turn it on in Settings.')
    const kind = rule ? 'rule' : 'memory'
    const limit = rule ? ruleWindow(body) : undefined
    const existing = store.all('notes').find((n) => n.kind === kind && n.body === body)
    if (!existing)
      store.put('notes', {
        ...entity(),
        title: short(body),
        body,
        kind,
        enabled: true,
        enforce: limit ? true : undefined,
      })
    if (limit && (!existing || (existing.enabled && existing.enforce)))
      return reply(
        'Your rule is active. ' + explainWindow(limit, settings.timezone) + ' Review it in Settings → Rules.',
      )
    if (existing && !existing.enabled)
      return reply(
        rule ? 'That rule is turned off in Settings → Rules.' : 'That memory is turned off in Settings → Memory.',
      )
    return reply(
      rule
        ? 'I’ve saved that rule. You can review it in Settings → Rules.'
        : 'I’ll remember that across your channels. You can change it in Settings → Memory.',
    )
  }
  const forget = text.match(/^forget (?:that |about )?(.+)$/i)
  if (forget) {
    const term = forget[1].toLowerCase().replace(/[.!]$/, '').trim()
    const match = store
      .all('notes')
      .filter((n) => n.kind === 'memory' && term && n.body.toLowerCase().includes(term))
    const local =
      desktopChat && term
        ? listChatMemory(store, channel).filter((entry) =>
            [entry.preference, entry.quote].some((value) => value.toLowerCase().includes(term)),
          )
        : []
    if (match.length + local.length === 1) {
      if (local.length) {
        const entry = local[0]
        decideChatMemory(store, { action: entry.approved ? 'forget' : 'dismiss', source: entry.source })
        return reply('I’ve removed that channel preference. Earlier messages stay in your chat history.')
      }
      store.remove('notes', match[0].id)
      return reply('I’ve removed that saved memory. Earlier messages stay in your chat history.')
    }
    return reply('I couldn’t match just one memory. You can choose what to remove in Settings → Memory.')
  }
  if (
    /^(what do you (?:remember|know) about me|(?:show|list) (?:me )?(?:my )?(?:memories|memory))[?.!]*$/i.test(
      text,
    )
  ) {
    const notes = store.all('notes').filter((m) => m.kind === 'memory' && m.enabled)
    const reviewed = desktopChat ? listChatMemory(store, channel).filter((entry) => entry.approved) : []
    const manual = notes.map((n) => '• ' + n.body).join('\n')
    const local = reviewed.length ? 'See your reviewed preferences for this channel in Settings → Memory.' : ''
    return reply(
      !settings.memory
        ? 'Memory is turned off.'
        : [manual, local].filter(Boolean).join('\n\n') || 'You haven’t saved any memories yet.',
    )
  }
  if (
    /^(?:please )?(?:show|list|what are) (?:me )?(?:my )?(?:scheduled tasks|reminders|routines|schedules)[?.!]*$/i.test(
      text,
    )
  ) {
    const items = store.all('routines').filter((r) => !r.deletedAt)
    return reply(
      items
        .map(
          (r) =>
            `- **${r.title}** · ${scheduleText(r.schedule, settings.timezone)}${r.enabled && settings.background ? '' : ' · Paused'}`,
        )
        .join('\n') || 'Nothing scheduled yet.',
    )
  }
}
export function plan(
  _store: Store,
  c: Compose,
  channel: Channel,
  existing: Task | undefined,
  routine?: Routine,
  approvedUrl?: string,
): Job['mode'] {
  if (approvedUrl || c.browser) return 'readBrowser'
  if (routine?.kind === 'checkin') return 'checkin'
  const pageToFile =
    !c.past &&
    !c.artifact &&
    (!existing?.artifact || existing.goal) &&
    (c.kind || makeKind(c.text)) &&
    /\b(?:from|using|based on|review|read|research|summari[sz]e|compare|visit|check|look at|analyse|analyze)\b.{0,40}https?:\/\//i.test(
      c.text,
    ) &&
    !/\b(?:do not|don['’]t|without)\s+(?:open|use|visit|browse|access|read)/i.test(c.text)
  if (pageToFile && channel.kind !== 'session' && !actionType(c) && requestedUrl(c.text)) return 'browser'
  if (c.kind || c.artifact || (existing?.artifact && !existing.goal)) return 'artifact'
  if (channel.kind === 'session') return 'session'
  if (
    routine?.kind === 'brief' ||
    c.intent === 'brief' ||
    (!c.past && !c.sourceId && !c.attachments?.length && isBrief(c.text))
  )
    return 'brief'
  if (c.intent === 'browser') return 'browser'
  if (actionType(c)) return 'action'
  const web =
    /^(?:https?:\/\/|(?:please )?(?:search|look up online|google|find online))|\b(?:check|visit|browse|read|open|inspect|go to|look at|research|search|review|summari[sz]e|extract|compare|on this page|from this (?:url|link|site))\b/i.test(
      c.text.trim(),
    )
  if (
    web &&
    !c.past &&
    !/\b(?:do not|don['’]t|without)\s+(?:open|use|visit|browse|access|read)/i.test(c.text) &&
    requestedUrl(c.text)
  )
    return 'browser'
  if (makeKind(c.text)) return 'artifact'
  return 'answer'
}

export function enqueue(
  store: Store,
  original: Compose,
  opts: {
    /** Only set by the ordinary desktop text route, never retries, jobs or voice. */
    desktopChat?: boolean
    chatConnections?: () => import('../shared/connectors.ts').Connector[]
    projects?: Projects
    consumeResearch?: (token: string) => Job['research']
    handoffGuard?: string
    recording?: import('./voice-messages.ts').Recording
    reference?: Job['reference']
    objective?: string
    routine?: Routine
    scheduled?: boolean
    scheduledBy?: string
    threadOnly?: boolean
    approvedUrl?: string
    noInput?: boolean
    force?: boolean
    extraContext?: string
  } = {},
): Message {
  return store.atomic(() => {
    const c = { ...original }
    const channel = store.need('channels', c.channel)
    if (channel.kind === 'group' || channel.archived) throw new AppError('Select an active channel.')
    if (c.idempotencyKey) {
      const previous = store.getMeta<string | undefined>('sent:' + c.idempotencyKey, undefined)
      if (previous) {
        const output = store.need('messages', previous)
        if (c.handoff) {
          const link = store.get('messages', c.handoff.message)?.link
          const input = link?.type === 'handoff' && link.sent ? store.get('messages', link.sent) : undefined
          if (
            c.handoff.message !== c.idempotencyKey ||
            output.channel !== c.channel ||
            input?.channel !== c.channel ||
            input.role !== 'user' ||
            input.text !== c.text ||
            store.jobForMessage(output.id)?.input !== input.id
          )
            throw new AppError('This message does not match the previous handoff.', 409)
        }
        if (c.research && (output.channel !== c.channel || !output.searchReading))
          throw new AppError('Choose your search results again.', 409)
        return output
      }
    }
    const handoff = c.handoff
    let research: Job['research']
    const outputChoice = c.researchOutput
    if (c.research || c.researchModel || outputChoice) {
      const allowed = new Set(['text', 'channel', 'research', 'researchModel', 'researchOutput', 'idempotencyKey'])
      if (
        channel.kind === 'session' ||
        !c.research ||
        !c.text.trim() ||
        Object.keys(c).some((k) => !allowed.has(k))
      )
        throw new AppError('Share web results in a regular conversation, separately from other attachments.')
      const selected = store.settings.model
      if (selected.provider !== c.researchModel?.provider || selected.model !== c.researchModel.model)
        throw new AppError(
          'Your model changed. Check where the selected excerpts will be sent and review them again.',
          409,
        )
      research = opts.consumeResearch?.(c.research)
      if (!research)
        throw new AppError('These excerpts have expired or were already shared. Review the results again.', 409)
      assertTabDestinations(research, selected)
      delete c.research
      delete c.researchModel
      delete c.researchOutput
    }
    if (handoff) {
      if (!opts.projects) throw new AppError('Only the reviewed message can go to the coding session.')
      assertHandoff(store, opts.projects, c)
      delete c.handoff
    }
    const direct = opts.force || !!research || !!handoff
    let task = c.task ? store.need('tasks', c.task) : undefined
    let goalThread: string | undefined
    if (task?.goal) {
      const card = store.get('messages', task.goal)?.goal
      if (card && card.phase !== 'complete' && card.phase !== 'cancelled')
        throw new AppError('Use the goal card to edit or steer this plan.', 409)
      // The initial attachments and original source selection stay private
      // after cancellation too. A follow-up can supply its own files.
      if (!opts.routine && !opts.scheduled) {
        const selected = store.settings.model
        if ((c.goalModel || isRemote(selected)) && (!c.goalModel || !sameModel(c.goalModel, selected)))
          throw new AppError('Review the model for this goal and send your reply again.', 409)
        goalThread = task.goal
      }
    }
    if (task && task.channel !== c.channel) throw new AppError('This task is in a different channel.')
    if (task && ['queued', 'working'].includes(task.status) && !opts.approvedUrl)
      throw new AppError('Wait for the current step or stop it first.', 409)
    if (!opts.routine && !opts.approvedUrl && !opts.scheduled) store.meta('lastInteraction', Date.now())
    validateSelection(store, c)
    const explicitGoal = c.intent === 'goal' || /^\/goal(?:\s|$)/i.test(c.text.trim())
    const ordinaryRequest = Boolean(
      opts.desktopChat &&
      !direct &&
      !task &&
      !opts.scheduled &&
      !opts.scheduledBy &&
      !opts.routine &&
      !opts.objective &&
      !opts.recording &&
      !opts.approvedUrl &&
      !opts.noInput &&
      !opts.reference &&
      !opts.extraContext &&
      !opts.threadOnly &&
      !opts.handoffGuard &&
      !explicitGoal &&
      (channel.kind === 'main' || channel.kind === 'channel') &&
      (!c.intent || c.intent === 'chat') &&
      !c.attachments?.length &&
      !c.skill &&
      !c.past &&
      !c.artifact &&
      !c.kind &&
      !c.browser &&
      !c.browserSession &&
      !c.goalModel,
    )
    const watchRequest = ordinaryRequest && watchCandidate(c.text)
    const taskListId =
      ordinaryRequest && !watchRequest && !isRemote(store.settings.model) && plainChat(store, c)
        ? listReference(store, c.channel, c.text)
        : undefined
    const goal =
      !watchRequest &&
      !taskListId &&
      !direct &&
      !opts.scheduled &&
      !opts.routine &&
      !opts.objective &&
      !opts.recording &&
      !opts.approvedUrl &&
      !opts.noInput &&
      !opts.reference &&
      channel.kind !== 'session' &&
      shouldPlan(c)
    if (explicitGoal && !goal) throw new AppError('Start a goal in an ordinary conversation.')
    if (goal) {
      if (
        task ||
        c.past ||
        c.quote ||
        c.kind ||
        c.artifact ||
        c.browser ||
        c.skill ||
        c.sourceId ||
        c.browserSession
      )
        throw new AppError('Start a new goal with a message and optional attachments.')
      c.text = c.text
        .trim()
        .replace(/^\/goal(?:\s+|$)/i, '')
        .trim()
      if (!c.text || c.text.length > 6000) throw new AppError('Describe the goal in 1 to 6,000 characters.')
    }
    if (
      !watchRequest &&
      !taskListId &&
      !goal &&
      !goalThread &&
      !direct &&
      !opts.routine &&
      !opts.scheduled &&
      !opts.approvedUrl &&
      !opts.reference &&
      !opts.objective
    )
      reuseUploads(store, c)
    if (c.past) {
      if (channel.kind === 'session' || c.browser || c.intent === 'browser' || c.intent === 'brief')
        throw new AppError('Use a regular chat to continue a past conversation.')
      getPast(store, c.past)
    }
    if (c.skill) store.need('notes', c.skill)
    const files = c.attachments?.map((id) => store.need('attachments', id)) || []
    if (files.reduce((n, f) => n + f.size, 0) > 32 * 1024 * 1024)
      throw new AppError('Please attach up to 32 MB per message.')
    if (!c.text.trim()) c.text = 'Please review ' + files.map((f) => f.name).join(', ')
    const threadOnly =
      opts.threadOnly ??
      Boolean(
        task &&
        !opts.noInput &&
        !opts.routine &&
        !opts.approvedUrl &&
        store.all('messages').some((m) => m.task === task?.id && !m.suggestion),
      )
    // Keep the reviewed question in the task, without printing it twice in
    // the conversation that just asked for the same research.
    const previous = research
      ? store.all('messages').findLast((m) => m.channel === c.channel && !m.internal)
      : undefined
    const sameQuestion = previous?.link?.type === 'web' && previous.link.request === c.text
    const input = opts.noInput
      ? undefined
      : store.addMessage({
          channel: c.channel,
          text: c.text,
          role: 'user',
          task: task?.id,
          attachments: c.attachments,
          voice: opts.recording?.info,
          command: watchRequest || undefined,
          quote: c.quote,
          internal: Boolean(task) || sameQuestion,
        })
    if (input && handoff) {
      const source = store.need('messages', handoff.message)
      if (source.link?.type !== 'handoff') throw new AppError('This handoff is no longer available.', 409)
      store.patch('messages', source.id, { link: { ...source.link, sent: input.id } })
    }
    if (input && opts.recording) {
      store.db.prepare('INSERT INTO voice_messages(message,wav) VALUES(?,?)').run(input.id, opts.recording.bytes)
    }
    const finish = (output: Message) => {
      if (c.idempotencyKey) store.meta('sent:' + c.idempotencyKey, output.id)
      return output
    }
    if (goal && input) return finish(createGoal(store, c, input, newTask(store, c, 'queued', 'Making a plan')))
    const desktopChat = Boolean(
      !watchRequest &&
      opts.desktopChat &&
      input &&
      !direct &&
      !task &&
      !opts.routine &&
      !opts.scheduled &&
      !opts.scheduledBy &&
      !opts.handoffGuard &&
      !opts.recording &&
      !opts.approvedUrl &&
      !opts.reference &&
      !opts.objective &&
      !opts.extraContext &&
      !threadOnly &&
      plainChat(store, c),
    )
    if (desktopChat && input) {
      const card = workflowShortcut(store, c)
      if (card) return finish(shortcutMessage(store, c, input, card))
    }
    const scoped =
      desktopChat && input && opts.chatConnections
        ? pluginScope(c.text, opts.chatConnections(), { store, input: input.id })
        : undefined
    const routed = watchRequest || !!scoped || !!taskListId
    if (desktopChat && !scoped && !taskListId && input) {
      const suggestion = suggestChatMemory(store, input)
      if (suggestion)
        return finish(
          store.addMessage({
            channel: c.channel,
            role: 'assistant',
            text: suggestion,
            memoryControl: true,
            link: { type: 'memory' },
          }),
        )
    }
    if (
      !routed &&
      !c.past &&
      !opts.routine &&
      !opts.approvedUrl &&
      !direct &&
      !c.kind &&
      !c.artifact &&
      !c.browser &&
      c.intent !== 'browser' &&
      !c.attachments?.length
    ) {
      const card = shortcut(store, c, opts.projects)
      if (card) {
        const result = shortcutMessage(store, c, input, card)
        if (card.start) enqueue(store, card.start, { force: true })
        return finish(result)
      }
      const instant =
        channel.kind === 'session' || actionType(c) === 'reminder'
          ? undefined
          : quickAction(store, c, task, desktopChat)
      if (instant) {
        const memoryControl =
          instant.memoryControl ||
          /^(?:(?:please )?(?:remember\b|save (?:this )?to memory|forget\b)|what do you (?:remember|know) about me|(?:show|list) (?:me )?(?:my )?(?:memories|memory)\b)/i.test(
            c.text.trim(),
          )
        if (input && memoryControl) store.patch('messages', input.id, { memoryControl: true })
        return finish(
          threadOnly || memoryControl
            ? store.patch('messages', instant.id, { internal: threadOnly, memoryControl })
            : instant,
        )
      }
    }
    if (!routed && input && !c.past && !direct && !opts.routine && !opts.scheduled && channel.kind !== 'session') {
      const parts = splitObjective(c, (text) => actionType({ text, channel: c.channel }) || makeKind(text))
      if (parts) {
        const summary = store.addMessage({
          channel: c.channel,
          role: 'assistant',
          text: 'I’ve split this into ' + parts.length + ' tasks. You can review each one separately.',
        })
        const ids = parts.map((text) => {
          const child = enqueue(
            store,
            { ...c, text, idempotencyKey: undefined, intent: 'task' },
            { noInput: true, force: true, objective: input.id },
          )
          if (!child.task) throw new AppError('Couldn’t start one of these tasks. Try sending them separately.')
          return child.task
        })
        return finish(store.patch('messages', summary.id, { plan: ids }))
      }
      if (desktopChat && !isRemote(store.settings.model) && localOutputs(c.text)) {
        const task = newTask(store, c, 'queued', 'Planning the requested outputs')
        return finish(createGoal(store, c, input, task, true))
      }
    }
    const reference =
      opts.reference ||
      (!routed && !c.past && !opts.routine && !opts.scheduled && !opts.approvedUrl && !opts.objective && !direct
        ? followUp(store, c, task, makeKind, Boolean(actionType(c)), desktopChat)
        : undefined)
    if (reference === 'missingFile')
      return finish(
        store.addMessage({
          channel: c.channel,
          role: 'assistant',
          text: 'I couldn’t match that request to a recent file. Reply to the message with the file or attach it here.',
        }),
      )
    if (reference) validateSelection(store, { ...c, artifact: reference.id })
    if (!goalThread && task?.sourceId && !c.sourceId) c.sourceId = task.sourceId
    const mode = routed
      ? 'answer'
      : research
        ? 'readBrowser'
        : plan(store, c, channel, reference ? undefined : task, opts.routine, opts.approvedUrl)
    if (research) {
      c.kind = outputChoice === 'chat' ? undefined : outputChoice || makeKind(c.text)
    } else if (mode === 'readBrowser') {
      if (!task?.artifact) c.kind ||= task?.kind || makeKind(c.text) || makeKind(task?.prompt || '')
      c.artifact = undefined
    }
    if (mode === 'artifact') {
      if (c.artifact) c.kind = store.need('artifacts', c.artifact).kind
      else c.kind ||= makeKind(c.text) || task?.kind || 'document'
    }
    const track =
      (mode !== 'answer' && mode !== 'session') ||
      c.intent === 'task' ||
      !!opts.routine ||
      (!routed &&
        /^(?:research|investigate|compare|analyze|analyse|plan|prepare|look into|organize|organise|track down|put together)\b/i.test(
          c.text,
        ))
    if (!task && track) {
      task = newTask(store, c)
      if (opts.objective) task = store.patch('tasks', task.id, { objective: opts.objective })
      if (input) store.patch('messages', input.id, { task: task.id })
      if (opts.routine || mode === 'brief' || mode === 'checkin') {
        task = store.patch('tasks', task.id, {
          title: opts.routine?.title || 'Morning brief',
          routine: opts.routine?.id,
        })
      }
    } else if (task)
      store.step(task.id, 'Waiting to start', { status: 'queued', ...(c.sourceId && { sourceId: c.sourceId }) })
    const model = store.settings.model
    const output = store.addMessage({
      role: 'assistant',
      channel: c.channel,
      text: '',
      status: 'queued',
      activity: 'Waiting to start',
      searchReading: research ? true : undefined,
      command: watchRequest || undefined,
      // A background watch can finish silently. Keep the provisional reply
      // out of the conversation until the worker decides to publish it.
      internal:
        threadOnly ||
        (opts.scheduled && (mode === 'brief' || mode === 'checkin' || (mode === 'answer' && !!opts.routine))),
      task: task?.id,
      routine: opts.routine?.id,
      model,
    })
    store.put('jobs', {
      ...entity(),
      model,
      mode,
      threadOnly,
      goalThread,
      scheduled: opts.scheduled,
      scheduledBy: opts.scheduledBy,
      state: 'queued',
      compose: c,
      reference,
      output: output.id,
      input: input?.id,
      task: task?.id,
      routine: opts.routine?.id,
      approvedUrl: opts.approvedUrl,
      research,
      handoffGuard: handoff?.guard || opts.handoffGuard,
      version: c.artifact ? store.need('artifacts', c.artifact).version : undefined,
      extraContext: opts.extraContext,
      allowChatTools: (desktopChat && !task && mode === 'answer' && !reference) || undefined,
      pluginScope: scoped,
      taskListId: scoped ? undefined : taskListId,
      watchRequest: watchRequest || undefined,
      chatMemory:
        desktopChat && !scoped && !taskListId && !task && mode === 'answer' && !reference
          ? chatMemorySources(store, c, input?.id)
          : undefined,
    })
    return finish(output)
  })
}
