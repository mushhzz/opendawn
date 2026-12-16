import assert from 'node:assert/strict'
import test from 'node:test'
import { mainId } from '../shared/app.ts'
import { DEFAULT_MODEL } from '../shared/providers.ts'
import { suggestedBody, suggestMail } from '../server/mail-suggestions.ts'
import { prepare } from '../server/reviews.ts'
import { entity } from '../server/store.ts'
import { streamModel } from '../server/providers/index.ts'
import { appFixture } from './harness.ts'

const body =
  'Hello Jo,\n\nI just wanted to check whether you are still able to meet on Thursday at 2 pm to review the $45 order. Please let me know if the time still works for you.\n\nThanks,\nPat'
const short = 'Hello Jo,\n\nCan we still review the $45 order on Thursday at 2 pm?\n\nThanks,\nPat'
const mail = {
  type: 'draft_email' as const,
  to: ['jo@example.org'],
  cc: ['max@example.org'],
  subject: 'Unshared subject',
  body,
}
const content = JSON.stringify({ body: short })
const signal = new AbortController().signal

test('suggestions reject header injection, changed amounts or dates, new addresses, missing links and longer edits', () => {
  assert.equal(suggestedBody(content, body, 'shorten'), short)
  assert.equal(
    suggestedBody(
      JSON.stringify({ body: 'Can we meet Thursday at 2pm about the $45 order?\n\nCheers' }),
      body,
      'personalize',
      'Open with Hi. Sign off with Cheers.',
    ),
    'Hi Jo,\n\nCan we meet Thursday at 2pm about the $45 order?\n\nCheers,\nPat',
  )
  const previous = body + ' https://example.org/Case?code=45.'
  assert.equal(
    suggestedBody(JSON.stringify({ body: short + ' https://example.org/Case?code=45.' }), previous, 'shorten'),
    short + ' https://example.org/Case?code=45.',
  )
  assert.throws(() => suggestedBody(content, previous, 'shorten'), /link/)
  for (const next of [
    body,
    body + ' again',
    short + ' invalid@example.org',
    short.replace('$45', '$49'),
    short.replace('Thursday', 'Friday'),
    short.replace('2 pm', '2 am'),
    'Cc: one more\n' + short,
    short + '\u202e',
    short.replace('2 pm', ''),
  ])
    assert.throws(() => suggestedBody(JSON.stringify({ body: next }), body, 'shorten'))
  assert.throws(() => suggestedBody(JSON.stringify({ body: short, subject: 'Changed' }), body, 'personalize'))
})

test('suggestions retain repeated numbers and the order of monetary amounts', () => {
  const draft =
    'Hello Jo,\n\nI wanted to check the $40 order, the $90 refund and the second $40 order.\n\nThanks,\nPat'
  for (const body of [
    'Check the $40 order and $90 refund.',
    'Check the $90 order, $40 refund and second $40 order.',
  ]) {
    assert.throws(() => suggestedBody(JSON.stringify({ body }), draft, 'shorten'), /number/)
  }
  assert.match(
    suggestedBody(
      JSON.stringify({ body: 'just checking the $40 order, $90 refund and second $40 order.' }),
      draft,
      'shorten',
    ),
    /Jo,\n\nJust checking/,
  )
})

