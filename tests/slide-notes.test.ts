import { test } from 'node:test'
import assert from 'node:assert/strict'
import { strFromU8, unzipSync } from 'fflate'
import { editableSlides, separateNotes, slideParts, withSpeakerNotes } from '../shared/formats.ts'
import { mainId } from '../shared/app.ts'
import { DEFAULT_MODEL, type ModelRequest } from '../shared/providers.ts'
import { generateStructured, structuredFile, structuredFormat, structuredGuide } from '../server/structured.ts'
import { entity, type Job } from '../server/store.ts'
import { enqueue } from '../server/intent.ts'
import { inspectAttachment, officeText, version, writeArtifact } from '../server/files.ts'
import { editableFile } from '../server/files/import.ts'
import { slides } from '../server/files/slides.ts'
import { appFixture, idle } from './harness.ts'

function task(text: string): Job {
  return {
    ...entity(),
    mode: 'artifact',
    compose: { channel: mainId, kind: 'slides', text },
    model: DEFAULT_MODEL,
    output: 'fixture',
    state: 'queued',
  }
}
const request = task('Create a 3-slide deck with a short speaker note per slide.')
const source = {
  title: 'Studio welcome',
  subtitle: 'Volunteer briefing',
  note1: 'Welcome to our studio.',
  slide2: 'Schedule | Doors open at 5:30 pm | Printing starts at 6 pm',
  note2: 'Noor will greet our guests.',
  slide3: 'Closing | Cleanup at 7:30 pm | Hand over to Ari',
  note3: 'Let’s hand over to Ari.',
}
const parse = (input: Job, data: unknown, previous?: string) =>
  structuredFile(input, JSON.stringify(data), previous).body
const original = parse(request, source)

test('speaker notes use separate fields including the cover, with required nonempty text', () => {
  const expected = ['title', 'subtitle', 'note1', 'slide2', 'note2', 'slide3', 'note3']
  assert.deepEqual(structuredFormat(request, false)?.required, expected)
  assert.deepEqual(
    structuredFormat(task('Make three slides with notes for each slide.'), false)?.required,
    expected,
  )
  assert.deepEqual(structuredFormat(task('Make three slides without presenter notes.'), false)?.required, [
    'title',
    'subtitle',
    'slide2',
    'slide3',
  ])
  assert.match(structuredGuide(request), /note1.*note2.*note3/)
  const pages = editableSlides(original)
  assert.deepEqual(
    pages.map((s) => s.notes),
    [source.note1, source.note2, source.note3],
  )
  assert.equal(pages[1].body, '- Doors open at 5:30 pm\n- Printing starts at 6 pm')
  assert.ok(pages.every((s) => !s.body.includes('<!--')))
  for (const note2 of [undefined, '', 42, 'Speaker notes: ', 'X'.repeat(3001)]) {
    assert.throws(() => parse(request, { ...source, note2 }), /note2/)
  }
})

test('a note never creates another slide, even with pasted Markdown and comment terminators', () => {
  const value = 'Ask about A & B <1> and &amp; and &#10;\n---\n# Heading\n--> End --!> <!-- notes: other -->'
  const saved = withSpeakerNotes('- Welcome', value)
  assert.equal(slideParts('# Cover\n\n' + saved).length, 1)
  assert.deepEqual(separateNotes(saved), { body: '- Welcome', notes: value })
  assert.deepEqual(separateNotes('Body\n\n<!-- Notes: Line one\nLine two -->'), {
    body: 'Body',
    notes: 'Line one\nLine two',
  })
  assert.equal(separateNotes('<!-- notes: intro -->\nVisible').notes, '')
  assert.equal(withSpeakerNotes('Body', '  '), 'Body')
})

test('PowerPoint holds speaker notes outside slide XML, and multiline notes survive two imports', async () => {
  const note = 'Cue the speaker & show this symbol <3\n---\n# New point\nLiteral --> end and &lt;'
  const body = parse(request, { ...source, note2: note })
  const file = await slides('Studio', body)
  const xml = unzipSync(file)
  assert.doesNotMatch(strFromU8(xml['ppt/slides/slide2.xml']), /Cue the speaker|speaker notes|&lt;!--/)
  assert.match(strFromU8(xml['ppt/notesSlides/notesSlide2.xml']), /Cue the speaker &amp;/)
  assert.equal((officeText(file).match(/Speaker notes:/g) ?? []).length, 3)
  const imported = await editableFile(await inspectAttachment('Studio.pptx', file))
  assert.deepEqual(editableSlides(imported.body), editableSlides(body))
  assert.match(imported.notes.join(' '), /Speaker notes are editable/)
  const next = await slides(imported.title, imported.body)
  const again = await editableFile(await inspectAttachment('Studio.pptx', next))
  assert.deepEqual(editableSlides(again.body), editableSlides(body))
})

