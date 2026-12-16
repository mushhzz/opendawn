import test from 'node:test'
import assert from 'node:assert/strict'
import { workspace, addChannel, job } from './harness.ts'
import { enqueue, newTask } from '../server/intent.ts'
import { assemble, history, systemPrompt, taskContext } from '../server/context.ts'
import { entity } from '../server/store.ts'
import { mainId } from '../shared/app.ts'
import { wantsProjectChange } from '../server/worker.ts'

const empty = { items: [], errors: [], truncated: false }
test('standalone requests get matching memories without unrelated facts or previous data', (t) => {
  const s = workspace(t)
  const send = (text: string) => enqueue(s, { channel: mainId, text })
  send('Remember that the garden project is called Banksia.')
  send('Remember that I prefer Australian English.')
  s.addMessage({ channel: mainId, text: 'Private revenue 18723', role: 'assistant' })
  const garden = job(s, 'Make a garden workshop deck', 'artifact', { kind: 'slides' })
  assert.match(systemPrompt(s, garden), /Banksia/)
  const bakery = job(s, 'Design a presentation that helps collect feedback in a bakery.', 'artifact', {
    kind: 'slides',
  })
  const request = assemble(s, bakery, empty)
  assert.doesNotMatch(JSON.stringify(request), /Banksia|garden|revenue|18723|welcome|I’ll have a morning brief/)
  assert.match(request.system, /Australian English/)
  assert.equal(request.messages.length, 1)
  const mail = job(s, 'Draft an email about that repair', 'action')
  assert.doesNotMatch(JSON.stringify(assemble(s, mail, empty)), /Banksia|garden|revenue|18723/)
  const explicit = job(s, 'Write a report from the previous messages', 'artifact', { kind: 'document' })
  assert.match(JSON.stringify(history(s, explicit)), /18723/)
})

test('forgetting and disabling saved memories leave memory commands out of history', (t) => {
  const s = workspace(t)
  const send = (text: string) => enqueue(s, { channel: mainId, text })
  send('Remember that my preferred coffee is espresso.')
  send('What do you remember about me?')
  s.meta('preferences', { ...s.settings, memory: false })
  assert.doesNotMatch(JSON.stringify(assemble(s, job(s, 'What coffee do I like?'), empty)), /espresso/)
  s.meta('preferences', { ...s.settings, memory: true })
  assert.match(systemPrompt(s, job(s, 'What coffee do I like?')), /espresso/)
  send('Forget espresso')
  assert.equal(s.all('notes').length, 0)
  assert.doesNotMatch(JSON.stringify(assemble(s, job(s, 'What coffee do I like?'), empty)), /espresso/)
})

test('ordinary conversations share relevant facts across channels while project and task threads stay scoped', (t) => {
  const s = workspace(t)
  const ch = addChannel(s),
    project = addChannel(s, 'session'),
    other = addChannel(s, 'session')
  const body = (channel: string, text: string, internal = false, task?: string) =>
    s.addMessage({ channel, role: 'assistant', internal, task, text: 'Orchard opening ' + text })
  const visible = newTask(s, { channel: ch.id, text: 'Arrange opening' }, 'done', 'Open at eight')
  const hidden = newTask(s, { channel: ch.id, text: 'Reply to customer' }, 'review', 'Private reply 713')
  newTask(s, { channel: project.id, text: 'Private coding job' }, 'input', 'Source snippet ABC')
  body(ch.id, 'public note 543', false, visible.id)
  body(project.id, 'secret code 129')
  body(other.id, 'other code 148')
  body(ch.id, 'private thread 362', true, hidden.id)
  for (const provider of ['ollama', 'codex'] as const) {
    const request = { ...job(s, 'Orchard opening'), model: { provider, model: '' } }
    const cross = JSON.stringify(history(s, request))
    assert.match(cross, /public note 543/)
    assert.doesNotMatch(cross, /secret code|other code|private thread/)
    const summary = JSON.stringify(taskContext(s, request))
    assert.match(summary, /Open at eight/)
    assert.doesNotMatch(summary, /Private coding job|Source snippet|Private reply/)
    const code = JSON.stringify(
      history(s, { ...request, mode: 'session', compose: { ...request.compose, channel: project.id } }),
    )
    assert.match(code, /secret code/)
    assert.doesNotMatch(code, /other code|private thread|public note/)
  }
  assert.match(
    JSON.stringify(history(s, job(s, 'Orchard opening', 'answer', { channel: ch.id, task: hidden.id }))),
    /private thread 362/,
  )
  s.meta('preferences', { ...s.settings, history: false })
  assert.equal(history(s, job(s, 'Orchard opening')).relevant.length, 0)
})

test('only the selected skill runs and disabled rules, identity and memories are omitted', (t) => {
  const s = workspace(t)
  const add = (kind: 'rule' | 'memory' | 'skill', body: string, enabled = true) =>
    s.put('notes', { ...entity(), kind, body, title: body, enabled })
  add('rule', 'Keep the answer crisp.')
  add('rule', 'Secret inactive rule', false)
  add('memory', 'Call me Secret', false)
  add('skill', 'Secret other skill')
  const skill = add('skill', 'Identify decisions')
  const q = job(s, 'Extract notes', 'answer', { skill: skill.id })
  const prompt = systemPrompt(s, q)
  assert.match(prompt, /Keep the answer crisp/)
  assert.match(prompt, /Identify decisions/)
  assert.doesNotMatch(prompt, /Secret/)
})

test('coding requests distinguish a narrow change from an explanation or a review', () => {
  for (const q of [
    'Change the footer. Do not change anything else.',
    'Add documentation without touching the function signature.',
    'Fix this file, don’t edit other files.',
  ])
    assert.equal(wantsProjectChange(q), true, q)
  for (const q of [
    'Read-only review. How would you fix this?',
    'Please explain how to change this.',
    'Do not change any files. Describe a fix.',
    'Review only. Suggest changes.',
    'Generate a summary without editing code.',
  ])
    assert.equal(wantsProjectChange(q), false, q)
})
