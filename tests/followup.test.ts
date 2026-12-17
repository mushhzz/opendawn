import test from 'node:test'
import assert from 'node:assert/strict'
import { mainId } from '../shared/app.ts'
import { addChannel, appFixture, idle, workspace } from './harness.ts'
import { enqueue, makeKind, newTask, plan } from '../server/intent.ts'
import { assemble, taskContext } from '../server/context.ts'
import { version, writeArtifact } from '../server/files.ts'

const empty = { items: [], errors: [], truncated: false }

test('follow-ups pin and query the actual document, create a version for edits and keep conversions separate', async (t) => {
  const {
    store: s,
    worker,
    calls,
  } = await appFixture(t, async function* (request) {
    const ask = request.messages.at(-1)!.content
    if (request.system.includes('complete Markdown document'))
      yield ask.includes('Current file to revise')
        ? '# Proposal\n\nThe revised price is 842.'
        : '# Proposal\n\nThe base price is 721.'
    else if (request.responseFormat)
      yield JSON.stringify({
        title: 'Proposal',
        subtitle: 'First meeting',
        slide2: 'Budget | The price is 842 | Invoices due',
        slide3: 'Timing | Start Monday | Review Friday',
      })
    else yield 'The price is 721.'
  })
  const send = async (text: string) => {
    const message = enqueue(s, { text, channel: mainId }, { desktopChat: true })
    worker.kick()
    await idle(s)
    const result = s.need('messages', message.id)
    assert.equal(result.status, 'done', result.error)
    return result
  }
  const original = await send('Write a proposal for a small import business.')
  assert.ok(original.artifact)
  const question = enqueue(s, { text: 'What price does it mention?', channel: mainId })
  const initial = s.need('artifacts', original.artifact)
  writeArtifact(s, initial, '# Proposal\n\nUpdated while the request was queued, now 840.', 'you')
  worker.kick()
  await idle(s)
  assert.equal(s.need('messages', question.id).text, 'The price is 721.')
  assert.match(calls[1].messages.at(-1)!.content, /721/)
  assert.doesNotMatch(calls[1].messages.at(-1)!.content, /840/)
  assert.equal(s.need('artifacts', initial.id).version, 2)
  const updated = await send('Please change the price in that proposal to 842.')
  assert.equal(updated.artifact, initial.id)
  assert.match(calls[2].messages.at(-1)!.content, /840/)
  assert.equal(s.need('artifacts', initial.id).version, 3)
  assert.match(version(s, initial.id).body, /842/)
  assert.match(version(s, initial.id, 1).body, /721/)
  const slides = await send('Turn that proposal into a 3-slide deck. Include the updated price.')
  assert.equal(slides.goal, undefined)
  assert.deepEqual(s.jobForMessage(slides.id)?.reference, { id: initial.id, version: 3 })
  assert.notEqual(slides.artifact, initial.id)
  assert.equal(s.need('artifacts', slides.artifact!).kind, 'slides')
  assert.match(calls[3].messages.at(-1)!.content, /842/)
  assert.doesNotMatch(JSON.stringify(calls[3].messages), /721|840/)
  assert.match(calls[3].system, /copying exact figures/)
  assert.match(version(s, slides.artifact!).body, /Timing/)
  assert.equal(s.need('artifacts', initial.id).version, 3)

  const conversion = s.jobForMessage(slides.id)!
  const withChat = {
    ...conversion,
    compose: { ...conversion.compose, text: 'Turn that report and our earlier discussion into slides.' },
  }
  const request = assemble(s, withChat, empty)
  assert.match(JSON.stringify(request.messages.slice(0, -1)), /721/)
  assert.match(request.messages.at(-1)!.content, /842/)
})

test('a direct conversion needs a matching current file, and an explicit quote can select an older versioned file', (t) => {
  const s = workspace(t)
  const original = s.all('tasks')
  const ask = (text: string) => enqueue(s, { channel: mainId, text }, { desktopChat: true })
  const missing = (text: string) => {
    const m = ask(text)
    assert.match(m.text, /reply to the message|attach/i, text)
    assert.equal(m.task, undefined)
    assert.equal(m.goal, undefined)
    assert.equal(s.jobForMessage(m.id), undefined)
  }
  const convert = 'Turn that proposal into a 3-slide deck. Include the updated budget number.'
  missing(convert)
  const proposal = writeArtifact(s, { title: 'Film', kind: 'document', channel: mainId }, '# Film', 'you')
  const receipt = s.addMessage({
    role: 'assistant',
    channel: mainId,
    text: 'Ready',
    artifact: proposal.id,
    updatedAt: Date.now() - 91 * 60_000,
  })
  missing(convert)
  s.addMessage({ role: 'assistant', channel: mainId, text: 'Updated', artifact: proposal.id })
  s.addMessage({ role: 'assistant', channel: mainId, text: 'Unrelated turn.' })
  missing(convert)
  const sheet = writeArtifact(s, { title: 'Other', kind: 'sheet', channel: mainId }, 'Name,Count\nA,5', 'you')
  for (const text of [convert, 'Make a presentation from that proposal.']) {
    s.addMessage({ role: 'assistant', channel: mainId, text: 'Ready', artifact: sheet.id })
    missing(text)
  }
  assert.deepEqual(s.all('tasks'), original)
  assert.equal(s.all('jobs').length, 0)
  const quoted = enqueue(s, { channel: mainId, text: convert, quote: receipt.id }, { desktopChat: true })
  assert.deepEqual(s.jobForMessage(quoted.id)?.reference, { id: proposal.id, version: 1 })
  s.addMessage({ role: 'assistant', channel: mainId, text: 'Here it is.', artifact: proposal.id })
  const current = ask('Please turn the revised report into a presentation.')
  assert.deepEqual(s.jobForMessage(current.id)?.reference, { id: proposal.id, version: 1 })
  const fresh = ask('Turn this text into a deck: our presentation will cover three ideas.')
  assert.equal(s.jobForMessage(fresh.id)?.mode, 'artifact')
  assert.equal(s.jobForMessage(fresh.id)?.reference, undefined)
})

