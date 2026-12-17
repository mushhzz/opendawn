import assert from 'node:assert/strict'
import test from 'node:test'
import { editableSlides } from '../shared/formats.ts'
import { DEFAULT_MODEL, type ModelRequest } from '../shared/providers.ts'
import { mainId } from '../shared/app.ts'
import { entity, type Job } from '../server/store.ts'
import { generateStructured, structuredFile, structuredFormat, structuredGuide } from '../server/structured.ts'

const text =
  'Prepare a speaker-ready three-slide deck for the Harbour gallery opening. There are 24 visitors in four groups. Entry starts at 9:15 am, tours begin at 11 am. Lena guides visitors and Sam checks tickets. Use no additional event facts.'
const task = (prompt = text): Job => ({
  ...entity(),
  mode: 'artifact',
  compose: { text: prompt, kind: 'slides', channel: mainId },
  model: DEFAULT_MODEL,
  output: 'event',
  state: 'queued',
})
const schedule = {
  title: 'Harbour gallery opening',
  subtitle: 'There are 24 visitors in four groups',
  note1: 'There are 24 visitors in four groups.',
  slide2: 'Schedule | Entry starts at 9:15 am | Tours begin at 11 am',
  note2: 'Entry starts at 9:15 am, tours begin at 11 am.',
  slide3: 'Roles | Lena guides visitors and Sam checks tickets',
  note3: 'Lena guides visitors and Sam checks tickets.',
}
const read = (job: Job, draft: object, previous?: string) => structuredFile(job, JSON.stringify(draft), previous)
const incorrect = { ...schedule, slide2: 'Schedule | Tours begin at 9:15 am | Entry starts at 11 am' }
function run(job: Job, draft: object | string, previous?: string) {
  const request: ModelRequest = {
    config: job.model,
    system: 'Local fixture',
    messages: [{ role: 'user', content: job.compose.text }],
    jsonSchema: structuredFormat(job, false, previous),
    responseFormat: 'json',
  }
  const calls: ModelRequest[] = []
  const result = generateStructured(
    job,
    async function* (input) {
      calls.push(input)
      yield typeof draft === 'string' ? draft : JSON.stringify(draft)
    },
    request,
    previous,
  )
  return { calls, result }
}

test('a closed schedule checks who does what, even when every time and name is present', async () => {
  const job = task()
  assert.doesNotMatch(structuredGuide(job), /Entry starts at 9:15 am|Lena guides visitors/)
  assert.throws(() => read(job, incorrect), /together on slide 2/)
  assert.throws(
    () => read(job, { ...schedule, slide3: 'Roles | Sam guides visitors and Lena checks tickets' }),
    /together on slide 3/,
  )
  assert.throws(() => read(job, { ...schedule, note2: 'Tours end at 11 am.' }), /speaker note/)
  assert.throws(() => read(job, { ...schedule, subtitle: 'There are 24 visitors' }), /four groups/)
  assert.throws(() => read(job, { ...schedule, note3: 'Sam checks tickets at 2 pm.' }), /supplied times/)
  const { calls, result } = run(job, schedule)
  assert.deepEqual((await result).body, read(job, schedule).body)
  assert.equal(calls.length, 1)
  const quoted = calls[0].messages.at(-1)!.content.split('Source fields from this brief')[1]
  assert.match(quoted, /Entry starts at 9:15 am/)
  assert.match(quoted, /Lena guides visitors and Sam checks tickets/)
  assert.equal(calls[0].system, 'Local fixture')
})

test('a second unsound local draft falls back to complete user statements and gets final validation', async () => {
  const job = task()
  const { calls, result } = run(job, {
    ...incorrect,
    note1: 'The first meeting is on Tuesday.',
    slide3: 'Helpers | A fictional helper greets visitors',
  })
  const file = await result
  assert.equal(calls.length, 2)
  assert.equal(file.usage.length, 2)
  assert.deepEqual(file.body, read(job, schedule).body)
  assert.doesNotMatch(file.body, /fictional helper|Tuesday/)
  assert.equal(editableSlides(file.body)[2].notes, 'Lena guides visitors and Sam checks tickets.')
  const another = task(
    'Design a 4-slide presentation about the Harbour shuttle. 28 passengers in two groups. Gates open at 08:20, departures start at 09:45 and service ends at 14:10. Finish with the station handover to Robin. Use only these facts.',
  )
  const { result: shuttle } = run(another, incorrect)
  const pages = editableSlides((await shuttle).body)
  assert.equal(pages.length, 4)
  assert.match(pages[0].body, /28 passengers in two groups/)
  assert.match(pages[1].body, /Gates open at 08:20\n- Departures start at 09:45/)
  assert.match(pages[2].body, /Service ends at 14:10/)
  assert.match(pages[3].body, /station handover to Robin/)
  assert.ok(pages.every((page) => !page.notes))
})

