import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { transcribe, voiceReady } from '../server/voice.ts'

const installed = voiceReady()
const threeMinutes = 180 * 16_000 * 2

test('voice rejects malformed audio and oversized recordings before loading a model', async () => {
  await assert.rejects(transcribe(Buffer.alloc(0)), /valid 16-bit PCM/)
  await assert.rejects(transcribe(Buffer.alloc(31)), /valid 16-bit PCM/)
  await assert.rejects(transcribe(Buffer.alloc(threeMinutes + 2)), /three minutes/)
})

test('an empty speech cache stays empty and gives an actionable setup message', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'opendawn-voice-empty-'))
  const previous = process.env.OPENDAWN_VOICE_DIR
  t.after(async () => {
    if (previous === undefined) delete process.env.OPENDAWN_VOICE_DIR
    else process.env.OPENDAWN_VOICE_DIR = previous
    await rm(folder, { recursive: true, force: true })
  })
  process.env.OPENDAWN_VOICE_DIR = folder
  assert.equal(voiceReady(), false)
  await assert.rejects(transcribe(Buffer.alloc(32000)), /voice-setup.mjs/)
  assert.deepEqual(await readdir(folder), [])
})

test(
  'silent audio yields no hallucinated text and only three recordings are admitted',
  { skip: !installed },
  async () => {
    const jobs = [
      transcribe(Buffer.alloc(threeMinutes)),
      transcribe(Buffer.alloc(6400)),
      transcribe(Buffer.alloc(6400)),
    ]
    await assert.rejects(transcribe(Buffer.alloc(6400)), /busy/)
    assert.deepEqual(await Promise.all(jobs), ['', '', ''])
    assert.equal(await transcribe(Buffer.alloc(6400)), '')
  },
)

test(
  'Whisper recognizes synthetic speech across the 30-second window without network access',
  {
    skip: process.env.OPENDAWN_TEST_SPEECH !== '1',
    // The synthetic fixture can take a minute to render on macOS. The
    // recognizer retains its own two-minute deadline after decoding.
    timeout: 250_000,
  },
  async (t) => {
    assert.ok(installed, 'Run node scripts/voice-setup.mjs first.')
    const folder = await mkdtemp(join(tmpdir(), 'opendawn-synthetic-'))
    t.after(() => rm(folder, { recursive: true, force: true }))
    const file = join(folder, 'demo.aiff')
    const spoken = [
      'Please add a reminder for the team meeting tomorrow morning.',
      'We have a few things to discuss before the end of the week.',
      'First we should review the project plan and ask everyone about their progress.',
      'Next we need to choose a location for our next conference and decide who is going to attend.',
      'After lunch we can compare the different designs and make a short list of the ones we really like.',
      'I will bring a copy of the report so that we can look at the numbers together.',
      'There should be enough time at the end to collect questions and talk about the next steps.',
      'If we finish early, we can walk along the river and stop at the little shop on the corner.',
      'Finally, remember to pick up the blue umbrella at the train station.',
    ].join(' ')
    execFileSync('/usr/bin/say', ['-r', '145', '-o', file, spoken], { timeout: 110_000 })
    const pcm = execFileSync(
      'ffmpeg',
      ['-loglevel', 'error', '-i', file, '-ar', '16000', '-ac', '1', '-f', 's16le', '-'],
      { maxBuffer: threeMinutes },
    )
    assert.ok(pcm.length > 30 * 32000, 'Exercise Whisper overlap handling')
    const text = await transcribe(pcm)
    assert.match(text, /team meeting/i)
    assert.match(text, /train station/i)
  },
)