test('questions and conversions inside a task do not overwrite its original file', (t) => {
  const s = workspace(t)
  const item = writeArtifact(
    s,
    { title: 'Studio', kind: 'slides', channel: mainId },
    '# Studio\n\nBudget is 591.',
    'you',
  )
  const task = newTask(
    s,
    { channel: mainId, text: 'Create a slide deck', artifact: item.id, kind: 'slides' },
    'done',
  )
  const message = enqueue(s, { channel: mainId, task: task.id, text: 'How many slides are in this deck?' })
  const job = s.jobForMessage(message.id)!
  assert.equal(job.mode, 'answer')
  assert.equal(job.reference?.id, item.id)
  assert.match(assemble(s, job, empty).messages.at(-1)!.content, /591/)
  const convert = enqueue(s, {
    channel: mainId,
    artifact: item.id,
    text: 'Convert these slides into a concise document.',
  })
  const conversion = s.jobForMessage(convert.id)!
  assert.equal(conversion.mode, 'artifact')
  assert.equal(conversion.compose.kind, 'document')
  assert.equal(conversion.compose.artifact, undefined)
  assert.equal(conversion.reference?.id, item.id)
})

test('only quoted or immediately relevant files are attached, and sessions cannot supply hidden content', (t) => {
  const s = workspace(t),
    work = addChannel(s),
    code = addChannel(s, 'session')
  const seed = (channel: string, id: string) => {
    const item = writeArtifact(s, { title: 'Studio', kind: 'document', channel }, '# Studio\n\n' + id, 'you')
    const message = s.addMessage({ role: 'assistant', channel, text: 'Created a document.', artifact: item.id })
    return { item, message }
  }
  const ordinary = seed(work.id, 'shared by quote'),
    project = seed(code.id, 'project secret')
  const quote = enqueue(s, { channel: mainId, text: 'Summarize the file.', quote: ordinary.message.id })
  assert.equal(s.jobForMessage(quote.id)?.reference?.id, ordinary.item.id)
  assert.throws(
    () => enqueue(s, { channel: mainId, text: 'Summarize the file.', quote: project.message.id }),
    /original conversation/,
  )
  assert.throws(
    () => enqueue(s, { channel: mainId, text: 'Make this better.', artifact: project.item.id }),
    /original channel/,
  )
  assert.throws(
    () => enqueue(s, { channel: code.id, text: 'Summarize it.', quote: ordinary.message.id }),
    /original conversation/,
  )
  newTask(s, { channel: work.id, text: 'Private family task' }, 'done', 'private details')
  const session = enqueue(s, { channel: code.id, text: 'Plan my day' })
  const sessionJob = s.jobForMessage(session.id)!
  assert.equal(sessionJob.mode, 'session')
  assert.doesNotMatch(JSON.stringify(taskContext(s, sessionJob)), /family|private details/)
  for (const text of [
    'Write a report that compares similar projects.',
    'Draft an email to sam@example.com about the workshop.',
    'Make a new website that has a contact form.',
    'Create a chart for the inventory.',
    'Build a new website for my shop. Make it modern.',
    'Draft an email to Lee about gardening. Keep it short.',
    'Write a new report. Give it a headline and a conclusion.',
    'Create a new deck on trains, start it with a cover page.',
    'Is it going to rain tomorrow?',
  ]) {
    seed(mainId, 'Unrelated personal data')
    const m = enqueue(s, { channel: mainId, text })
    const job = s.jobForMessage(m.id)!
    assert.equal(job.reference, undefined, text)
    assert.equal(job.compose.artifact, undefined, text)
  }
})

test('questions and subject words do not create unintended work', (t) => {
  const s = workspace(t),
    channel = s.need('channels', mainId)
  const mode = (text: string) => plan(s, { text, channel: mainId }, channel, undefined)
  for (const q of [
    'How do I create a spreadsheet?',
    'Please explain how to write an email.',
    'Do not create a slide deck.',
    'What is a daily brief?',
    'What makes a good email?',
    'How do I schedule a meeting?',
    'What is on my calendar tomorrow?',
  ])
    assert.equal(mode(q), 'answer', q)
  assert.equal(mode('Write a guide on composing email.'), 'artifact')
  assert.equal(makeKind('Create a report about slide decks.'), 'document')
  assert.equal(makeKind('Convert this presentation into an interactive website.'), 'page')
  assert.equal(mode('Draft an email about my proposal.'), 'action')
  assert.equal(mode('Save this document to notes.md.'), 'action')
  assert.equal(mode('Give me my daily brief.'), 'brief')
})
