import test from 'node:test'
import assert from 'node:assert/strict'
import { parsePast } from '../src/past/parse.ts'
import { getPast, importPast, matchPast, pastCount, removePast, searchPast } from '../server/past.ts'
import { mainId } from '../shared/app.ts'
import { enqueue } from '../server/intent.ts'
import { assemble } from '../server/context.ts'
import { workspace, job, addChannel } from './harness.ts'

const sample = [
  {
    uuid: 'abc',
    name: 'Orchard plans',
    updated_at: '2026-10-12T11:01:00Z',
    chat_messages: [
      { sender: 'human', text: 'Please summarize the orchard plan.' },
      {
        sender: 'assistant',
        text: 'Raw internal output',
        content: [
          { type: 'thinking', thinking: 'Private chain' },
          { type: 'text', text: 'Use apricots and plums for the orchard.' },
          { type: 'tool_result', text: 'Omitted result' },
        ],
      },
      { sender: 'system', text: 'System-only message' },
    ],
  },
]
const chatgpt = {
  title: 'Baking guide',
  update_time: 1700000000,
  current_node: 'final',
  mapping: {
    initial: {
      parent: null,
      message: { author: { role: 'system' }, content: { content_type: 'text', parts: ['System secret'] } },
    },
    ask: {
      parent: 'initial',
      message: {
        author: { role: 'user' },
        content: { content_type: 'multimodal_text', parts: ['Bake sourdough', { url: 'example' }] },
      },
    },
    other: {
      parent: 'ask',
      message: { author: { role: 'assistant' }, content: { content_type: 'text', parts: ['Unused branch'] } },
    },
    final: {
      parent: 'ask',
      message: { author: { role: 'assistant' }, content: { content_type: 'text', parts: ['Proof the dough.'] } },
    },
  },
}

test('imports only visible active-branch messages, without hidden reasoning, metadata or tool results', () => {
  const data = parsePast([...sample, chatgpt, { unknown: 1 }])
  assert.equal(data.skipped, 1)
  assert.equal(data.conversations.length, 2)
  assert.deepEqual(data.conversations[0].messages, [
    { role: 'user', text: 'Please summarize the orchard plan.' },
    { role: 'assistant', text: 'Use apricots and plums for the orchard.' },
  ])
  assert.deepEqual(data.conversations[1].messages, [
    { role: 'user', text: 'Bake sourdough' },
    { role: 'assistant', text: 'Proof the dough.' },
  ])
  assert.equal(data.conversations[1].at, 1700000000000)
  assert.throws(() => parsePast({ mapping: { x: { parent: 'x' } }, current_node: 'x' }), /No supported chats/)
  assert.throws(
    () => parsePast([{ chat_messages: [{ sender: 'assistant', content: [{ type: 'thinking', text: 'a' }] }] }]),
    /No supported chats/,
  )
  const local = parsePast({
    channels: [
      { id: '1', title: 'Home', kind: 'main' },
      { id: '2', title: 'Secrets', kind: 'session' },
    ],
    messages: [
      { channel: '1', text: 'Displayed', role: 'user', status: 'done' },
      { channel: '1', text: 'Hidden', internal: true, role: 'assistant', status: 'done' },
      { channel: '2', text: 'Private', role: 'assistant', status: 'done' },
    ],
  })
  assert.deepEqual(local.conversations[0].messages, [{ role: 'user', text: 'Displayed' }])
  assert.equal(local.conversations.length, 1)
})

test('index supports prefix search and duplicate-safe batch ingestion, deletion and reset', (t) => {
  const s = workspace(t),
    records = parsePast([...sample, chatgpt]).conversations
  assert.deepEqual(importPast(s, records), { added: 2, duplicates: 0, count: 2 })
  assert.deepEqual(importPast(s, records), { added: 0, duplicates: 2, count: 2 })
  assert.equal(pastCount(s), 2)
  const row = searchPast(s, 'orch plu')[0]
  assert.equal(row.title, 'Orchard plans')
  assert.match(row.excerpt, /plums/)
  assert.equal(searchPast(s, '!*:"').length, 0)
  assert.equal(searchPast(s, '__ no_hit " OR *').length, 0)
  assert.equal(getPast(s, row.id).messages[1].text, 'Use apricots and plums for the orchard.')
  assert.throws(() => importPast(s, [{ ...records[1], messages: [{ role: 'tool', text: 'Hi' }] }]))
  removePast(s, row.id)
  assert.equal(pastCount(s), 1)
  assert.equal(searchPast(s, 'apricots').length, 0)
  assert.throws(() => getPast(s, row.id), /no longer available/)
  s.reset()
  assert.equal(pastCount(s), 0)
  assert.equal(searchPast(s, 'baking').length, 0)
})

test('automatic lookup is off by default, opt-in for local replies only, with explicit continuation and provenance', (t) => {
  const s = workspace(t)
  const records = parsePast([...sample, chatgpt]).conversations
  importPast(s, records)
  const local = job(s, 'What was the orchard plan?')
  assert.deepEqual(matchPast(s, local), [])
  s.meta('preferences', { ...s.settings, referencePast: true })
  const [hit] = matchPast(s, local)
  assert.match(hit.excerpt, /apricots/)
  assert.equal(hit.origin, 'Claude')
  const request = assemble(s, local, { items: [], errors: [], truncated: false })
  assert.equal(request.past[0]?.id, hit.id)
  assert.doesNotMatch(JSON.stringify(request), /baking|dough|unused branch/i)
  const coding = addChannel(s, 'session')
  assert.deepEqual(matchPast(s, { ...local, model: { provider: 'codex', model: '' } }), [])
  assert.deepEqual(matchPast(s, { ...local, mode: 'brief' }), [])
  assert.deepEqual(matchPast(s, { ...local, routine: 'brief' }), [])
  assert.deepEqual(matchPast(s, { ...local, compose: { ...local.compose, channel: coding.id } }), [])
  assert.deepEqual(
    matchPast(s, { ...local, compose: { ...local.compose, text: 'Do not look up my orchard plan.' } }),
    [],
  )
  s.meta('preferences', { ...s.settings, history: false })
  assert.deepEqual(matchPast(s, local), [])
  const msg = enqueue(s, { text: 'Continue from here.', past: hit.id, channel: mainId })
  const explicit = s.jobForMessage(msg.id)!
  assert.match(matchPast(s, explicit)[0].excerpt, /apricots/)
  assert.throws(() => removePast(s, hit.id), /Stop the reply/)
  assert.throws(
    () => enqueue(s, { text: 'Continue from here.', past: hit.id, channel: coding.id }),
    /regular chat/,
  )
})
