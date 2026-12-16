import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { appFixture, idle } from './harness.ts'
import { enqueue } from '../server/intent.ts'
import { version } from '../server/files.ts'
import { streamModel } from '../server/providers/index.ts'
import { loadGoal, runCommand } from '../server/goals/state.ts'
import { mainId } from '../shared/app.ts'
import { slideParts } from '../shared/formats.ts'
import { stepDrafts } from '../shared/goals.ts'

const options = { skip: process.env.OPENDAWN_TEST_GOALS !== '1', timeout: 420000 }
async function goal(t: TestContext, text: string) {
  const debug = process.env.OPENDAWN_TEST_GOAL_DEBUG === '1'
  const app = await appFixture(t, async function* (params) {
    assert.equal(params.config.provider, 'ollama')
    let answer = ''
    for await (const chunk of streamModel(params)) {
      answer += chunk
      yield chunk
    }
    if (debug) console.log('Response', answer.slice(0, 2500))
  })
  const { store: s, worker: w } = app
  const m = enqueue(s, { channel: mainId, text: '/goal ' + text })
  w.kick()
  await idle(s, 125000)
  const { card } = loadGoal(s, m.id)
  assert.equal(card.phase, 'ready')
  assert.equal(card.detail, undefined)
  assert.equal(s.all('artifacts').length, 0)
  assert.equal(s.all('approvals').length, 0)
  return { s, w, id: m.id, card, debug }
}
test(
  'the local model completes a real workshop comparison, two slides and a separately reviewed email',
  options,
  async (t) => {
    const { s, w, id, card, debug } = await goal(
      t,
      'Use the attached facts to compare the workshops, make a two-slide presentation and draft an email to robin@example.org. Workshop A has 32 seats and costs $49 per person. Workshop B has 45 seats and costs $56 per person. Explain the tradeoff for a group of 40 people. No need for web access.',
    )
    const steps = card.steps
      .filter((p) => !['check', 'web', 'sources'].includes(p.kind))
      .map(({ kind, instruction }) => ({ kind, instruction }))
    assert.ok(steps.some((v) => v.kind === 'slides'))
    assert.ok(steps.some((v) => v.kind === 'email'))
    runCommand(
      w,
      id,
      { action: 'start', revision: card.revision, model: card.model, steps, reviewer: card.model },
      () => undefined,
    )
    w.kick()
    await idle(s, 280000)
    const { card: final } = loadGoal(s, id)
    if (debug) console.log(JSON.stringify(final, null, 2))
    assert.equal(final.phase, 'complete', final.detail)
    assert.equal(final.steps.at(-1)?.kind, 'check')
    assert.equal(final.steps.at(-1)?.status, 'done')
    const slides = s.all('artifacts').find((file) => file.kind === 'slides')!
    assert.ok(slides)
    const body = version(s, slides.id).body
    assert.equal(slideParts(body).length, 2, body)
    assert.match(body, /\b(?:A|32)\b/i)
    assert.match(body, /\b(?:B|45)\b/i)
    const drafts = s.all('approvals')
    assert.equal(drafts.length, 1)
    assert.equal(drafts[0].state, 'pending')
    assert.equal(drafts[0].action.type, 'draft_email')
    assert.deepEqual(drafts[0].action.to, ['robin@example.org'])
    const content = drafts[0].action.body
    assert.match(content, /workshop B/i)
    assert.match([body, content, final.steps.find((step) => step.kind === 'analysis')?.result].join(' '), /2,?240/)
    assert.doesNotMatch(content, /\b1,?960\b|I have (?:booked|sent|paid)/i)
  },
)

test(
  'the local model can combine a synthetic web excerpt and an explicitly authorized local source in an editable report',
  options,
  async (t) => {
    const { s, w, id, card, debug } = await goal(
      t,
      'Compare the current visitor limit on the public garden page with the group size saved in my inbox. Write a short report giving each figure with its own citation. Use the exact numbers. No other sources.',
    )
    writeFileSync(
      join(w.kit.inboxPath, 'outing.txt'),
      'Garden outing. Our group consists of 37 visitors. The trip is planned for Friday.',
    )
    const connection = w.kit.list().find((c) => c.builtin === 'inbox')!
    const steps = [
      { kind: 'web', instruction: stepDrafts.web },
      { kind: 'sources', instruction: 'outing' },
      {
        kind: 'document',
        instruction:
          'Give the visitor limit with [1] and our group size with [2]. State if the group fits. Do not calculate any other quantity.',
      },
    ]
    runCommand(
      w,
      id,
      {
        action: 'start',
        revision: card.revision,
        model: card.model,
        steps,
        connections: [connection.id],
        research: randomUUID(),
      },
      () => ({
        url: 'https://garden.example.org/rules',
        title: 'Garden admission',
        text: 'The garden has a maximum capacity of 42 visitors at one time.',
        links: [],
      }),
    )
    w.kick()
    await idle(s, 280000)
    const { card: final, j } = loadGoal(s, id)
    if (debug) console.log(JSON.stringify(final, null, 2))
    assert.equal(final.phase, 'complete', final.detail)
    const doc = s.all('artifacts').find((f) => f.kind === 'document')!
    const body = version(s, doc.id).body.split('\n## Sources')[0]
    assert.match(body, /\b42\b/)
    assert.match(body, /\b37\b/)
    assert.match(body, /\[1\]/)
    assert.match(body, /\[2\]/)
    assert.equal(doc.webSources?.length, 1)
    assert.equal(doc.sources?.length, 1)
    assert.equal(j.research, undefined)
    assert.equal(j.goalRecords, undefined)
    assert.equal(doc.webReview, undefined)
  },
)
