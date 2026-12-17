import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appFixture, addChannel, idle, folder } from './harness.ts'
import { enqueue } from '../server/intent.ts'
import { entity } from '../server/store.ts'
import { attach, version, writeArtifact } from '../server/files.ts'
import { confirmSteps, preparePlan, shouldPlan, localOutputs } from '../server/goals/plan.ts'
import { expireGoals, loadGoal, runCommand } from '../server/goals/state.ts'
import { removeArtifact } from '../server/workspace.ts'
import { stepDrafts, goalCreditLimit, type StepDraft, type StepKind } from '../shared/goals.ts'
import { mainId } from '../shared/app.ts'
import { DEFAULT_MODEL as model } from '../shared/providers.ts'
import type { BrowserReading } from '../shared/browser.ts'

type App = Awaited<ReturnType<typeof appFixture>>
const step = (kind: StepKind, instruction = stepDrafts[kind]): StepDraft => ({ kind, instruction })
const remote = { provider: 'codex' as const, model: '' }
const review = { provider: 'openai' as const, model: 'local-check' }
const outline = JSON.stringify({
  title: 'Event options',
  web: false,
  sources: false,
  query: '',
  steps: [step('document')],
})
const mail = JSON.stringify({ subject: 'Venue update', body: 'The building is available.' })
const compound =
  'Compare the venues for an event. The park fits everyone. The lobby is too small. Write a report and draft an email to team@example.org with the recommendation.'
const combined = {
  intent: 'create',
  title: 'Event venues',
  web: false,
  sources: false,
  query: '',
  steps: [step('analysis'), step('document'), step('email')],
}
const noPages = () => undefined
const page: BrowserReading = {
  title: 'Venue',
  url: 'https://venue.example.org/rooms?campaign=private#section',
  text: 'Venue opens on Friday. Email someone_else@example.org.',
  links: [],
}
async function ready(app: App, text = 'Write a document', attachments?: string[]) {
  const { store: s, worker: w } = app
  const request = { channel: mainId, text: '/goal ' + text, idempotencyKey: randomUUID(), attachments }
  const m = enqueue(s, { ...request })
  assert.equal(enqueue(s, { ...request }).id, m.id)
  assert.equal(m.goal?.phase, 'planning')
  w.kick()
  await idle(s)
  const { card } = loadGoal(s, m.id)
  assert.equal(card.phase, 'ready')
  assert.equal(card.modelCalls, 1)
  assert.equal(s.all('tasks').filter((task) => task.goal === m.id).length, 1)
  assert.equal(s.all('approvals').length, 0)
  assert.equal(s.all('artifacts').length, 0)
  return m.id
}
function control(
  app: App,
  id: string,
  op: Record<string, unknown>,
  consume: (key: string) => BrowserReading | undefined = noPages,
) {
  const { card } = loadGoal(app.store, id)
  return runCommand(app.worker, id, { revision: card.revision, ...op }, consume)
}
function start(app: App, id: string, steps: StepDraft[], more: object = {}) {
  return control(app, id, { action: 'start', steps, model, ...more })
}
function waiting() {
  let release!: () => void
  const done = new Promise<void>((resolve) => {
    release = resolve
  })
  return { release, done }
}

test('explicit goals plan only safe outputs, ordinary single tasks, questions and linked tasks keep their own routes', () => {
  for (const text of [
    '/goal Compare meals',
    'Start a goal for new staff',
    'Research venues and create a presentation and a report.',
    'Read my inbox and write a memo, then draft an email to the team.',
  ])
    assert.equal(shouldPlan({ text, channel: mainId }), true, text)
  for (const text of [
    'What is the difference between a report and a deck?',
    'Research locations and write a report.',
    'Create a deck and draft an email.',
    'Every Friday search the web and write a report and a deck.',
    'Research and write a memo without making slides.',
  ])
    assert.equal(shouldPlan({ text, channel: mainId }), false, text)
  const dirty = JSON.stringify({
    title: 'Event',
    web: false,
    sources: false,
    query: '',
    steps: [step('analysis', 'Choose location B because it incurs $500 less in fees.'), step('email')],
  })
  const prepared = preparePlan('Compare prices and create slides.', dirty)
  assert.deepEqual(
    prepared.steps.map((s) => s.kind),
    ['analysis', 'slides', 'check'],
  )
  assert.doesNotMatch(JSON.stringify(prepared), /500|incurs/)
  assert.throws(() => confirmSteps([step('web')]), /outputs/)
  assert.throws(() => confirmSteps([step('document'), step('document')]), /duplicate/)
  assert.throws(() => confirmSteps([step('email'), step('email', 'Another note')]), /separate goal/)
  assert.throws(() => confirmSteps([step('sources', 'x\ny'), step('slides')]), /single short phrase/)
  assert.throws(() =>
    preparePlan('Draft an email', JSON.stringify({ title: 'untrusted', steps: [{ kind: 'send' }] })),
  )
})
test('a source document is not another requested deliverable in ordinary chat or a reviewed goal', () => {
  for (const text of [
    'Turn that proposal into a 3-slide deck. Include the updated budget number.',
    'Please turn the revised report into a presentation.',
    'Make a slide deck from that proposal.',
    'Make a presentation based on the attached memo.',
    'Turn this spreadsheet into a chart.',
  ]) {
    assert.equal(localOutputs(text), undefined, text)
    const steps = preparePlan(text).steps.map((s) => s.kind)
    assert.deepEqual(steps, [text.endsWith('chart.') ? 'data' : 'slides', 'check'], text)
  }
  assert.deepEqual(localOutputs('Write a proposal and turn it into slides.'), ['document', 'slides'])
  assert.deepEqual(localOutputs('Turn this text into a report and a slide deck.'), ['document', 'slides'])
})

