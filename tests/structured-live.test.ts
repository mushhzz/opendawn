import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { application } from '../server/app.ts'
import { enqueue } from '../server/intent.ts'
import { entity } from '../server/store.ts'
import { streamModel } from '../server/providers/index.ts'
import { version } from '../server/files.ts'
import { csvRows, slideParts } from '../shared/formats.ts'
import { mainId, type ArtifactKind, type Message } from '../shared/app.ts'

test(
  'local Ollama produces usable files through the real Make queue and version store',
  {
    skip: process.env.OPENDAWN_TEST_STRUCTURED !== '1',
    timeout: 300_000,
  },
  async (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'opendawn-structured-test-'))
    const debug = process.env.OPENDAWN_TEST_STRUCTURED_DEBUG === '1'
    const instance = await application({
      dir: directory,
      worker: false,
      stream: async function* (request) {
        assert.equal(request.config.provider, 'ollama')
        if (debug) console.log('Prompt', request.messages.at(-1)?.content.slice(-900))
        for await (const part of streamModel(request)) {
          if (debug) console.log('Generated', part.slice(0, 1800))
          yield part
        }
      },
    })
    t.after(async () => {
      try {
        await instance.close()
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    })
    const { store, worker } = instance
    store.put('notes', {
      ...entity(),
      kind: 'memory',
      title: 'Project name',
      body: 'The garden project is called Banksia.',
      enabled: true,
    })

    async function make(kind: ArtifactKind, text: string, artifact?: string) {
      const reply = enqueue(store, { channel: mainId, kind, text, artifact })
      const done = new Promise<Message>((resolve) => {
        const original = store.onChange
        store.onChange = () => {
          original()
          const current = store.need('messages', reply.id)
          if (current.status === 'queued' || current.status === 'writing') return
          store.onChange = original
          resolve(current)
        }
        store.onChange()
      })
      worker.kick()
      const output = await done
      assert.equal(output.status, 'done', output.error)
      assert.ok(output.artifact)
      const file = version(store, output.artifact)
      assert.equal(store.need('artifacts', output.artifact).kind, kind)
      if (debug) console.log('Persisted', JSON.stringify(file.body.slice(0, 1600)))
      return file.body
    }

    await t.test('budget template exactly preserves known rows and leaves amounts blank', async () => {
      const body = await make(
        'sheet',
        'Create a budget tracker spreadsheet with rows for venue, catering, supplies and travel. Include columns for budget, actual and notes.',
      )
      const rows = csvRows(body)
      assert.deepEqual(rows[0].slice(1), ['Budget', 'Actual', 'Notes'])
      assert.deepEqual(
        rows.slice(1),
        ['Venue', 'Catering', 'Supplies', 'Travel'].map((name) => [name, '', '', '']),
      )
    })
    await t.test('month and sales data stay aligned', async () => {
      const body = await make(
        'data',
        'Make a CSV of my sales with Month and Revenue columns. January 1200, February 1450, March 880.',
      )
      assert.deepEqual(csvRows(body), [
        ['Month', 'Revenue'],
        ['January', '1200'],
        ['February', '1450'],
        ['March', '880'],
      ])
    })
    await t.test('an edit preserves unrelated existing rows', async () => {
      const id = store.all('artifacts').find((item) => item.kind === 'data')!.id
      const updated = await make(
        'data',
        'Change February revenue to 1500. Keep all three months and every other value unchanged.',
        id,
      )
      assert.deepEqual(csvRows(updated), [
        ['Month', 'Revenue'],
        ['January', '1200'],
        ['February', '1500'],
        ['March', '880'],
      ])
      assert.equal(store.need('artifacts', id).version, 2)
      assert.match(version(store, id, 1).body, /February,1450/)
    })
    await t.test(
      'a tracker with no source records has headings but no fictitious project assignments',
      async () => {
        const body = await make(
          'sheet',
          'Create a practical project tracker spreadsheet with columns for project, owner, next step, due date, status and notes.',
        )
        assert.deepEqual(csvRows(body), [['Project', 'Owner', 'Next step', 'Due date', 'Status', 'Notes']])
      },
    )
    for (const [text, n, topic] of [
      ['Create a 3-slide deck on our garden workshop agenda.', 3, /garden|banksia/i],
      [
        'Design a 5 slide presentation on collecting feedback from customers at an independent bakery.',
        5,
        /bakery|feedback/i,
      ],
    ] as const)
      await t.test(n + ' distinct slides, including the cover', async () => {
        const body = await make('slides', text)
        const pages = slideParts(body)
        assert.equal(pages.length, n)
        assert.match(body, topic)
        if (n === 5) assert.doesNotMatch(body, /banksia|garden|workshop|revenue/i)
        assert.equal(new Set(pages.map((p) => p.title)).size, n)
        for (const page of pages) assert.ok(page.body.trim())
      })
    await t.test('one additional slide on an existing deck preserves the topic', async () => {
      const id = store
        .all('artifacts')
        .filter((item) => item.kind === 'slides')
        .at(-1)!.id
      const original = version(store, id).body
      const updated = await make('slides', 'Add a slide on how to follow up after receiving feedback.', id)
      assert.ok(updated.startsWith(original + '\n\n---\n\n'))
      assert.deepEqual(slideParts(updated).slice(0, 5), slideParts(original))
      assert.match(slideParts(updated)[5].body, /\w.+\n- \w.+\n- \w/)
      assert.equal(slideParts(updated).length, 6)
      assert.match(updated, /feedback|bakery/i)
      assert.match(updated, /follow.up/i)
    })
  },
)