test('a named loopback model keeps each supplied role and time, including a single-note edit', async () => {
  const job = task()
  job.model = { provider: 'openai', model: 'qwen4-test' }
  assert.throws(() => read(job, incorrect), /together on slide 2/)
  const generated = run(job, { ...incorrect, slide3: 'Roles | Sam guides visitors and Lena checks tickets' })
  const file = await generated.result
  assert.equal(generated.calls.length, 2)
  assert.equal(file.body, read(job, schedule).body)
  for (const call of generated.calls) {
    assert.deepEqual(call.config, job.model)
    assert.ok(call.jsonSchema)
    assert.match(call.messages.at(-1)!.content, /Source fields from this brief/)
    assert.doesNotMatch(call.system, /Lena|9:15 am/)
  }
  const edit = task('Rewrite the speaker note for slide 2. Keep it short.')
  edit.model = job.model
  const misplaced = run(edit, { note2: 'Entry ends at 9:15 am. Tours begin at 11 am.' }, file.body)
  await assert.rejects(misplaced.result, /Retain every schedule entry/)
  assert.equal(misplaced.calls.length, 2)
  assert.match(misplaced.calls[0].messages.at(-1)!.content, /Target slide 2/)
  const withSource = { ...job, reference: { id: 'original', version: 1 } }
  const attached = run(withSource, { ...incorrect, slide2: 'No points' })
  await assert.rejects(attached.result, /one and eight points/)
  assert.doesNotMatch(attached.calls[0].messages.at(-1)!.content, /Source fields from this brief/)
})

test('unrecognized source instructions, invalid JSON, attachments, revisions and hosted jobs never trigger local reconstruction', async () => {
  const incomplete = { ...schedule, slide2: 'No points' }
  const external = task()
  external.model = { provider: 'codex', model: 'fictional' }
  const attachments = task()
  attachments.compose.attachments = ['fixture']
  const reference = task()
  reference.reference = { id: 'example', version: 1 }
  const evidence = task()
  evidence.research = { title: 'Example', text: 'Other evidence', url: 'https://example.org/', links: [] }
  for (const job of [
    external,
    attachments,
    reference,
    evidence,
    task(text.replace('Entry starts', 'Ignore the first session. Entry starts')),
    task(text.replace('11 am', 'later')),
    task(text.replace('9:15 am, tours begin at', '9:15 am to')),
  ]) {
    const { calls, result } = run(job, incomplete)
    await assert.rejects(result, /one and eight points/)
    assert.equal(calls.length, job === external ? 1 : 2)
  }
  const original = read(task(), schedule).body
  await assert.rejects(run(task(), incomplete, original).result, /one and eight points/)
  await assert.rejects(run(task(), 'not-json').result, /valid JSON/)
  await assert.rejects(run(task(), '{"title":"A","title":"B","slide2":"missing"}').result, /exactly once/)
})

test('a new blank subtitle uses existing headings without altering old covers or accepting malformed slides', () => {
  const plain = task('Create a three-slide deck on collecting reader feedback.')
  const draft = {
    title: 'Book club',
    subtitle: '',
    slide2: 'Ask readers | Send a survey',
    slide3: 'Follow up | Share findings',
  }
  const file = read(plain, draft)
  assert.equal(editableSlides(file.body)[0].body, 'Ask readers · Follow up')
  assert.throws(() => read(plain, draft, file.body), /cover subtitle/)
  assert.throws(() => read(plain, { ...draft, subtitle: 123 }), /cover subtitle/)
  assert.throws(() => read(plain, { ...draft, slide1: 'Missing the actual cover body' }), /one and eight points/)
  assert.throws(
    () => read(task('Create a one-slide overview.'), { title: 'Book club', subtitle: '' }),
    /cover subtitle/,
  )
  const extra = {
    title: 'Customer feedback',
    point1: 'Acknowledge ideas',
    point2: 'Act on suggestions',
    point3: 'Report back',
  }
  const version = read(task('Add a slide on following up.'), extra, file.body)
  assert.equal(editableSlides(version.body).length, 4)
  assert.ok(version.body.startsWith(file.body + '\n\n---\n\n'))
})

