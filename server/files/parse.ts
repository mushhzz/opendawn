import { Worker } from 'node:worker_threads'
import { AppError } from '../store.ts'
import { check, type DocumentContent, type EditableContent } from './limits.ts'
import { maxScans, recognizePage } from './recognize.ts'

let running = 0
const waiting: (() => void)[] = []

// A full batch can queue, while large PDFs and archives stay off the HTTP loop.
export function parseDocument(kind: string, bytes: Buffer, signal?: AbortSignal) {
  return inspect<DocumentContent>(kind, bytes, undefined, signal)
}

export function parseEditable(kind: string, bytes: Buffer, sheet: number, signal?: AbortSignal) {
  return inspect<EditableContent>(kind, bytes, sheet, signal)
}

async function acquire(signal?: AbortSignal) {
  signal?.throwIfAborted()
  check(waiting.length < 8, 'Other documents are still being read. Try again in a moment.')
  if (running < 2) {
    running++
    return
  }
  await new Promise<void>((resolve, reject) => {
    const start = () => {
      signal?.removeEventListener('abort', cancel)
      resolve()
    }
    const cancel = () => {
      const i = waiting.indexOf(start)
      if (i >= 0) waiting.splice(i, 1)
      reject(signal?.reason)
    }
    waiting.push(start)
    signal?.addEventListener('abort', cancel, { once: true })
  })
}

async function inspect<T>(kind: string, bytes: Buffer, sheet?: number, signal?: AbortSignal): Promise<T> {
  await acquire(signal)
  try {
    signal?.throwIfAborted()
    const worker = new Worker(new URL('./inspect.ts', import.meta.url), {
      execArgv: [],
      workerData: { kind, bytes, sheet },
      resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 16 },
    })
    const stop = new AbortController()
    let scan: Promise<void> | undefined,
      count = 0,
      timer: NodeJS.Timeout
    const abort = () => stop.abort(signal?.reason)
    signal?.addEventListener('abort', abort, { once: true })
    try {
      return await new Promise<T>((resolve, reject) => {
        const failed = () =>
          reject(new AppError('Couldn’t read this document. Choose a smaller, unencrypted file.'))
        timer = setTimeout(failed, 15_000)
        stop.signal.addEventListener('abort', () => reject(stop.signal.reason), { once: true })
        worker.once('error', failed)
        worker.once('exit', failed)
        worker.on('message', (result: { content?: T; error?: string; scan?: Uint8Array }) => {
          if (result.scan) {
            if (kind !== 'pdf' || sheet === undefined || scan || ++count > maxScans) return failed()
            if (count === 1) {
              clearTimeout(timer)
              timer = setTimeout(
                () => reject(new AppError('Text recognition took too long. Split this PDF into smaller files.')),
                30_000,
              )
            }
            scan = recognizePage(result.scan, stop.signal)
              .then((lines) => {
                if (!stop.signal.aborted) worker.postMessage(lines)
              })
              .catch(reject)
              .finally(() => {
                scan = undefined
              })
          } else if (result.content) resolve(result.content)
          else reject(new AppError(result.error || 'Couldn’t read this document.'))
        })
      })
    } finally {
      clearTimeout(timer!)
      signal?.removeEventListener('abort', abort)
      stop.abort()
      await Promise.all([worker.terminate(), scan])
    }
  } finally {
    const next = waiting.shift()
    if (next) next()
    else running--
  }
}
