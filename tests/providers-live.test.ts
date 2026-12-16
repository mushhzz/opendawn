import assert from 'node:assert/strict'
import { test } from 'node:test'
import { streamModel } from '../server/providers/index.ts'
import { DEFAULT_MODEL } from '../shared/providers.ts'

// Explicit, local-only verification. No CLI or hosted account is used here.
test(
  'real Ollama responds to a vision request, streams, cancels, and serves its compatible endpoint',
  {
    skip: process.env.OPENDAWN_TEST_OLLAMA !== '1',
    timeout: 180_000,
  },
  async (t) => {
    const { default: sharp } = await import('sharp')
    const image = await sharp({ create: { width: 128, height: 128, channels: 3, background: '#0000ff' } })
      .png()
      .toBuffer()
    const base = {
      config: DEFAULT_MODEL,
      system: 'Follow instructions precisely.',
      signal: AbortSignal.timeout(120_000),
    }
    let output = ''
    for await (const part of streamModel({
      ...base,
      responseFormat: 'json',
      messages: [
        {
          role: 'user',
          content: 'Name the solid color in this image. Return a JSON object containing the key color.',
          images: ['data:image/png;base64,' + image.toString('base64')],
        },
      ],
    }))
      output += part
    assert.match(JSON.parse(output).color, /blue/i)

    const controller = new AbortController()
    const stream = streamModel({
      ...base,
      messages: [{ role: 'user', content: 'Write a long story about clouds.' }],
      signal: AbortSignal.any([base.signal, controller.signal]),
    })
    assert.ok((await stream.next()).value)
    controller.abort()
    await assert.rejects(stream.next(), { name: 'AbortError' })

    const oldUrl = process.env.OPENDAWN_OPENAI_BASE_URL
    const oldKey = process.env.OPENDAWN_OPENAI_API_KEY
    t.after(() => {
      if (oldUrl === undefined) delete process.env.OPENDAWN_OPENAI_BASE_URL
      else process.env.OPENDAWN_OPENAI_BASE_URL = oldUrl
      if (oldKey === undefined) delete process.env.OPENDAWN_OPENAI_API_KEY
      else process.env.OPENDAWN_OPENAI_API_KEY = oldKey
    })
    delete process.env.OPENDAWN_OPENAI_API_KEY
    process.env.OPENDAWN_OPENAI_BASE_URL = (process.env.OPENDAWN_OLLAMA_URL || 'http://127.0.0.1:11434') + '/v1'
    let answer = ''
    for await (const part of streamModel({
      ...base,
      config: { provider: 'openai', model: DEFAULT_MODEL.model },
      responseFormat: 'json',
      messages: [
        { role: 'user', content: 'Reply with a JSON object with the single key animal and the value dolphin.' },
      ],
    }))
      answer += part
    assert.match(JSON.parse(answer).animal, /dolphin/i)
  },
)