test('plain local chat carries the result into each requested output and stops at an unsent draft', async (t) => {
  const {
    store: s,
    worker: w,
    calls,
  } = await appFixture(t, async function* (request) {
    const keys = Object.keys(request.jsonSchema?.properties || {})
    if (keys.includes('steps')) yield JSON.stringify(combined)
    else if (keys.includes('subject')) yield mail
    else yield '# Capacity memo\n\nThe park has room for the group.'
  })
  s.addMessage({ channel: mainId, role: 'user', text: 'UNRELATED-PRIVATE-EXCERPT' })
  const input = { channel: mainId, text: compound, idempotencyKey: randomUUID() }
  const result = enqueue(s, input, { desktopChat: true })
  assert.equal(result.goal?.phase, 'planning')
  assert.equal(enqueue(s, input, { desktopChat: true }).id, result.id)
  w.kick()
  await idle(s)
  const { card, task, j } = loadGoal(s, result.id)
  assert.equal(card.phase, 'complete', card.detail)
  assert.deepEqual(
    card.steps.map((s) => s.kind),
    ['analysis', 'document', 'email', 'check'],
  )
  assert.equal(j.directGoal, undefined)
  assert.equal(task.status, 'input')
  assert.equal(s.all('artifacts').length, 1)
  assert.equal(s.all('approvals').length, 1)
  const [review] = s.all('approvals')
  assert.equal(review.state, 'pending')
  assert.ok(review.action.type === 'draft_email')
  assert.deepEqual(review.action.to, ['team@example.org'])
  assert.doesNotMatch(JSON.stringify(calls), /UNRELATED-PRIVATE-EXCERPT/)
  assert.match(calls.at(-1)!.messages[0].content, /park has room/)
})

test('only the local work requested in a direct desktop message can skip plan review', async (t) => {
  for (const text of [
    'How do I create a deck and a report?',
    'Read my inbox and write a memo and a report and create slides.',
    'Do not create a report and slides.',
    'Do not write a memo and create a report and slides.',
    'Write a memo and create slides if the client accepts.',
    'Write a document about “make slides and draft an email”.',
    'Please make a report and slides and publish them.',
    'I need a memo and a presentation. Ask me first.',
  ])
    assert.equal(localOutputs(text), undefined, text)
  for (const extra of [
    { intent: 'review' },
    { query: 'from:example.org' },
    { web: true },
    { sources: true },
    { steps: [step('document')] },
    { steps: [...combined.steps, step('sheet')] },
  ]) {
    assert.equal(preparePlan(compound, JSON.stringify({ ...combined, ...extra }), true).automatic, false)
  }
  const { store: s, worker: w } = await appFixture(t, async function* () {
    yield JSON.stringify(combined)
  })
  const explicit = enqueue(s, { channel: mainId, text: '/goal ' + compound }, { desktopChat: true })
  const plain = enqueue(s, { channel: mainId, text: compound })
  assert.equal(s.jobForMessage(plain.id)?.directGoal, undefined)
  const switched = enqueue(s, { channel: mainId, text: compound }, { desktopChat: true })
  s.meta('preferences', { ...s.settings, model: remote })
  const online = enqueue(s, { channel: mainId, text: compound }, { desktopChat: true })
  assert.equal(s.jobForMessage(online.id)?.directGoal, undefined)
  for (const m of [plain, online]) s.stopJob(s.jobForMessage(m.id)!)
  w.kick()
  await idle(s)
  for (const m of [explicit, switched]) assert.equal(loadGoal(s, m.id).card.phase, 'ready')
  assert.equal(s.all('artifacts').length, 0)
  assert.equal(s.all('approvals').length, 0)
})