test('preview reads only the selected draft body and style, leaves the same pending approval and makes no external action', async (t) => {
  const {
    store: s,
    worker: w,
    calls,
  } = await appFixture(t, async function* () {
    yield content
  })
  s.addMessage({ role: 'user', channel: mainId, text: 'Unshared chat' })
  s.put('notes', { ...entity(), kind: 'rule', title: 'Private', body: 'Unshared note', enabled: true })
  const a = prepare(s, w.kit, mainId, undefined, mail)
  const op = { updatedAt: a.updatedAt, mode: 'personalize', style: 'A warmer greeting.', model: s.settings.model }
  assert.deepEqual(await suggestMail(w, a.id, op, signal), { body: short })
  assert.deepEqual(s.need('approvals', a.id), JSON.parse(JSON.stringify(a)))
  assert.equal(calls.length, 1)
  const input = JSON.stringify(calls[0])
  assert.match(input, /A warmer greeting/)
  assert.doesNotMatch(input, /Unshared|@example.org/)
  assert.equal(s.all('jobs').length, 0)
  assert.equal(w.active.size, 0)
  await assert.rejects(suggestMail(w, a.id, { ...op, style: '' }, signal))
  await assert.rejects(suggestMail(w, a.id, { ...op, mode: 'shorten' }, signal))
  await assert.rejects(suggestMail(w, a.id, { ...op, action: { to: ['other@example.org'] } }, signal))
  const model = { provider: 'codex' as const, model: 'default' }
  s.meta('preferences', { model })
  await assert.rejects(suggestMail(w, a.id, op, signal), /model changed/)
  await assert.rejects(suggestMail(w, a.id, { ...op, model }, signal), /Confirm the online model/)
  assert.equal(calls.length, 1)
  await suggestMail(w, a.id, { ...op, model, share: true }, signal)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].config.provider, 'codex')
  assert.equal(s.need('approvals', a.id).state, 'pending')
})

test('a changed approval, second click and cancelled model cannot win a race with a preview', async (t) => {
  const hold = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const { store: s, worker: w } = await appFixture(t, async function* () {
    started.resolve()
    await hold.promise
    yield content
  })
  const a = prepare(s, w.kit, mainId, undefined, mail)
  const op = { updatedAt: a.updatedAt, mode: 'shorten', model: s.settings.model }
  const run = suggestMail(w, a.id, op, signal)
  await started.promise
  await assert.rejects(suggestMail(w, a.id, op, signal), /busy/)
  const edited = prepare(s, w.kit, mainId, undefined, { ...mail, body: 'New owner edit' }, a)
  hold.resolve()
  await assert.rejects(run, /Reopen/)
  assert.deepEqual(s.need('approvals', a.id), JSON.parse(JSON.stringify(edited)))
  assert.equal(w.active.size, 0)
  await assert.rejects(suggestMail(w, a.id, { ...op, updatedAt: edited.updatedAt }, AbortSignal.abort()))
  assert.equal(w.active.size, 0)
  s.patch('approvals', a.id, { state: 'approved' })
  await assert.rejects(suggestMail(w, a.id, op, signal))
})

test(
  'installed Ollama can shorten and personalize a pending message while retaining its concrete details',
  {
    skip: process.env.OPENDAWN_TEST_MAIL !== '1',
    timeout: 140000,
  },
  async (t) => {
    const { store: s, worker: w } = await appFixture(t, streamModel)
    s.meta('preferences', { model: DEFAULT_MODEL })
    const a = prepare(s, w.kit, mainId, undefined, mail)
    for (const mode of ['shorten', 'personalize']) {
      const op = {
        mode,
        model: s.settings.model,
        updatedAt: a.updatedAt,
        style:
          mode === 'personalize'
            ? 'Friendly but direct. Open with Hi. Use Australian English and sign off with Cheers.'
            : undefined,
      }
      const result = await suggestMail(w, a.id, op, signal)
      assert.match(result.body, /Jo/i)
      assert.match(result.body, /Thursday/i)
      assert.match(result.body, /\$45/)
      assert.match(result.body, /2\s*pm/i)
      assert.match(result.body, /Pat/i)
      if (mode === 'shorten') assert.ok(result.body.length < body.length)
      else assert.equal(result.body.match(/Cheers/gi)?.length, 1)
      assert.deepEqual(s.need('approvals', a.id), JSON.parse(JSON.stringify(a)))
      if (process.env.OPENDAWN_TEST_MAIL_DEBUG) console.log(mode, result.body)
    }
  },
)