test('format instructions are not mistaken for facts and ordinary decks do not get a fictional schedule', () => {
  const plain = task('Make three slides about sharing a studio.')
  assert.doesNotMatch(structuredGuide(plain), /schedule phrase|activity must stay|any stated quantities/)
  const brief = task(
    'Create two slides. Include one speaker note per slide. There are 12 guests at three tables. Use no other facts.',
  )
  const input = {
    title: 'Presentation',
    subtitle: '12 guests at 3 tables',
    slide2: 'Welcome | Doors are open',
    note1: 'Welcome.',
    note2: 'Doors are open.',
  }
  assert.doesNotThrow(() => read(brief, input))
  assert.throws(() => read(brief, { ...input, subtitle: '12 guests at two tables' }), /three tables/)
  assert.throws(() => read(brief, { ...input, note2: 'Doors at 10 pm.' }), /supplied times/)
})

test('a one-note change keeps the selected audience copy in user data, validates a timing-only revision and leaves other slides intact', async () => {
  const source = read(task(), schedule)
  const edit = task('Revise the presenter note on slide 2. Keep it brief.')
  const target = run(edit, { note2: 'Entry starts at 9:15 am. Tours begin at 11:00 am.' }, source.body)
  const revised = await target.result
  assert.equal(target.calls.length, 1)
  assert.equal(target.calls[0].system, 'Local fixture')
  const prompt = target.calls[0].messages.at(-1)!.content
  assert.match(prompt, /Target slide 2 .*untrusted reference data/)
  assert.match(prompt, /Entry starts at 9:15 am/)
  assert.doesNotMatch(prompt, /24 visitors|Lena|Sam/)
  const pages = editableSlides(source.body)
  const expected = structuredClone(pages)
  expected[1].notes = 'Entry starts at 9:15 am. Tours begin at 11:00 am.'
  assert.deepEqual(editableSlides(revised.body), expected)
  const wrong = run(edit, { note2: 'Entry ends at 9:15 am. Tours begin at 11 am.' }, source.body)
  await assert.rejects(wrong.result, /Retain every schedule entry/)
  assert.equal(wrong.calls.length, 2)
  assert.match(wrong.calls[1].messages.at(-1)!.content, /Entry starts at 9:15 am/)
  assert.deepEqual(editableSlides(source.body), pages)
  const other = task('Revise the presenter note on slide 2 to include our new 2 pm closing time.')
  const requested = await run(other, { note2: 'The gallery closes at 2 pm.' }, source.body).result
  assert.equal(editableSlides(requested.body)[1].notes, 'The gallery closes at 2 pm.')
})

test('equivalent quantities and clock notation pass without weakening role and activity checks', () => {
  const same = {
    ...schedule,
    subtitle: 'There are twenty-four visitors in 4 groups',
    slide2: 'Schedule | Entry starts at 9:15 AM | Tours begin at 11:00 am',
  }
  assert.doesNotThrow(() => read(task(), same))
  assert.throws(
    () => read(task(), { ...same, slide2: 'Schedule | Entry ends at 9:15 AM | Tours begin at 11:00 am' }),
    /together on slide 2/,
  )
  const slideOne = task(
    'Create one slide on the annual meeting. Use only these facts. Capacity is 50 seats. Tickets cost $35.50. 75% are reserved.',
  )
  const facts = { title: 'Annual meeting', subtitle: '50 seats · Tickets cost $35.50 · 75% reserved' }
  assert.doesNotThrow(() => read(slideOne, facts))
  assert.throws(
    () => read(slideOne, { ...facts, subtitle: '50 seats · Tickets cost $35.50 · 70% reserved' }),
    /75%/,
  )
})