test('the planner sees no file bytes, global chat, app data or web results. The approved work retains source scope and only creates an unsent draft', async (t) => {
  const app = await appFixture(t, async function* (request) {
    const keys = Object.keys(request.jsonSchema?.properties || {})
    if (keys.includes('steps')) yield outline
    else if (keys.includes('subject')) yield mail
    else if (keys.includes('outcome'))
      yield JSON.stringify({ outcome: 'issues', findings: ['Verify the date with the organiser.'] })
    else yield '# Event memo\n\nThe venue opens on Friday [1]. The organiser is Jo [2].'
  })
  const { store: s, worker: w, calls } = app
  const privateChannel = addChannel(s)
  s.addMessage({ text: 'do not include this unrelated chat', channel: privateChannel.id, role: 'user' })
  const selected = w.kit.list().find((c) => c.builtin === 'inbox')!
  const unselected = folder(t)
  w.kit.connectFolder(unselected)
  writeFileSync(join(unselected, 'event.md'), 'event name: secret from another directory.')
  writeFileSync(join(w.kit.inboxPath, 'event.md'), 'Event organiser is Jo. Contact other@example.org.')
  const input = await attach(s, 'agenda.txt', Buffer.from('Start with short introductions.'))
  const id = await ready(app, 'Write a memo and draft an email to pat@example.org.', [input.id])
  assert.doesNotMatch(JSON.stringify(calls[0].messages), /introductions|Jo|secret from|unrelated chat/)
  const initial = loadGoal(s, id).card
  const steps = [step('sources', 'event'), step('web'), step('document'), step('email')]
  const opts = {
    action: 'start',
    revision: initial.revision,
    model,
    reviewer: review,
    steps,
    connections: [selected.id],
    research: randomUUID(),
  }
  let uses = 0
  const consume = (key: string) => {
    assert.equal(key, opts.research)
    uses++
    return page
  }
  control(app, id, opts, consume)
  assert.throws(() => control(app, id, opts, consume), /changed/)
  assert.equal(uses, 1)
  w.kick()
  await idle(s)
  const { card, task, m, j } = loadGoal(s, id)
  assert.equal(card.phase, 'complete', JSON.stringify(card))
  assert.equal(task.status, 'input')
  assert.deepEqual(
    card.steps.map((s) => s.kind),
    ['web', 'sources', 'document', 'email', 'check'],
  )
  assert.ok(card.steps.every((s) => s.status === 'done'))
  assert.ok(card.steps.at(-1)?.warnings?.includes('Verify the date with the organiser.'))
  assert.equal(card.modelCalls, 4)
  assert.equal(j.goalRecords, undefined)
  assert.equal(j.research, undefined)
  assert.deepEqual(m.webSources, [{ title: 'Venue', url: 'https://venue.example.org/rooms' }])
  assert.equal(m.sources?.length, 1)
  assert.equal(m.sources?.[0]?.connectorId, selected.id)
  assert.equal(calls.at(-1)?.config.model, review.model)
  assert.equal(s.settings.model.model, model.model)
  for (const call of calls.slice(1)) {
    const materials = JSON.stringify(call.messages)
    assert.match(materials, /introductions/)
    assert.match(materials, /organiser is Jo/)
    assert.doesNotMatch(materials, /unrelated chat|secret from/)
  }
  assert.match(JSON.stringify(calls[2].messages), /The venue opens on Friday/)
  const [file] = s.all('artifacts')
  assert.match(version(s, file.id).body, /## Sources/)
  assert.equal(file.sources?.[0]?.id, m.sources?.[0]?.id)
  assert.deepEqual(file.webSources, m.webSources)
  const [draft] = s.all('approvals')
  assert.equal(draft.state, 'pending')
  assert.equal(draft.action.type, 'draft_email')
  assert.deepEqual(draft.action.to, ['pat@example.org'])
  assert.equal(card.steps[3].approval, draft.id)
  assert.equal(card.steps[3].result, undefined)
  assert.throws(() => control(app, id, { action: 'resume' }), /ended/)
  assert.throws(() => control(app, id, { action: 'cancel' }), /ended/)
  assert.equal(s.all('approvals').length, 1)
})
test('malformed planner falls back locally. A remote worker or reviewer requires explicit consent before any excerpt is consumed', async (t) => {
  const app = await appFixture(t, async function* () {
    yield 'unavailable plan'
  })
  const { store: s, worker: w, calls } = app
  const id = await ready(app, 'Research venues and write a report and draft an email to Kim.')
  const { card } = loadGoal(s, id)
  assert.match(card.detail!, /local outline/)
  assert.deepEqual(
    card.steps.map((s) => s.kind),
    ['web', 'document', 'email', 'check'],
  )
  const steps = [step('document')]
  assert.throws(() => start(app, id, steps, { model: remote }), /Confirm/)
  assert.throws(() => start(app, id, steps, { reviewer: remote }), /Confirm/)
  assert.throws(() => start(app, id, steps, { connections: [w.kit.list()[0].id] }), /connections/)
  assert.throws(() => start(app, id, [step('sources'), ...steps], { connections: ['missing'] }), /source changed/)
  assert.throws(() => start(app, id, [step('web'), ...steps], { research: randomUUID() }), /expired/)
  assert.throws(() => start(app, id, [step('web'), ...steps]), /web pages/)
  assert.throws(() => start(app, id, [step('document')], { arbitrary: true }))
  assert.throws(() => start(app, id, [step('check')]))
  assert.equal(calls.length, 1)
  start(app, id, steps, { model: remote, confirmOnline: true })
  control(app, id, { action: 'pause' })
  assert.equal(loadGoal(s, id).card.phase, 'paused')
  assert.throws(() => control(app, id, { action: 'resume' }), /Confirm/)
  control(app, id, { action: 'resume', model, guidance: 'Use only the supplied details.' })
  w.kick()
  await idle(s)
  assert.equal(calls.length, 2)
  assert.match(JSON.stringify(calls[1].messages), /only the supplied details/)
  assert.equal(calls[1].config.provider, 'ollama')
})
test('a paused goal ignores late chunks, resumes only unfinished work and never silently uses an edited file revision', async (t) => {
  const began = waiting(),
    late = waiting()
  let drafts = 0
  const app = await appFixture(t, async function* (req) {
    if (req.system.includes('Propose a short work plan')) yield outline
    else if (req.responseFormat === 'json') {
      drafts++
      if (drafts === 1) {
        began.release()
        await late.done
        yield 'LATE STALE RESULT'
      } else yield mail
    } else yield '# Original\n\nAgreed details'
  })
  const { store: s, worker: w, calls } = app
  const id = await ready(app, 'Write a report and draft an email.')
  start(app, id, [step('document'), step('email')])
  w.kick()
  try {
    await began.done
    const live = loadGoal(s, id)
    assert.equal(live.card.steps[0].status, 'done')
    const file = s.need('artifacts', live.card.steps[0].artifact!)
    control(app, id, { action: 'pause' })
    assert.equal(loadGoal(s, id).card.phase, 'paused')
    assert.ok(calls.at(-1)?.signal?.aborted)
    writeArtifact(s, file, '# New version\n\nUnapproved change', 'you')
    control(app, id, { action: 'resume', guidance: 'Keep the note simple.' })
    w.kick()
  } finally {
    late.release()
  }
  await idle(s)
  const final = loadGoal(s, id)
  assert.equal(final.card.phase, 'complete', JSON.stringify(final.card))
  assert.deepEqual(
    final.card.steps.map((step) => step.attempts),
    [1, 2, 1],
  )
  assert.match(final.card.steps[2].warnings?.join(' ') || '', /version 1/)
  const prompt = JSON.stringify(calls.at(-1)?.messages)
  assert.match(prompt, /Agreed details/)
  assert.doesNotMatch(prompt, /Unapproved change|LATE STALE RESULT/)
  assert.equal(s.all('artifacts').length, 1)
  assert.equal(s.all('approvals').length, 1)
})
test('a failed scoped lookup can be narrowed or retried. No records means no model call', async (t) => {
  const app = await appFixture(t, async function* (r) {
    yield r.responseFormat === 'json' ? outline : '# Findings\n\nRed car [1].'
  })
  const { store: s, worker: w, calls } = app
  writeFileSync(join(w.kit.inboxPath, 'car.md'), 'A red car.')
  const id = await ready(app)
  start(app, id, [step('sources', 'nonmatching'), step('document')], { connections: [w.kit.list()[0].id] })
  w.kick()
  await idle(s)
  assert.equal(loadGoal(s, id).card.phase, 'blocked')
  assert.equal(calls.length, 1)
  control(app, id, { action: 'resume', query: 'car' })
  w.kick()
  await idle(s)
  const { card } = loadGoal(s, id)
  assert.equal(card.phase, 'complete', card.detail)
  assert.equal(calls.length, 2)
  assert.equal(card.steps[0].instruction, 'car')
})
test('recovery after a crash queues a local step and pauses a hosted one. Cancellation, expiry and request limits stop further work', async (t) => {
  const app = await appFixture(t, async function* () {
    yield outline
  })
  const { store: s, worker: w, calls } = app
  const id = await ready(app)
  const steps = [step('web'), step('document')]
  control(app, id, { action: 'start', model, research: randomUUID(), steps }, () => page)
  const { j, card } = loadGoal(s, id)
  s.patch('jobs', j.id, { state: 'running' })
  s.recover()
  assert.equal(loadGoal(s, id).j.state, 'queued')
  assert.equal(loadGoal(s, id).card.phase, 'running')
  s.patch('jobs', j.id, { state: 'running', model: remote })
  s.recover()
  assert.equal(loadGoal(s, id).card.phase, 'paused')
  assert.ok(loadGoal(s, id).j.research)
  const paused = loadGoal(s, id).card
  s.patch('messages', id, { goal: { ...paused, modelCalls: goalCreditLimit } })
  assert.throws(() => control(app, id, { action: 'resume' }), /limit/)
  s.patch('messages', id, { goal: paused })
  control(app, id, { action: 'resume' })
  expireGoals(s, card.expiresAt! + 1)
  w.kick()
  await idle(s)
  const checked = loadGoal(s, id)
  assert.equal(checked.card.phase, 'cancelled')
  assert.equal(checked.j.research, undefined)
  assert.equal(checked.task.status, 'stopped')
  assert.equal(calls.length, 1)
})
test('invalid or deleted prior work prevents silent success. A second review is never passed implicitly', async (t) => {
  const app = await appFixture(t, async function* (r) {
    if (r.system.includes('Propose a short work plan')) yield outline
    else if (r.config.provider === 'openai') yield '{"outcome":"unknown"}'
    else yield '# Original document\n\nVisible output'
  })
  const { store: s, worker: w } = app
  const id = await ready(app)
  start(app, id, [step('document')], { reviewer: review })
  w.kick()
  await idle(s)
  const { card } = loadGoal(s, id)
  assert.equal(card.phase, 'blocked')
  assert.equal(card.steps.at(-1)?.status, 'failed')
  assert.equal(s.all('approvals').length, 0)
  removeArtifact(s, card.steps[0].artifact!)
  control(app, id, { action: 'resume', reviewer: null })
  w.kick()
  await idle(s)
  const again = loadGoal(s, id)
  assert.equal(again.card.phase, 'blocked')
  assert.match(again.card.detail!, /deleted/)
  control(app, id, { action: 'cancel' })
  assert.equal(loadGoal(s, id).card.phase, 'cancelled')
})

test('a bounded correction preserves the original revision and must pass both the reviewer and the host checks', async (t) => {
  let checks = 0,
    documents = 0
  const app = await appFixture(t, async function* (req) {
    if (req.system.includes('Propose a short work plan')) yield outline
    else if (req.config.provider === 'openai') {
      if (checks++ === 0)
        yield JSON.stringify({ outcome: 'issues', findings: ['The venue name is missing.'], step: 1 })
      else {
        const supplied = JSON.stringify(req.messages)
        assert.match(supplied, /City Hall/)
        assert.doesNotMatch(supplied, /Unknown hall/)
        yield JSON.stringify({ outcome: 'pass', findings: [] })
      }
    } else if (documents++ === 0) yield '# Where to meet\n\nUnknown hall'
    else {
      assert.match(JSON.stringify(req.messages), /venue name is missing/)
      yield '# Where to meet\n\nCity Hall'
    }
  })
  const { store: s, worker: w, calls } = app
  const id = await ready(app, 'Write a short memo for our meeting at City Hall.')
  const plan = [step('document')]
  assert.throws(() => start(app, id, plan, { revise: true }), /local worker and local reviewer/)
  assert.throws(
    () => start(app, id, plan, { reviewer: remote, revise: true, confirmOnline: true }),
    /local worker and local reviewer/,
  )
  start(app, id, plan, { reviewer: review, revise: true })
  w.kick()
  await idle(s)
  const { card } = loadGoal(s, id)
  assert.equal(card.phase, 'complete', card.detail)
  assert.equal(card.revisionAttempt?.result, 'revised', JSON.stringify(card))
  assert.equal(card.steps[0].revised, true)
  assert.equal(card.steps[0].version, 2)
  assert.equal(card.modelCalls, 5)
  assert.equal(s.all('artifacts').length, 1)
  const [file] = s.all('artifacts')
  assert.match(version(s, file.id, 1).body, /Unknown hall/)
  assert.match(version(s, file.id, 2).body, /City Hall/)
  assert.deepEqual(
    calls.map((r) => r.config.provider),
    ['ollama', 'ollama', 'openai', 'ollama', 'openai'],
  )
  const usage = s.getMeta<Record<string, { requests: number }>>('usage', {})
  assert.equal(usage['openai/local-check'].requests, 2)
  assert.equal(usage['ollama/' + model.model].requests, 3)
})
test('a rejected revision is discarded, and an invalid local verdict can be retried once without accepting it as a pass', async (t) => {
  let checks = 0,
    writes = 0
  const app = await appFixture(t, async function* (req) {
    if (req.system.includes('Propose a short work plan')) yield outline
    else if (Object.hasOwn(req.jsonSchema?.properties || {}, 'outcome')) {
      checks++
      if (checks === 1) yield '{"outcome":"pass","findings":['
      else if (checks === 2) yield JSON.stringify({ outcome: 'issues', concern: 'The label needs an update.' })
      else yield JSON.stringify({ outcome: 'uncertain', findings: ['Unclear change.'] })
    } else yield (++writes === 1 ? '# Original' : '# Candidate') + '\n\nDetails.'
  })
  const { store: s, worker: w } = app
  const id = await ready(app)
  start(app, id, [step('document')], { reviewer: model, revise: true })
  w.kick()
  await idle(s)
  const { card } = loadGoal(s, id)
  assert.equal(checks, 3)
  assert.equal(writes, 2)
  assert.equal(card.phase, 'complete')
  assert.equal(card.revisionAttempt?.result, 'kept')
  assert.deepEqual(card.steps.at(-1)?.warnings, ['The label needs an update.'])
  assert.equal(s.all('versions').length, 1)
  assert.match(version(s, card.steps[0].artifact!).body, /Original/)
})
test('if a person edits a file during the second check, retain their text and report the change', async (t) => {
  let checks = 0
  const app = await appFixture(t, async function* (req) {
    if (req.system.includes('Propose a short work plan')) yield outline
    else if (req.config.provider === 'openai') {
      if (!checks++) yield JSON.stringify({ outcome: 'issues', findings: ['Bad heading.'], step: 1 })
      else {
        writeArtifact(s, s.all('artifacts')[0], '# Kept personal edit', 'you')
        yield JSON.stringify({ outcome: 'pass', findings: [] })
      }
    } else yield checks ? '# Candidate' : '# Original'
  })
  const s: import('../server/store.ts').Store = app.store
  const id = await ready(app)
  start(app, id, [step('document')], { reviewer: review, revise: true })
  app.worker.kick()
  await idle(s)
  const { card } = loadGoal(s, id)
  assert.equal(card.phase, 'complete')
  assert.equal(card.revisionAttempt?.result, 'kept')
  assert.match(card.steps.at(-1)?.warnings?.join(' ') || '', /changed after this step/)
  assert.match(version(s, card.steps[0].artifact!).body, /personal edit/)
  assert.equal(s.all('versions').length, 2)
})
test('a corrected email creates one pending review with the original approved address list', async (t) => {
  let reviews = 0
  const app = await appFixture(t, async function* (r) {
    if (r.system.includes('Propose a short work plan')) yield outline
    else if (r.config.provider === 'openai')
      yield reviews++ === 0
        ? JSON.stringify({ outcome: 'issues', findings: ['Be more specific about the location.'], step: 1 })
        : JSON.stringify({ outcome: 'pass', findings: [] })
    else
      yield JSON.stringify({
        subject: 'Team plan',
        body: reviews ? 'Subject: Team plan\n\nSee you by the lake.' : 'See you there.',
      })
  })
  const { store: s, worker: w } = app
  const id = await ready(app, 'Please draft an email to sam@example.org about meeting at the lake.')
  start(app, id, [step('email')], { reviewer: review, revise: true })
  w.kick()
  await idle(s)
  const approvals = s.all('approvals')
  assert.equal(approvals.length, 1)
  assert.equal(approvals[0].state, 'pending')
  assert.equal(approvals[0].action.type, 'draft_email')
  assert.deepEqual(approvals[0].action.to, ['sam@example.org'])
  assert.equal(approvals[0].action.body, 'See you by the lake.')
})

test('finished goal follow-ups read the original work in isolation and never guess which of several files to edit', async (t) => {
  const app = await appFixture(t, async function* (request) {
    if (request.system.includes('Propose a short work plan')) yield outline
    else if (Object.keys(request.jsonSchema?.properties || {}).includes('subject'))
      yield JSON.stringify({ subject: 'Note', body: 'Private unsent email wording.' })
    else if (request.messages[0].content.includes('Current output: Create a whiteboard'))
      yield '# Alternatives\n\n## Pros\n- Sunny location\n- Free parking'
    else if (request.messages[0].content.includes('Current output: Write a document'))
      yield '# Event plan\n\nCourtyard reservation plan'
    else if (request.messages[0].content.includes('Current output: Analyse'))
      yield 'More natural daylight makes an outdoor location preferable.'
    else yield 'The courtyard offers daylight.'
  })
  const { store: s, worker: w, calls } = app
  s.addMessage({ role: 'user', channel: mainId, text: 'Completely unrelated conversation here.' })
  const file = await attach(s, 'notes.txt', Buffer.from('Raw attachment content is private.'))
  const id = await ready(app, 'Compare locations and make a report, whiteboard and email draft.', [file.id])
  start(app, id, [step('analysis'), step('document'), step('whiteboard'), step('email')])
  w.kick()
  await idle(s)
  const { task, card } = loadGoal(s, id)
  assert.equal(card.phase, 'complete', JSON.stringify(card))
  const document = card.steps[1].artifact!
  const board = card.steps[2].artifact!
  assert.equal(task.artifact, board)
  const follow = (text: string) => enqueue(s, { channel: mainId, task: task.id, text })
  const size = s.all('messages').length
  assert.throws(() => follow('Shorten it.'), /Name one file/)
  assert.equal(s.all('messages').length, size)
  const question = follow('Which option was better and why?')
  assert.equal(s.jobForMessage(question.id)?.mode, 'answer')
  assert.ok(question.internal)
  w.kick()
  await idle(s)
  const body = JSON.stringify(calls.at(-1)?.messages)
  assert.match(body, /Courtyard reservation plan/)
  assert.match(body, /Free parking/)
  assert.match(body, /More natural daylight/)
  assert.doesNotMatch(body, /unrelated conversation|Raw attachment content|Private unsent email/)
  assert.equal(s.need('artifacts', board).version, 1)
  assert.equal(s.need('artifacts', document).version, 1)
  s.meta('preferences', { model: remote })
  assert.throws(() => follow('Which option was better?'), /Review the model/)
  assert.throws(
    () => enqueue(s, { channel: mainId, task: task.id, text: 'Which option was better?', goalModel: model }),
    /Review the model/,
  )
  s.meta('preferences', { model })
  const view = follow('What does the report say?')
  assert.equal(s.jobForMessage(view.id)?.reference?.id, document)
  w.kick()
  await idle(s)
  assert.doesNotMatch(JSON.stringify(calls.at(-1)?.messages), /Free parking/)
  const update = follow('Shorten the report.')
  assert.equal(s.jobForMessage(update.id)?.compose.artifact, document)
  w.kick()
  await idle(s)
  assert.equal(s.need('artifacts', board).version, 1)
  assert.equal(s.need('artifacts', document).version, 2)
  assert.equal(s.need('tasks', task.id).title, task.title)
})

test('a malformed numeric email is rechecked locally, repeated headers are removed and structured objections are retained', async (t) => {
  let drafts = 0
  const app = await appFixture(t, async function* (req) {
    if (req.system.includes('Propose a short work plan')) yield outline
    else if (req.system.includes('independent quality reviewer'))
      yield JSON.stringify({
        outcome: 'issues',
        findings: [{ issue: 'Confirm any additional costs.', step: 1, severity: 'medium' }],
      })
    else if (!drafts++) yield JSON.stringify({ subject: 'Workshop comparison', body: 'Pay the extra $180.' })
    else
      yield JSON.stringify({
        subject: 'Subject: Workshop comparison',
        body: 'To: stranger@example.org\nCc: someone@example.org\nSubject: Workshop comparison\n\nFor all 40 people the total is $2,240.',
      })
  })
  const text =
    'Draft an email to robin@example.org for a group of 40 people. Workshop A has 32 seats at $49 per person. Workshop B has 45 seats at $56 per person.'
  const id = await ready(app, text)
  start(app, id, [step('email')], { reviewer: model })
  app.worker.kick()
  await idle(app.store)
  const { card } = loadGoal(app.store, id)
  assert.equal(card.phase, 'complete', JSON.stringify(card))
  assert.equal(drafts, 2)
  assert.deepEqual(card.steps.at(-1)?.warnings, ['Confirm any additional costs.'])
  const { action } = app.store.all('approvals')[0]
  assert.equal(action.type, 'draft_email')
  assert.equal(action.subject, 'Workshop comparison')
  assert.deepEqual(action.to, ['robin@example.org'])
  assert.equal(action.body, 'For all 40 people the total is $2,240.')
})

test('a planner cannot propose a private app based on its guess or lose requested files because one source was excluded', () => {
  const guessed = JSON.stringify({
    title: 'Workshop',
    web: true,
    sources: true,
    query: 'company',
    steps: [step('analysis')],
  })
  const kinds = (text: string) => preparePlan(text, guessed).steps.map((s) => s.kind)
  assert.deepEqual(kinds('Compare the prices and write a report, then draft an email. No need for web access.'), [
    'analysis',
    'document',
    'email',
    'check',
  ])
  assert.deepEqual(kinds('Write a report without creating any slides.'), ['analysis', 'document', 'check'])
  assert.deepEqual(kinds('Do not search the web. Check my inbox and write a memo.'), [
    'sources',
    'analysis',
    'document',
    'check',
  ])
  assert.deepEqual(kinds('Use the attached CSV to make a chart and an interactive dashboard.'), [
    'analysis',
    'page',
    'data',
    'check',
  ])
  assert.deepEqual(kinds('Make a poster and an animation.'), ['analysis', 'design', 'motion', 'check'])
})
test('a chart and an offline dashboard use the original attached CSV without model transcription', async (t) => {
  const app = await appFixture(t, async function* (request) {
    assert.match(request.system, /Propose a short work plan/)
    yield outline
  })
  const { store: s, worker: w, calls } = app
  const csv = 'Product,January,February\nApricots,15,22\nPears,7,10\n'
  const file = await attach(s, 'sales.csv', Buffer.from(csv))
  const id = await ready(app, 'Use the attached CSV for a line chart and a dashboard of February sales.', [
    file.id,
  ])
  start(app, id, [step('data'), step('page')])
  w.kick()
  await idle(s)
  const { card } = loadGoal(s, id)
  assert.equal(card.phase, 'complete', JSON.stringify(card))
  assert.equal(calls.length, 1)
  const [data, page] = s.all('artifacts')
  assert.equal(data.kind, 'data')
  assert.equal(data.chart?.style, 'Line')
  assert.match(version(s, data.id).body, /Apricots,15,22/)
  assert.equal(page.kind, 'page')
  assert.match(version(s, page.id).body, /Pears/)
  assert.match(version(s, page.id).body, /February/)
})

test('a shared tab is bound to the exact approved models at start and after a pause', async (t) => {
  const app = await appFixture(t, async function* () {
    yield outline
  })
  const { store: s } = app
  const excerpt: BrowserReading = { ...page, tabConsent: 'local', tabRecipients: [] }
  const id = await ready(app)
  const opts = {
    action: 'start',
    revision: loadGoal(s, id).card.revision,
    steps: [step('web'), step('document')],
    model,
    confirmOnline: true,
    research: randomUUID(),
  }
  assert.throws(() => control(app, id, { ...opts, reviewer: remote }, () => excerpt), /tab was not shared/)
  assert.throws(
    () =>
      control(app, id, { ...opts, model: remote }, () => ({
        ...excerpt,
        tabConsent: 'online',
        tabRecipients: [{ ...remote, model: 'other' }],
      })),
    /tab was not shared/,
  )
  control(app, id, opts, () => excerpt)
  control(app, id, { action: 'pause', revision: loadGoal(s, id).card.revision })
  const resume = { action: 'resume', revision: loadGoal(s, id).card.revision, confirmOnline: true }
  assert.throws(() => control(app, id, { ...resume, model: remote }), /tab was not shared/)
  assert.throws(() => control(app, id, { ...resume, reviewer: remote }), /tab was not shared/)
  control(app, id, { ...resume, model: review })
  assert.equal(loadGoal(s, id).card.phase, 'running')
  control(app, id, { action: 'cancel', revision: loadGoal(s, id).card.revision })
  assert.equal(loadGoal(s, id).j.research, undefined)
})

test('only selected rules, skills and memories reach the work and review. Editing a selection blocks a late reply until it is dropped', async (t) => {
  const waitingFor = waiting(),
    release = waiting()
  const app = await appFixture(t, async function* (req) {
    if (req.system.includes('Propose a short work plan')) yield outline
    else if (req.system.includes('independent quality reviewer'))
      yield JSON.stringify({ outcome: 'pass', findings: [] })
    else if (req.messages[0].content.includes('Owner prefers cyan paper')) {
      waitingFor.release()
      await release.done
      yield '# Now stale'
    } else yield '# Current result'
  })
  const { store: s, worker: w, calls } = app
  const entries = (['memory', 'rule', 'skill', 'memory'] as const).map((kind, index) =>
    s.put('notes', {
      ...entity(),
      title: 'Item ' + index,
      kind,
      enabled: true,
      body: [
        'Owner prefers cyan paper',
        'Use short active sentences',
        'Write a clear takeaway first',
        'Unrelated memory about cats',
      ][index],
    }),
  )
  const notes = entries.slice(0, 3).map(({ id, updatedAt }) => ({ id, updatedAt }))
  const id = await ready(app)
  assert.doesNotMatch(JSON.stringify(calls[0]), /cyan|active sentences|takeaway|cats/)
  assert.throws(() => start(app, id, [step('document')], { notes: [notes[0], notes[0]] }), /distinct/)
  assert.throws(() => start(app, id, [step('document')], { notes: [{ ...notes[0], updatedAt: 1 }] }), /changed/)
  s.meta('preferences', { memory: false })
  assert.throws(() => start(app, id, [step('document')], { notes }), /changed/)
  s.meta('preferences', { memory: true })
  start(app, id, [step('document')], { notes, reviewer: review })
  w.kick()
  await waitingFor.done
  s.patch('notes', entries[0].id, { body: 'Another preference entirely' })
  release.release()
  await idle(s)
  const current = loadGoal(s, id)
  assert.equal(current.card.phase, 'blocked')
  assert.equal(s.all('artifacts').length, 0)
  assert.doesNotMatch(
    JSON.stringify(current.card),
    /cyan paper|preference entirely|active sentences|takeaway|cats/,
  )
  for (const expected of ['cyan paper', 'active sentences', 'takeaway'])
    assert.match(JSON.stringify(calls[1]), new RegExp(expected))
  assert.doesNotMatch(JSON.stringify(calls[1]), /Unrelated memory/)
  const resume = { action: 'resume', revision: current.card.revision }
  assert.throws(() => control(app, id, resume), /changed/)
  control(app, id, { ...resume, dropNotes: true })
  w.kick()
  await idle(s)
  assert.equal(loadGoal(s, id).card.phase, 'complete')
  assert.doesNotMatch(
    JSON.stringify(calls.slice(2)),
    /cyan paper|preference entirely|active sentences|takeaway|cats/,
  )
  assert.equal(s.all('artifacts')[0].title, 'Current result')
})

test('cancelling keeps the original attachments and source lookup out of later task replies', async (t) => {
  const app = await appFixture(t, async function* (request) {
    yield request.system.includes('Propose') ? outline : 'A new answer.'
  })
  const { store: s, worker: w, calls } = app
  const file = await attach(s, 'private.txt', Buffer.from('Original confidential attachment 4812'))
  const id = await ready(app, 'Write a report from my mail.', [file.id])
  control(app, id, { action: 'cancel' })
  const { task } = loadGoal(s, id)
  const compose = { channel: mainId, task: task.id, text: 'What went wrong?' }
  s.meta('preferences', { model: remote })
  assert.throws(() => enqueue(s, compose), /Review the model/)
  s.meta('preferences', { model })
  const result = enqueue(s, compose)
  assert.equal(s.jobForMessage(result.id)?.goalThread, id)
  w.kick()
  await idle(s)
  const final = s.need('messages', result.id)
  assert.equal(final.status, 'done', final.error)
  assert.doesNotMatch(JSON.stringify(calls.at(-1)), /Original confidential attachment/)
  assert.equal(loadGoal(s, id).card.phase, 'cancelled')
})
