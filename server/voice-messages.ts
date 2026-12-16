import type { Request, Response } from 'express'
import { z } from 'zod'
import { AppError, type Store } from './store.ts'
import { id, prompt, settings } from './schema.ts'
import type { Message } from '../shared/app.ts'

const headerSize = 44
const maxPcm = 180 * 16000 * 2
const maxFields = 128 * 1024
export const maxVoiceRequest = maxFields + 1 + headerSize + maxPcm
const fields = z
  .object({
    channel: id,
    task: id.optional(),
    text: prompt,
    idempotencyKey: z.uuid(),
    model: settings.shape.model.unwrap(),
  })
  .strict()

export interface Recording {
  bytes: Buffer
  info: NonNullable<Message['voice']>
}

// Accept only the recorder's uncompressed little-endian mono PCM format. No
// arbitrary media decoding, embedded URLs, extra chunks or uploaded metadata.
export function validateRecording(bytes: Buffer): Recording {
  const size = bytes.length - headerSize
  if (
    size < 32 ||
    size > maxPcm ||
    size % 2 ||
    bytes.toString('latin1', 0, 4) !== 'RIFF' ||
    bytes.readUInt32LE(4) !== size + 36 ||
    bytes.toString('latin1', 8, 16) !== 'WAVEfmt ' ||
    bytes.readUInt32LE(16) !== 16 ||
    bytes.readUInt16LE(20) !== 1 ||
    bytes.readUInt16LE(22) !== 1 ||
    bytes.readUInt32LE(24) !== 16000 ||
    bytes.readUInt32LE(28) !== 32000 ||
    bytes.readUInt16LE(32) !== 2 ||
    bytes.readUInt16LE(34) !== 16 ||
    bytes.toString('latin1', 36, 40) !== 'data' ||
    bytes.readUInt32LE(40) !== size
  )
    throw new AppError('Use a OpenDawn voice recording of up to three minutes.')
  const peaks = new Array<number>(44).fill(0)
  for (let pos = 0; pos < size; pos += 2) {
    const i = Math.floor((pos * peaks.length) / size)
    peaks[i] = Math.max(peaks[i], Math.abs(bytes.readInt16LE(pos + headerSize)))
  }
  const peak = Math.max(500, ...peaks)
  return {
    bytes,
    info: { durationMs: Math.round(size / 32), peaks: peaks.map((n) => Math.round(Math.sqrt(n / peak) * 100)) },
  }
}

/** A single JSON line followed by the WAV. Keep bytes out of commands, task
 * history, provider requests, workspace exports and the attachment index. */
export function decodeVoiceMessage(s: Store, body: unknown) {
  if (!Buffer.isBuffer(body)) throw new AppError('Choose a recording first.')
  const start = body.subarray(0, maxFields + 1).indexOf(10)
  if (start < 1) throw new AppError('Missing voice message information.')
  let value: unknown
  try {
    value = JSON.parse(body.toString('utf8', 0, start))
  } catch {
    throw new AppError('Invalid voice message information.')
  }
  const { model, ...compose } = fields.parse(value)
  const selected = s.settings.model
  if (selected.provider !== model.provider || selected.model !== model.model)
    throw new AppError('Your model changed. Check where the transcript will be sent and try again.', 409)
  return {
    compose: compose.task && s.get('tasks', compose.task)?.goal ? { ...compose, goalModel: model } : compose,
    recording: validateRecording(body.subarray(start + 1)),
  }
}

// Safari requests a two-byte probe before playback and byte ranges on seek.
export function playRecording(s: Store, id: string, req: Request, res: Response) {
  const row = s.db.prepare('SELECT wav FROM voice_messages WHERE message=?').get(id)
  if (!row || !(row.wav instanceof Uint8Array)) throw new AppError('This recording is unavailable.', 404)
  const bytes = Buffer.from(row.wav.buffer, row.wav.byteOffset, row.wav.byteLength)
  res.set({
    'Content-Type': 'audio/wav',
    'Content-Disposition': 'inline; filename="voice-message.wav"',
    'Accept-Ranges': 'bytes',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  })
  const ranges = req.range(bytes.length)
  if (ranges === undefined || (Array.isArray(ranges) && ranges.type !== 'bytes')) {
    res.send(bytes)
    return
  }
  if (!Array.isArray(ranges) || ranges.length !== 1) {
    res
      .status(416)
      .set('Content-Range', 'bytes */' + bytes.length)
      .end()
    return
  }
  const { start, end } = ranges[0]
  res
    .status(206)
    .set('Content-Range', `bytes ${start}-${end}/${bytes.length}`)
    .send(bytes.subarray(start, end + 1))
}
