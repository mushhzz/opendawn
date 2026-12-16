import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parentPort } from 'node:worker_threads'
import { AppError } from '../store.ts'
import { check } from './limits.ts'

const program = '/usr/bin/osascript'
const helper = fileURLToPath(new URL('../../scripts/ocr/recognize.js', import.meta.url))
export const maxScans = 12
export const maxScanBytes = 3_200_000
export const unavailable =
  'Local text recognition needs Apple Vision and the built-in script runner on macOS. Choose a searchable PDF on this device.'
const failed = 'Apple Vision could not read this page locally. Try a clearer scan or choose a searchable PDF.'
const tooLarge = 'The recognized page contains too much text. Split the scan into smaller pages.'

export interface Observation {
  text: string
  x: number
  y: number
  height: number
  confidence: number
}
export function recognitionAvailable() {
  return (
    process.platform === 'darwin' &&
    existsSync('/System/Library/Frameworks/Vision.framework') &&
    existsSync(program) &&
    existsSync(helper)
  )
}

/** The parser worker sends just one bounded page at a time. The HTTP
 * process owns the child so cancellation cannot leave it behind. */
export function recognizeInParent(image: Uint8Array): Promise<Observation[]> {
  const port = parentPort
  if (!port) throw new AppError(failed)
  return new Promise((resolve) => {
    port.once('message', resolve)
    port.postMessage({ scan: image }, [image.buffer as ArrayBuffer])
  })
}

export async function recognizePage(image: Uint8Array, signal: AbortSignal): Promise<Observation[]> {
  signal.throwIfAborted()
  check(recognitionAvailable(), unavailable)
  check(image.length && image.length <= maxScanBytes, 'Use a smaller scan for text recognition.')
  const home = await mkdtemp(join(tmpdir(), 'opendawn-vision-'))
  try {
    signal.throwIfAborted()
    const raw = await new Promise<string>((resolve, reject) => {
      const child = execFile(
        program,
        ['-l', 'JavaScript', helper],
        {
          cwd: home,
          env: { HOME: home, CFFIXED_USER_HOME: home, TMPDIR: home + '/', PATH: '/usr/bin:/bin' },
          encoding: 'utf8',
          timeout: 8000,
          maxBuffer: 512 * 1024,
          killSignal: 'SIGKILL',
        },
        (error, output) => {
          signal.removeEventListener('abort', stop)
          if (signal.aborted) return reject(signal.reason)
          if (error) {
            const message =
              error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
                ? tooLarge
                : error.killed
                  ? 'Text recognition took too long. Split the PDF or try a clearer scan.'
                  : failed
            return reject(new AppError(message))
          }
          resolve(output)
        },
      )
      const stop = () => child.kill('SIGKILL')
      signal.addEventListener('abort', stop, { once: true })
      // The helper reads only this page on stdin, never a PDF or user filename.
      child.stdin?.on('error', () => {}).end(image)
    })
    let rows: unknown
    try {
      rows = JSON.parse(raw)
    } catch {
      throw new AppError(failed)
    }
    if (rows && typeof rows === 'object' && 'tooLarge' in rows) throw new AppError(tooLarge)
    check(Array.isArray(rows) && rows.length <= 2000, failed)
    for (const row of rows) {
      check(
        row && typeof row.text === 'string' && [row.x, row.y, row.height, row.confidence].every(Number.isFinite),
        failed,
      )
    }
    return rows as Observation[]
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}