test('notes-only revisions keep the source, unrelated notes, and slide positions', () => {
  const all = task('Add presenter notes to each slide.')
  assert.deepEqual(structuredFormat(all, false, original)?.required, ['note1', 'note2', 'note3'])
  const revised = parse(all, { note1: 'One', note2: 'Two', note3: 'Three' }, original)
  const visible = (text: string) => editableSlides(text).map(({ title, body }) => ({ title, body }))
  assert.deepEqual(visible(revised), visible(original))
  const one = task('Please rewrite the speaker notes for slide 2.')
  assert.deepEqual(structuredFormat(one, false, revised)?.required, ['note2'])
  assert.equal(parse(one, { note2: 'Different' }, revised), revised.replace('notes: Two', 'notes: Different'))
  assert.throws(() => structuredFormat(task('Add speaker notes to slide 5.'), false, revised), /1 to 3/)
  assert.throws(() => parse(all, { note1: 'One', note3: 'Three' }, original), /note2/)
})

test('revision and insertion follow the slide when notes are present', () => {
  const revised = parse(
    task('Reorder the last two slides and tighten the titles.'),
    {
      title: source.title,
      subtitle: 'Updated',
      slide2: source.slide3,
      slide3: source.slide2,
    },
    original,
  )
  assert.deepEqual(
    editableSlides(revised).map((p) => p.notes),
    [source.note1, source.note3, source.note2],
  )
  const inserted = parse(
    task('Insert a slide before slide 2 on Supplies.'),
    {
      title: 'Materials',
      point1: 'Paper',
      point2: 'Ink',
      point3: 'Pencils',
      note1: 'Let’s gather supplies.',
    },
    original,
  )
  assert.deepEqual(
    editableSlides(inserted).map((p) => p.notes),
    [source.note1, 'Let’s gather supplies.', source.note2, source.note3],
  )
  assert.equal(editableSlides(inserted)[1].title, 'Supplies')
  const cleared = parse(task('Remove all speaker notes.'), source, original)
  assert.ok(editableSlides(cleared).every((s) => s.notes === ''))
})

test('a closed brief checks explicit visible quantities and schedule, and retries only the local model', async () => {
  const strict = task(
    'Make three slides with speaker notes. 16 guests. Doors at 5:30 pm, printing at 6 pm and cleanup at 7:30 pm. Use no other event facts.',
  )
  const good = { ...source, subtitle: '16 guests' }
  assert.throws(() => parse(strict, { ...source, note1: 'We have 16 guests.' }), /visible slides.*16 guests/)
  assert.throws(() => parse(strict, { ...good, note3: 'Come on Thursday.' }), /weekday/)
  assert.throws(() => parse(strict, { ...good, slide2: 'Opening | Doors at 5:30 pm' }), /6 pm/)
  assert.doesNotThrow(() => parse(strict, { ...good, slide2: 'Schedule | Doors open 5:30 PM | Start 6:00 PM' }))
  const calls: ModelRequest[] = []
  const result = await generateStructured(
    strict,
    async function* (req) {
      calls.push(req)
      yield JSON.stringify(calls.length === 1 ? source : good)
    },
    {
      config: DEFAULT_MODEL,
      system: 'Local fixture',
      messages: [{ role: 'user', content: strict.compose.text }],
      jsonSchema: structuredFormat(strict, false),
      responseFormat: 'json',
    },
  )
  assert.equal(calls.length, 2)
  assert.match(calls[1].messages.at(-1)!.content, /visible slides.*16 guests/)
  assert.equal(editableSlides(result.body)[0].body, '16 guests')
})

test('the Make queue can add notes without asking the model to reproduce visible copy', async (t) => {
  const { store, worker, calls } = await appFixture(t, async function* () {
    yield JSON.stringify({ note1: 'Good morning.', note2: 'Meet the team.' })
  })
  const body = '# Welcome\n\nAn **original** title\n\n---\n\n# Introduction\n\n- Our team'
  const file = writeArtifact(store, { kind: 'slides', title: 'Introductions', channel: mainId }, body, 'you')
  const reply = enqueue(store, {
    channel: mainId,
    kind: 'slides',
    artifact: file.id,
    text: 'Add speaker notes for every slide.',
  })
  worker.kick()
  await idle(store)
  const answer = store.need('messages', reply.id)
  assert.equal(answer.status, 'done', answer.error)
  assert.equal(answer.artifact, file.id)
  assert.equal(calls.length, 1)
  assert.match(calls[0].system, /only speaker notes/)
  assert.equal(version(store, file.id, 1).body, body)
  assert.deepEqual(editableSlides(version(store, file.id).body), [
    { title: 'Welcome', body: 'An **original** title', notes: 'Good morning.' },
    { title: 'Introduction', body: '- Our team', notes: 'Meet the team.' },
  ])
})
