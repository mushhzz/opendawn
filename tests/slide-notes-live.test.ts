import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mainId } from '../shared/app.ts'
import { DEFAULT_MODEL } from '../shared/providers.ts'
import { editableSlides } from '../shared/formats.ts'
import { enqueue } from '../server/intent.ts'
import { streamModel } from '../server/providers/index.ts'
import { inspectAttachment, version } from '../server/files.ts'
import { editableFile } from '../server/files/import.ts'
import { slides } from '../server/files/slides.ts'
import { appFixture, idle } from './harness.ts'

test(
  'local Qwen creates a speaker-ready briefing and revises a single note through Make',
  {
    skip: process.env.OPENDAWN_TEST_SLIDE_NOTES !== '1',
    timeout: 150_000,
  },
  async (t) => {
    const { store, worker } = await appFixture(t, async function* (request) {
      assert.equal(request.config.provider, 'ollama')
      assert.equal(request.config.model, DEFAULT_MODEL.model)
      const debug = process.env.OPENDAWN_TEST_STRUCTURED_DEBUG === '1'
      if (debug) console.log('Briefing prompt', request.messages.at(-1)?.content.slice(-1800))
      let generated = ''
      for await (const chunk of streamModel({
        ...request,
        signal: AbortSignal.any([t.signal, ...(request.signal ? [request.signal] : [])]),
      })) {
        if (debug) generated += chunk
        yield chunk
      }
      if (debug) console.log('Generated briefing', generated.slice(0, 4000))
    })
    store.meta('preferences', { ...store.settings, model: DEFAULT_MODEL, notifications: false, sounds: false })
    const make = async (text: string, artifact?: string) => {
      const reply = enqueue(store, { channel: mainId, kind: 'slides', text, artifact })
      worker.kick()
      await idle(store, 70_000)
      const output = store.need('messages', reply.id)
      assert.equal(output.status, 'done', output.error)
      assert.ok(output.artifact)
      return { id: output.artifact, body: version(store, output.artifact).body }
    }
    const original = await make(
      'Create a speaker-ready 4-slide presentation, including the cover, for the River Room print night volunteer briefing. Make the slides concise and include one short speaker note per slide. Doors open at 5:30 pm, printing starts at 6 pm, cleanup at 7:30 pm. There are 16 guests at four tables. Noor welcomes guests and Ari runs the ink demonstration. Close with the cleanup handoff to Ari. Use no other event facts.',
    )
    const pages = editableSlides(original.body)
    assert.equal(pages.length, 4)
    assert.ok(pages.every((page) => page.notes.trim()))
    const visible = pages.map((page) => page.title + ' ' + page.body).join('\n')
    for (const fact of [/16 guests/i, /5:30\s*pm/i, /\b6(?::00)?\s*pm/i, /7:30\s*pm/i, /Noor/i, /Ari/i])
      assert.match(visible, fact)
    // The right numbers on the cover cannot rescue crossed assignments.
    for (const phrase of [
      /16 guests at (?:four|4) tables/i,
      /doors open at 5:30\s*pm/i,
      /printing starts at 6(?::00)?\s*pm/i,
      /cleanup at 7:30\s*pm/i,
      /Noor welcomes guests/i,
      /Ari runs the ink demonstration/i,
    ])
      assert.match(visible, phrase)
    assert.match(pages.at(-1)!.body, /cleanup handoff to Ari/i)
    const copy = await editableFile(
      await inspectAttachment('Briefing.pptx', await slides('Briefing', original.body)),
    )
    assert.deepEqual(
      editableSlides(copy.body).map((page) => page.notes),
      pages.map((page) => page.notes),
    )
    const revision = await make('Rewrite the speaker note for slide 2. Keep it short.', original.id)
    assert.equal(revision.id, original.id)
    const updated = editableSlides(revision.body)
    assert.ok(updated[1].notes)
    assert.match(updated[1].notes, /doors|print(?:ing)?|cleanup/i)
    assert.doesNotMatch(updated[1].notes, /guests (?:at|seated)|tables/i)
    assert.match(
      updated[1].notes,
      /Doors open at 5:30\s*pm.*Printing starts at 6(?::00)?\s*pm.*Cleanup at 7:30\s*pm/is,
    )
    assert.deepEqual(
      updated.map((page, i) => ({ ...page, notes: i === 1 ? pages[i].notes : page.notes })),
      pages,
    )
  },
)
